# Registo — Reporta (entrega final, tag `entrega-final`)

## 0. Secções dos sprints anteriores

> **A completar pelo grupo:** copiar para aqui, a partir dos registos dos sprints anteriores, o diagnóstico inicial, a tabela da 4.1, as respostas aos «Antes de avançar» de 4.1 e 4.2 (incluindo a resposta revista com MongoDB, que está na secção 1) e a justificação dos raios por categoria (`buraco` 15 m, `semaforo` 40 m, `iluminacao` 20 m, `sinalizacao` 20 m, `outro` 10 m).

### 0.1 Diagnóstico inicial

_(a copiar)_

### 0.2 Tabela da 4.1

_(a copiar)_

### 0.3 «Antes de avançar» (4.1 e 4.2)

_(a copiar)_

### 0.4 Justificação dos raios

_(a copiar)_

---

## 1. Persistência e Serialização no Servidor (Secção 4.2)

**Porque é que o `POST /v1/ocorrencias` precisa de serialização quando `procurar -> decidir -> escrever` tem `await` pelo meio?**

Em JavaScript/Node.js, embora o event loop execute numa única thread, cada `await` suspende a função atual e devolve o controlo ao loop. Se dois pedidos `POST /v1/ocorrencias` chegarem quase em simultâneo para o mesmo problema e zona, ambos executam a consulta (`find`) ao MongoDB antes de qualquer um gravar o novo documento. Como nenhum deles vê o registo do outro durante o `await`, ambos decidem criar uma ocorrência nova em vez de o segundo reforçar a primeira. A serialização através de uma fila de promessas encadeadas garante que cada pedido conclui o ciclo `procurar -> decidir -> escrever` antes de o seguinte iniciar a pesquisa.

---

## 2. Cenários de Teste (Secção 4.7)

* **(a) Comunicação offline (modo avião):** Submissão de uma nova ocorrência sem ligação à rede. O pedido foi guardado na store `pendentes` da IndexedDB (`reporta-bd`) com `attempts: 0` e uma `idempotencyKey` única, aparecendo imediatamente na vista *As minhas comunicações* como **Por enviar (0 tentativas)**.
  > ![Registo pendente em modo offline](capturas/captura-offline.png)

* **(b) Restabelecimento da ligação (Background Sync / Plano B):** Ao repor a ligação à rede, o Service Worker disparou o evento `sync` (`sincronizar-reporta`) — e no Firefox o plano B executou imediatamente — enviando a pendente para `POST /v1/ocorrencias`. A pendente foi removida de `pendentes` e registada em `minhas` e `ocorrencias` numa única transação, atualizando a vista para **Criada — n.º ...** sem recarregar a página.
  > ![Ocorrência sincronizada com estado aberta](capturas/sincronizada.png)

* **(c) Deteção e reforço de ocorrência semelhante:** Com rede ativa, ao comunicar um problema idêntico perto de uma ocorrência existente, o pedido `GET /v1/ocorrencias/semelhantes` devolveu a candidata. Ao selecionar **«É esta»**, foi criada uma pendente de `reforco` e sincronizada com `POST /v1/ocorrencias/:id/reforcos`, incrementando o contador de comunicações.

* **(d) Recusa de candidata («É outra»):** Ao selecionar **«É outra»**, o identificador da candidata recusada foi incluído em `recusadas`, criando uma nova ocorrência distinta em vez de fundir com a anterior.

* **(e) Fotografia reduzida e armazenada como `Blob`:** Uma fotografia de câmara (maior do que 2 MB) foi redimensionada em `canvas` e comprimida em JPEG para tamanho menor ou igual a 300 KB, sendo guardada como `Blob` na store `pendentes` (sem strings base64 nem `localStorage`) e enviada com sucesso na sincronização.

* **(f) Falha temporária do servidor (`SIMULAR_503=3`):** O servidor foi iniciado com `SIMULAR_503="3"`. Nas primeiras tentativas recebeu `HTTP 503 (Service Unavailable)` e a sincronização não apagou a pendente, incrementando as tentativas e aplicando backoff exponencial com jitter (por exemplo, `2548 ms` na 2.ª tentativa e `3623 ms` na 3.ª tentativa). Após as 3 falhas simuladas, a 4.ª tentativa concluiu o envio e a ocorrência ficou marcada como **Criada — n.º 07aa0ae7-88d8-4acc-b1fb-6da575144801** (`Estado da ocorrência: aberta`).
  > ![Registo na Console do navegador com os erros HTTP 503 e os agendamentos de nova tentativa com backoff exponencial](capturas/captura-erro.png)
  > ![Lista As minhas comunicações após a conclusão do envio com backoff exponencial](capturas/captura-tentativas.png)

* **(g) Perda de resposta e idempotência (`SIMULAR_PERDA_RESPOSTA=1`):** O servidor foi reiniciado com `SIMULAR_PERDA_RESPOSTA="1"` e `SIMULAR_503=""`. Na submissão da comunicação (`semaforo`, descrição `Testeteste3333`), a repetição automática com a mesma `Idempotency-Key` recuperou a ocorrência criada sem duplicados, ficando registada como **Criada — n.º 538bd622-8e8e-4cbb-b66a-2c8780aebc7e** (`Estado da ocorrência: aberta`).
  > ![Comunicação semaforo (Testeteste3333) criada sem duplicados após repetição com idempotência](capturas/simular-perda-resposta-criada.png)

* **(h) Reforço de ocorrência já resolvida (`410 Gone`):** Após marcar a ocorrência como `resolvida` via `PATCH /v1/admin/ocorrencias/:id`, o reforço pendente recebeu `410 Gone`. O item foi marcado com erro na fila sem bloquear os restantes e a interface apresentou a opção **«Comunicar como nova»** para criar uma nova comunicação independente.

* **(i) Atualização de estado pelo município (Pull com cursor):** Após alteração de estado no servidor para `em-resolucao` / `resolvida`, o pull (`GET /v1/ocorrencias/alteracoes?desde=<cursor>`) e os gatilhos na vista (como `visibilitychange`) atualizaram o estado na interface sem recarregar a página.

> **A confirmar na versão entregue:** repetir os cenários (a) a (i) com o servidor final (MongoDB e 4.6) e substituir as capturas que tenham mudado (a vista *As minhas comunicações* passou a mostrar o nome da sessão no topo e as ocorrências comunicadas noutro dispositivo).

### Testes T1 a T7 (versão final)

| Teste | Pedido | Resultado esperado | Resultado obtido na versão final |
| :--- | :--- | :--- | :--- |
| T1 | _(a preencher)_ | | |
| T2 | | | |
| T3 | | | |
| T4 | | | |
| T5 | | | |
| T6 | | | |
| T7 | | | |

### Cache estática sem respostas `/v1/`

* A cache estática da aplicação guarda apenas os recursos estáticos necessários ao funcionamento offline, sem armazenar respostas dinâmicas da API `/v1/`.
  > ![Cache da interface sem rotas /v1/](capturas/cache-estatica.png)

---

## 3. Tabela de Gatilhos de Sincronização

| Situação | Navegador | Quem dispara a sincronização | Resultado observado |
| :--- | :--- | :--- | :--- |
| Submissão com rede ativa | Chrome / Edge | `ServiceWorkerRegistration.sync` (`sincronizar-reporta`) | Envio imediato via SW; pendente passa para `minhas` e `ocorrencias`. |
| Submissão com rede ativa | Firefox | Plano B na página (`postMessage` / `executarSincronizacao`) | Como `reg.sync` não existe, a página dispara o envio imediatamente. |
| Regresso da rede após offline | Chrome / Edge | Evento `sync` do navegador + listener `online` | Fila drenada por ordem de `idLocal`; vista atualizada sem reload. |
| Regresso da rede após offline | Firefox | Listener `online` / `visibilitychange` (Plano B) | Fila drenada pela página; vista atualizada sem reload. |
| Falha `503` / sem resposta | Chrome / Firefox | Backoff exponencial (`tempoDeEspera(falhas)`) | Pendente mantida com `attempts` atualizado; reenvio após espera com jitter. |
| Página ganha foco / a cada 20 s com a página visível | Chrome / Firefox | Listener `focus` e `setInterval` em `app.js` (chamam `pedirSync()`) | Pull da conta e da identidade anónima; alterações feitas noutro dispositivo da mesma conta aparecem sem recarregar. |
| Regresso de nova entrada (`/?entrada=ok`) | Chrome / Firefox | `tratarRegressoEntrada()` chama `pedirSync()` | Pendentes da conta retidas por sessão expirada são enviadas. |

No Firefox, sem `reg.sync`, a página entrega o pedido ao service worker por `postMessage` quando este já controla a página; só sem service worker ativo é que a página sincroniza ela própria. Deste modo, a fila nunca é drenada em dois contextos ao mesmo tempo.

---

## 4. Fusão de Pendente em Ocorrência Existente (Atomicidade IndexedDB)

Quando uma pendente local é aceite pelo servidor como reforço (ou fundida automaticamente numa ocorrência já existente na store `ocorrencias`), a função `confirmarPendente(idLocal, resultado, ocorrencia)` executa **três escritas numa única transação `readwrite`** sobre as object stores `['pendentes', 'minhas', 'ocorrencias']`:

1. `pendentes.delete(idLocal)` — remove o pedido da fila de saída para que nunca volte a ser reenviado;
2. `minhas.put(...)` — regista o comprovativo local da comunicação do cidadão associado ao `ocorrenciaId`;
3. `ocorrencias.put(ocorrencia)` — substitui a versão anterior da ocorrência pelo objeto atualizado devolvido pelo servidor (com o novo total de `comunicacoes`, estado e `atualizadaEm`).

Como todas as operações partilham a mesma transação IndexedDB e a `Promise` só resolve no evento `transaction.oncomplete`, ou todas as alterações são persistidas em conjunto ou nenhuma é aplicada em caso de falha/fecho abrupto — evitando tanto o reenvio duplicado de uma pendente já aceite como a perda do registo na vista *As minhas comunicações*.

---

## 5. Validação de Concorrência e Persistência da Idempotência (MongoDB)

1. **Pedidos simultâneos por cidadãos distintos (`POST /v1/ocorrencias`):**
   - Foram enviados dois pedidos concorrentes na mesma categoria (`buraco`) e localização (`lat: 38.7223, lng: -9.1393`, `precisao: 10`) com cabeçalhos `X-Cidadao` e `Idempotency-Key` distintos.
   - **Resultado:** A serialização por categoria garantiu a criação de apenas uma ocorrência (`id: ddd706f5-2b14-4b42-8a33-24bf77724d9c`, `resultado: "criada"`), enquanto o segundo pedido foi convertido em reforço (`resultado: "reforcada"`, `comunicacoes: 2`, `versao: 6`), sem duplicação.

2. **Idempotência após reinício do servidor:**
   - Após reiniciar o processo Node.js (`npm start`), repetiu-se o primeiro pedido com os mesmos `X-Cidadao` e `Idempotency-Key`.
   - **Resultado:** O servidor recuperou o registo persistido no MongoDB (com índice TTL de 24 h) e devolveu `HTTP/1.1 201 Created` com `Idempotent-Replayed: true` e o corpo original (`comunicacoes: 1`, `versao: 5`), sem reexecutar a escrita.

---

## 6. Autenticação OAuth 2.0 com PKCE (Etapa 4.6)

### 6.1 Fornecedor e configuração

O fornecedor escolhido é o **GitHub** (OAuth App). Para configurar:

1. Em GitHub → *Settings* → *Developer settings* → *OAuth Apps* → *New OAuth App*, preencher:
   - *Homepage URL*: `http://localhost:3000`
   - *Authorization callback URL*: `http://localhost:3000/v1/auth/github/retorno`
2. Copiar o *Client ID* para `OAUTH_CLIENT_ID` e gerar um *Client secret* para `OAUTH_CLIENT_SECRET` no ficheiro `.env`.
3. Definir `OAUTH_URL_RETORNO=http://localhost:3000/v1/auth/github/retorno` (tem de coincidir exatamente com o URL registado; se `PORTO` for alterado, ambos têm de ser atualizados).
4. Gerar `SESSAO_SEGREDO` com `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

O âmbito pedido é `read:user`, o mínimo necessário para ler o identificador numérico e o nome público da conta. Sem as variáveis `OAUTH_*` e `SESSAO_SEGREDO`, o servidor arranca na mesma e só a identificação anónima funciona (`/v1/auth/github/inicio` responde `503`).

### 6.2 Fluxo Authorization Code com PKCE

1. **Início (`GET /v1/auth/github/inicio`).** O servidor gera, com o módulo `crypto`, um `state` e um `code_verifier` aleatórios (32 bytes em Base64URL) e calcula `code_challenge = BASE64URL(SHA-256(code_verifier))`. Guarda `state` e `code_verifier` num cookie temporário `oauth_tmp` (`HttpOnly; Secure; SameSite=Lax; Path=/v1/auth; Max-Age=600`), assinado com `SESSAO_SEGREDO`, e redireciona (302) para o GitHub com `response_type=code`, `client_id`, `redirect_uri`, `scope`, `state`, `code_challenge` e `code_challenge_method=S256`.
2. **Autorização no fornecedor.** O cidadão autentica-se no GitHub e autoriza a aplicação; o GitHub redireciona para o URL de retorno com `code` e `state`.
3. **Retorno (`GET /v1/auth/github/retorno`).** O servidor lê e apaga o cookie temporário em qualquer caso. Se o `state` faltar ou for diferente do guardado, responde `400` e não cria sessão. Se o utilizador recusar (`?error=access_denied`), redireciona para `/?entrada=recusada`, sem erro 500.
4. **Troca do código.** Com um `POST` ao endpoint de token do GitHub (`fetch` nativo), envia `code`, `redirect_uri`, `client_id`, `client_secret` e o `code_verifier`; o GitHub só aceita a troca se `SHA-256(code_verifier)` corresponder ao `code_challenge` recebido no passo 1. Com o token obtido, o servidor lê `GET https://api.github.com/user` e descarta o token.
5. **Sessão própria.** O servidor cria o cookie `sessao` (`HttpOnly; Secure; SameSite=Lax; Path=/`) com um JWT assinado com `SESSAO_SEGREDO`, que contém apenas a identidade `github:<id>`, o nome e a expiração. O token do fornecedor nunca chega à página, ao service worker, ao IndexedDB nem às respostas de `/v1`.

**Ataques evitados.**

- O **`state`** protege contra CSRF no retorno: sem ele, um atacante podia fazer o browser da vítima concluir uma entrada com um código obtido pelo próprio atacante, ficando a vítima autenticada na conta do atacante (e as suas comunicações associadas a essa conta). Como o `state` está num cookie `HttpOnly` do domínio da aplicação e é comparado no retorno, um pedido forjado noutra origem não o conhece.
- O **`code_verifier`** (PKCE) protege contra a interceção do código de autorização: quem obtiver o `code` (por exemplo, pelo histórico, por um registo de pedidos ou por outra aplicação que intercete o redirecionamento) não o consegue trocar por um token, porque não conhece o `code_verifier`, que nunca saiu do servidor.

### 6.3 Identidade, contagem por conta e regra das pendentes

O servidor identifica o cidadão por esta ordem (`obterCidadao` em `servidor.js`): sessão válida → conta `github:<id>`; sem cookie de sessão → `X-Cidadao`; sessão inválida ou expirada → `401`. O identificador devolvido é o que se guarda em `Ocorrencia.cidadaos` e em `ChaveIdempotencia.cidadao`, pelo que os reforços e as chaves de idempotência passam a contar por conta, e `GET /v1/ocorrencias/alteracoes` devolve à conta as ocorrências que comunicou ou reforçou em qualquer dispositivo.

No cliente, a loja `meta` guarda a última sessão conhecida (`sessao`, resultado de `GET /v1/sessao`). Sem rede, uma nova pendente de um cidadão autenticado é criada com a identidade `conta:github:<nome>`; sem sessão, com o UUID anónimo. O pull usa um cursor por identidade (`cursor:<uuid>` e `cursor:conta:github:<nome>`).

**Regra: cada pendente é enviada com a identidade com que foi criada.** As pendentes anónimas são enviadas com `X-Cidadao` e `credentials: 'omit'`, para que o cookie de sessão não as atribua à conta; as da conta são enviadas com o cookie de sessão (`credentials: 'same-origin'`) e sem `X-Cidadao`. Justificação:

- o cidadão escolheu comunicar anonimamente quando criou a pendente; associá-la depois a uma conta identificada mudaria essa decisão sem consentimento;
- a `Idempotency-Key` é guardada por cidadão: se uma pendente anónima já tivesse chegado ao servidor (resposta perdida) e fosse repetida com a identidade da conta, o servidor não reconheceria a chave e podia contar a mesma comunicação duas vezes;
- inversamente, uma pendente da conta nunca é enviada como anónima: se não houver sessão, fica na fila até nova entrada.

**Limitação conhecida.** Como `GET /v1/sessao` devolve apenas `{ autenticado, fornecedor, nome }`, a chave local da conta (`conta:<fornecedor>:<nome>`) baseia-se no nome. Se o cidadão mudar o nome no fornecedor, as pendentes antigas da conta ficam retidas até haver uma sessão com o mesmo nome. Se duas contas distintas tiverem o mesmo nome no mesmo dispositivo, as pendentes de uma podem ser enviadas com a sessão da outra. A chave local serve apenas para separar filas e cursores; a identidade efetiva é sempre decidida pelo servidor a partir do cookie.

### 6.4 Sessão expirada com pendentes

Com um `401` no envio de uma pendente da conta (ou quando existem pendentes da conta e `GET /v1/sessao` indica que já não há sessão), a sincronização pára sem erro e sem apagar pendentes, o service worker envia `{ tipo: 'sessao-expirada' }` às páginas abertas e a página mostra o aviso com «Entrar de novo». Depois da nova entrada, a página chama `pedirSync()` e cada pendente chega ao servidor uma única vez (a mesma `Idempotency-Key` garante que uma tentativa anterior cuja resposta se perdeu não é repetida). «Sair» (`DELETE /v1/sessao`) não apaga pendentes nem o histórico local.

Para o ensaio, a duração da sessão pode ser reduzida com `SESSAO_DURACAO_S=60` no `.env`.

### 6.5 Evidência

* **Cenário (j):** mesma conta em dois browsers, reforço da mesma ocorrência nos dois; o contador sobe uma só vez.
  > (captura a acrescentar: `capturas/cenario-j.png`)
* **Redirecionamento para o fornecedor** no separador *Network*, com `state`, `code_challenge` e `code_challenge_method=S256`.
  > (captura a acrescentar: `capturas/oauth-redirecionamento.png`)
* **Cookie de sessão** em *DevTools → Application → Cookies*, com `HttpOnly`, `Secure` e `SameSite=Lax`; `document.cookie` não o mostra.
  > (captura a acrescentar: `capturas/cookie-sessao.png`)
* **Sessão expirada com pendentes na fila** (`SESSAO_DURACAO_S=60`).
  > (captura a acrescentar: `capturas/sessao-expirada.png`)

---

## 7. Armazenamento persistente (`navigator.storage.persist()`)

No arranque, `app.js` chama `navigator.storage.persisted()` e, se o armazenamento ainda não for persistente, `navigator.storage.persist()`; o resultado é escrito na consola (`[app] Armazenamento persistente: concedido | recusado`).

| Navegador | Resultado observado | Observações |
| :--- | :--- | :--- |
| Chrome | _(a preencher)_ | O Chrome decide sem perguntar, com base no envolvimento com o site (por exemplo, PWA instalada ou site nos marcadores). |
| Firefox | _(a preencher)_ | O Firefox pode mostrar um pedido de autorização ao utilizador. |

_(Fundamentar aqui a resposta à pergunta correspondente do CA1: sem persistência, o browser pode apagar a IndexedDB sob pressão de espaço, incluindo pendentes ainda não enviadas.)_

---

## 8. Acessibilidade e utilização no telemóvel

- Todos os campos do formulário têm `<label for>` associado.
- Os estados não dependem só da cor: a rede mostra o texto «[ONLINE]» / «[OFFLINE]», as comunicações mostram «Por enviar (n tentativas)», «Erro: …», «Criada — n.º …», «Juntada à n.º …» e «Estado da ocorrência: …»; os avisos têm o prefixo «⚠».
- Os botões, ligações e campos têm foco visível (`:focus-visible`) e a interface usa-se só com teclado.
- Corrigido nesta versão: o atributo `hidden` passou a prevalecer sobre `.sessao a { display: inline-block }`, que mantinha «Entrar com GitHub» visível depois da entrada.

| Auditoria Lighthouse (acessibilidade, perfil móvel) | Pontuação | Problemas apontados | Correção |
| :--- | :--- | :--- | :--- |
| Antes | _(a preencher)_ | | |
| Depois | _(a preencher)_ | | |

---

## 9. Reflexão (etapa 4.8)

### 9.1 Dois problemas distintos fundidos pelo raio de 40 m

Num cruzamento com quatro semáforos, um semáforo avariado e outro apagado situam-se tipicamente a menos de 40 m um do outro e partilham a categoria `semaforo`, pelo que `procurarSemelhantes` os trata como a mesma ocorrência e a segunda comunicação é proposta como reforço da primeira. Existem, contudo, dados que o dispositivo já recolhe, ou pode recolher sem intervenção adicional do cidadão, e que permitiriam distingui-los:

- **Orientação do dispositivo no momento da fotografia** (bússola, através de `DeviceOrientationEvent`): quem fotografa o semáforo da aproximação norte aponta numa direção diferente de quem fotografa o da aproximação nascente. Duas comunicações com direções divergentes em mais de, por exemplo, 60° deixariam de ser consideradas semelhantes.
- **Posição relativa no cruzamento**: com boa precisão, o ponto de onde o cidadão comunica indica o braço do cruzamento em que se encontra; o servidor poderia comparar posições dentro do raio, em vez de as reduzir a uma distância única.
- **Inventário municipal georreferenciado**: se o município disponibilizar a localização de cada equipamento (cada semáforo, cada poste de iluminação), o servidor pode associar automaticamente a comunicação ao equipamento mais próximo e agrupar por equipamento, e não por raio.
- **Texto e fotografia já enviados**: a descrição obrigatória (10 a 500 caracteres) contém frequentemente palavras como «apagado», «intermitente» ou «sempre vermelho», e a fotografia mostra o estado da lâmpada; estes dados podem apoiar a triagem municipal sem exigir campos novos.

Nenhuma destas medidas acrescenta passos ao formulário; a confirmação «É esta» / «É outra», já existente (cenário (d)), continua a ser o recurso final quando a informação automática é ambígua.

### 9.2 O contador `comunicacoes` mede a urgência?

Não diretamente. O contador mede quantas identidades distintas comunicaram ou reforçaram a ocorrência, o que reflete sobretudo **quantas pessoas passaram pelo local e usam a aplicação**, e não a gravidade do problema. As principais distorções são:

- **Exposição desigual**: um buraco numa avenida movimentada acumula comunicações muito mais depressa do que um buraco perigoso numa rua secundária; o mesmo acontece entre zonas com maior ou menor adesão digital.
- **Identificadores anónimos falsos**: o UUID é gerado no dispositivo e guardado na loja `meta`; limpar os dados do site, usar uma janela privada ou outro browser gera um UUID novo, e cada um conta como um cidadão diferente. O servidor apenas verifica se o valor tem formato de UUID.
- **Dupla contagem entre identidades**: a mesma pessoa pode reforçar uma ocorrência anonimamente e, depois de entrar, reforçá-la de novo com a conta, porque o UUID anónimo e `github:<id>` são identidades distintas para o servidor.
- **Gravidade da categoria**: um semáforo apagado num cruzamento é, em regra, mais urgente do que sinalização danificada, independentemente do número de comunicações.

Como mitigação, propõe-se: ponderar o contador por um fator de gravidade da categoria e por uma estimativa do tráfego local; limitar o número de identidades anónimas novas aceites por endereço IP num dado intervalo; dar mais peso a comunicações com fotografia; e apresentar ao município, separadamente, o número de contas autenticadas e o número de identificadores anónimos, mantendo a triagem final a cargo de um técnico.

**O que muda com OAuth.** Com sessão, a identidade é `<fornecedor>:<id>` e é a mesma em todos os dispositivos: no cenário (j), a mesma conta reforçou a mesma ocorrência em dois browsers e o contador subiu uma só vez. Criar identidades falsas passa a exigir criar contas no fornecedor, o que é mais custoso do que gerar um UUID, embora continue possível (uma conta GitHub é gratuita). Como a comunicação anónima se mantém, o problema não desaparece: atenua-se para os cidadãos autenticados, e torna-se possível distinguir no contador as comunicações de contas das anónimas.

### 9.3 Chaves de idempotência em memória, em MongoDB e após expirar

**Com as chaves em memória**, um reinício do servidor entre a primeira tentativa (processada, mas cuja resposta se perdeu, como no cenário (g)) e a segunda apagava o registo da chave. A segunda tentativa era tratada como um pedido novo e a operação voltava a ser executada. Na implementação atual, isso não duplica a ocorrência, porque o cidadão já consta de `cidadaos`: a criação repetida encontra a ocorrência recém-criada como semelhante e responde `200` com `resultado: "ja-comunicada"`, e o reforço repetido responde `ja-comunicada`. Contudo, o cliente recebe uma resposta diferente da original (regista «Já tinha comunicado» em vez de «Criada — n.º …»), e, se a ocorrência tiver sido entretanto marcada como resolvida, a repetição cria uma segunda ocorrência (ou recebe `410` no caso do reforço). A garantia de idempotência dependia, portanto, de o processo não reiniciar.

**Com a coleção `ChaveIdempotencia`**, a chave, o *hash* do corpo, o código HTTP, os cabeçalhos e o corpo da resposta ficam gravados no MongoDB, com índice único em `{ cidadao, chave }`. Como se observou no teste da secção 5.2, após reiniciar o servidor, a repetição do pedido devolveu `201 Created` com `Idempotent-Replayed: true` e o corpo original, sem reexecutar a escrita. O índice único resolve também o caso de duas tentativas concorrentes: a segunda falha com o erro `11000` e devolve a resposta gravada pela primeira.

**Se a segunda tentativa chegar depois de a chave expirar** (índice TTL de 24 horas em `criadaEm`; o processo de limpeza do MongoDB corre aproximadamente a cada 60 segundos, pelo que a remoção não é instantânea), o servidor já não encontra a chave e volta ao comportamento descrito para a memória: executa de novo a operação, normalmente com resposta `ja-comunicada`, deixa de detetar a reutilização da chave com outro corpo (`409`) e grava uma nova chave. Na prática, este caso exige que o dispositivo fique mais de 24 horas sem conseguir repetir o envio depois de a primeira resposta se ter perdido, já que o backoff do cliente está limitado a 60 segundos. O prazo de 24 horas é, por isso, um compromisso entre o espaço ocupado na base de dados e a janela em que a repetição é garantidamente segura.

### 9.4 Dados pessoais e RGPD

O Reporta recolhe ou pode recolher os seguintes dados pessoais:

- **Fotografias**, que podem mostrar rostos de pessoas ou matrículas de veículos (dados de terceiros que não consentiram). A fotografia é servida em `GET /v1/ocorrencias/{id}/fotografia` sem autenticação.
- **Localização precisa com data e hora**, que, associada a um identificador estável, permite inferir hábitos e percursos do cidadão.
- **Identificador do dispositivo** (UUID em `X-Cidadao`), que é um identificador em linha e, portanto, dado pessoal nos termos do considerando 30 do RGPD.
- **Conta OAuth**: o identificador `<fornecedor>:<id>` guardado em `Ocorrencia.cidadaos` e `ChaveIdempotencia.cidadao`, e o nome público, guardado apenas no JWT do cookie de sessão.
- **Endereço IP** nos registos do servidor e do alojamento.

Medidas que o RGPD exigiria:

- **Licitude e transparência** (artigos 6.º, 13.º e 14.º): definir a base jurídica (para um município, o exercício de funções de interesse público) e disponibilizar uma política de privacidade que indique finalidades, prazos de conservação e destinatários, antes da primeira comunicação.
- **Minimização** (artigo 5.º, n.º 1, alínea c)): já aplicada no âmbito OAuth `read:user`, no facto de o token do fornecedor ser descartado no servidor, na remoção de `cidadaos` das respostas públicas (`dadosPublicos`) e na recodificação da fotografia em `canvas`, que elimina os metadados EXIF (incluindo coordenadas GPS da câmara). Faltaria desfocar rostos e matrículas antes de disponibilizar fotografias publicamente, ou restringir o acesso às fotografias aos técnicos municipais.
- **Limitação da conservação** (artigo 5.º, n.º 1, alínea e)): apagar fotografias e a lista `cidadaos` decorrido um prazo após a ocorrência passar a `resolvida`, à semelhança do TTL já usado nas chaves de idempotência.
- **Direitos dos titulares** (artigos 15.º a 17.º): permitir ao cidadão autenticado consultar e apagar as suas comunicações; o campo `cidadaos` já permite localizá-las.
- **Segurança** (artigo 32.º): HTTPS obrigatório em produção (o cookie `Secure` já o pressupõe), acesso à base de dados restrito e cifrado, e proteção do `ADMIN_TOKEN` e do `SESSAO_SEGREDO`.
- **Proteção de dados desde a conceção e avaliação de impacto** (artigos 25.º e 35.º): dada a recolha sistemática de localização e de imagens da via pública, justifica-se uma avaliação de impacto sobre a proteção de dados.
- **Subcontratantes e transferências** (artigo 28.º e capítulo V): contrato com o fornecedor de alojamento da base de dados (por exemplo, MongoDB Atlas) e verificação da região dos dados; o GitHub é uma entidade dos EUA, pelo que a entrada com conta implica uma transferência internacional que deve ser comunicada ao cidadão.

---

## 10. Vídeo de demonstração

Vídeo com até 3 minutos que mostra os cenários (b), (d) e (f) da 4.7: _(indicar a localização, por exemplo `capturas/demonstracao.mp4` ou ligação)_.

---

## 11. Mapa do código

Cada ficheiro começa com um comentário que resume o seu conteúdo, e cada função tem um comentário que explica o que faz.

| Onde | O que lá está |
| :--- | :--- |
| `servidor/servidor.js` | Modelos MongoDB (`Ocorrencia`, `Fotografia`, `ChaveIdempotencia`, `Contador`), identificação do cidadão (`obterCidadao`), procura de semelhantes, idempotência (`executarPOST`), simulações 503 e perda de resposta, todas as rotas `/v1` exceto as de autenticação, arranque. |
| `servidor/auth.js` | Etapa 4.6: `GET /v1/auth/github/inicio` (state, PKCE, cookie temporário), `GET /v1/auth/github/retorno` (validação do state, troca do código, cookie de sessão), `GET` e `DELETE /v1/sessao`, `lerSessao()`. |
| `servidor/geo.js` | Distância em metros entre duas coordenadas (Haversine). |
| `servidor/public/index.html` | Estrutura da página: topo com sessão, aviso de sessão expirada, formulário, painel de candidatas, lista *As minhas comunicações*. |
| `servidor/public/bd.js` | IndexedDB: lojas `ocorrencias`, `pendentes`, `minhas` e `meta`; identidade anónima e da conta; fila de pendentes; transação de confirmação; cursor do pull. |
| `servidor/public/sincronizacao.js` | Envio das pendentes com a identidade certa (anónima ou conta), tratamento de 401/4xx/5xx, pull com cursor, `executarSincronizacao()`. |
| `servidor/public/sw.js` | Service worker: cache da interface, exclusão de `/v1`, evento `sync`, mensagens às páginas (`sessao-expirada`, etc.). |
| `servidor/public/app.js` | Backoff, plano B do Firefox, sessão na interface (Entrar / nome / Sair), lista *As minhas comunicações*, gatilhos de sincronização, `navigator.storage.persist()`. |
| `servidor/public/formulario.js` | Formulário: GPS e mapa Leaflet, redução da fotografia, procura de semelhantes, «É esta» / «É outra», gravação na fila. |
| `servidor/public/estilos.css` | Estilos, incluindo os estados que não dependem só da cor e o foco visível. |
| `reporta.openapi.yaml` | Contrato da API, versão 1.0.0, com os esquemas de segurança `sessao` (cookie) e `cidadao` (`X-Cidadao`). |

---

## 12. Instruções de Arranque

1. Instalar o Node.js (versão 20.6 ou superior, para `--env-file`).
2. Obter uma base MongoDB:
   - **local:** instalar o MongoDB Community Server e usar `MONGODB_URI=mongodb://127.0.0.1:27017/reporta`;
   - **alojada:** criar um cluster gratuito no MongoDB Atlas, criar um utilizador da base de dados, autorizar o endereço IP e copiar a *connection string* para `MONGODB_URI`.
3. Na pasta `servidor`, criar o `.env` a partir de `.env.exemplo` e preencher as variáveis:

   | Variável | Obrigatória | Significado |
   | :--- | :--- | :--- |
   | `PORTO` | não (3000) | Porto HTTP do servidor. |
   | `MONGODB_URI` | sim | Ligação ao MongoDB (passo 2). |
   | `ADMIN_TOKEN` | sim, para `PATCH /v1/admin/...` | Valor do cabeçalho `X-Admin-Token`. |
   | `SIMULAR_PERDA_RESPOSTA` | não (`0`) | `1` fecha a ligação depois de gravar a primeira resposta de cada chave (cenário (g)). |
   | `SIMULAR_503` | não (`0`) | Número de pedidos POST iniciais respondidos com `503` (cenário (f)). |
   | `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET` | só para a 4.6 | Credenciais da OAuth App no GitHub (secção 6.1). |
   | `OAUTH_URL_RETORNO` | só para a 4.6 | `http://localhost:<PORTO>/v1/auth/github/retorno`, igual ao registado no GitHub. |
   | `SESSAO_SEGREDO` | só para a 4.6 | Segredo para assinar os JWT de sessão. |
   | `SESSAO_DURACAO_S` | não (8 h) | Duração da sessão em segundos; usar `60` só no ensaio da sessão expirada. |

4. Executar `npm install` e depois `node --env-file=.env servidor.js` (ou `npm start`).
5. Abrir `http://localhost:3000` no browser. Os cookies `Secure` e o service worker exigem um contexto seguro: `localhost` é aceite pelos browsers, mas um endereço da rede local (por exemplo, `http://192.168.1.10:3000`) não é. Para testar no telemóvel, usar o reencaminhamento de portas do Chrome (`chrome://inspect` → *Port forwarding*), para que o telemóvel aceda também a `http://localhost:3000`.

### 12.1 Ensaio num clone limpo

_(Registar aqui a data e o resultado do ensaio.)_

```
git clone <url-do-repositório> ensaio-entrega
cd ensaio-entrega/<pasta-do-servidor>
copy .env.exemplo .env        # preencher conforme a tabela acima
npm install
node --env-file=.env servidor.js
# T1 passou: (sim/não)
```

### 12.2 Marcação da entrega

```
git tag entrega-final
git push origin entrega-final
```


---

## 13. Guia de verificação, passo a passo

Este guia serve para confirmar, sem ajuda, que cada requisito funciona. Segue as partes pela ordem. Em cada passo está escrito **o que abrir**, **o que fazer** e **o que deves ver**. Se o que vês for diferente, o requisito não está cumprido: anota o passo e corrige antes da entrega.

### 13.0 Lista de requisitos e onde se verificam

Marca cada linha com ✅ quando o passo correspondente der o resultado esperado.

| Requisito (critério de aceitação) | Obrigatório? | Passo deste guia | ✅ |
| :--- | :--- | :--- | :--- |
| O servidor arranca num clone limpo da tag `entrega-final` com `npm install` e `node --env-file=.env servidor.js` | Sim | 13.11 | |
| O repositório não tem `node_modules/`, `.env` nem segredos; `package.json` só tem express, mongoose e jsonwebtoken; o cliente só usa Leaflet | Sim | 13.10 | |
| `reporta.openapi.yaml` (versão 1.0.0) valida sem erros e corresponde ao servidor | Sim | 13.9 | |
| T1 a T7 e cenários (a) a (i) dão os resultados registados no registo.md | Sim | 13.4, 13.6 e tabela da secção 2 | |
| registo.md completo (diagnóstico, tabela 4.1, «Antes de avançar», raios, T1–T7, cenários com capturas, gatilhos, reflexão 4.8, arranque) | Sim | 13.13 | |
| Vídeo até 3 minutos com os cenários (b), (d) e (f) | Sim | 13.12 | |
| A interface usa-se no telemóvel; estados distinguíveis sem depender só da cor | Sim | 13.8 | |
| Pedido ao fornecedor com `state`, `code_challenge`, `code_challenge_method=S256`; `state` alterado → 400 sem sessão | 4.6 | 13.5 (passos 1–3) e 13.7 (passo 2) | |
| Cookie `HttpOnly`, `Secure`, `SameSite=Lax`, não legível por `document.cookie`; nenhum token em IndexedDB, Cache Storage, localStorage ou respostas `/v1` | 4.6 | 13.7 (passos 3–4) | |
| `GET /v1/sessao` reflete a sessão; `DELETE /v1/sessao` termina-a sem apagar pendentes | 4.6 | 13.5 e 13.7 (passo 9) | |
| Mesma conta em dois browsers: contador sobe uma vez; alteração chega aos dois sem recarregar | 4.6 | 13.7 (passo 5) | |
| Cidadão autenticado sem rede: pendente enviada com a conta quando a rede volta | 4.6 | 13.7 (passo 6) | |
| Pendentes anónimas criadas antes de entrar são enviadas como anónimas | 4.6 | 13.7 (passo 7) | |
| Sessão expirada com pendentes: pára sem erro, pede nova entrada, cada pendente chega uma vez | 4.6 | 13.7 (passo 8) | |
| registo.md indica o fornecedor e como configurar OAuth | 4.6 | secção 6.1 (já feito) | |

### 13.1 Preparar o computador (fazer uma vez)

1. **Abrir o projeto.** Abre o **VS Code** → *File* → *Open Folder…* → escolhe a pasta `Sprints\E2-04`.
2. **Abrir um terminal Git Bash.** No VS Code: menu *Terminal* → *New Terminal*. No canto direito do painel do terminal, clica na seta ao lado do `+` e escolhe **Git Bash**. Todos os comandos deste guia são escritos neste tipo de terminal.
3. **Confirmar o Node.js.** Escreve `node --version`. Deves ver `v20.6` ou superior (por exemplo, `v22.11.0`). Se for mais antigo, instala a versão LTS em nodejs.org.
4. **Confirmar o MongoDB.**
   - Se usam **MongoDB local**: escreve `mongosh --eval "db.runCommand({ ping: 1 })"`. Deves ver `{ ok: 1 }`. Se der erro de ligação, abre *Serviços* do Windows (tecla Windows → escrever «Serviços»), procura **MongoDB Server** e clica em *Iniciar*.
   - Se usam **MongoDB Atlas**: não é preciso nada; o endereço está em `MONGODB_URI` no `.env`.
5. **Rever o `.env`.** No VS Code, abre `servidor/.env` e confirma:
   - `MONGODB_URI`, `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET`, `OAUTH_URL_RETORNO` e `SESSAO_SEGREDO` estão preenchidos;
   - `SIMULAR_PERDA_RESPOSTA=0` e `SIMULAR_503=0`;
   - **não** existe a linha `SESSAO_DURACAO_S` (só se usa no passo 13.7.8).
6. **Trocar o `ADMIN_TOKEN`.** O valor atual ficou num commit antigo publicado no GitHub. No terminal escreve:
   ```bash
   node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
   ```
   Copia o resultado e cola-o no `.env` em `ADMIN_TOKEN=` (substituindo o valor antigo). Grava (Ctrl+S).

### 13.2 Arrancar o servidor (Terminal 1)

1. No terminal Git Bash do VS Code, escreve:
   ```bash
   cd servidor
   npm install
   node --env-file=.env servidor.js
   ```
2. **Deves ver:** `Servidor Reporta disponível em http://localhost:3000`. Não deve aparecer o aviso «OAuth não configurado».

   **Se aparecer `Erro ao ligar ao MongoDB: connect ECONNREFUSED 127.0.0.1:27017`:** o servidor está bem, mas o MongoDB do computador está desligado. Resolve assim e volta a correr `node --env-file=.env servidor.js`:
   - **Ligar o MongoDB (se já está instalado):** tecla Windows → escreve **Serviços** → abre → procura **MongoDB Server (MongoDB)** → botão direito → **Iniciar**. Para não ter de repetir, botão direito → *Propriedades* → *Tipo de arranque*: **Automático** → *OK*.
   - **Se não aparecer «MongoDB Server» nos Serviços, não está instalado:** vai a `https://www.mongodb.com/try/download/community`, descarrega o **MongoDB Community Server** para Windows (`.msi`) e instala com as opções por omissão, deixando marcado **Install MongoD as a Service**. Instala também o **mongosh** (`https://www.mongodb.com/try/download/shell`), que é usado nos testes. Depois de instalar, o serviço arranca sozinho.
   - **Alternativa sem instalar nada (MongoDB Atlas):** em `https://www.mongodb.com/cloud/atlas/register` cria uma conta e um cluster gratuito (M0); em *Database Access* cria um utilizador com palavra-passe; em *Network Access* → *Add IP Address* → *Allow access from anywhere*; em *Connect* → *Drivers* copia o endereço `mongodb+srv://…`, troca `<password>` pela palavra-passe e acrescenta `/reporta` antes do `?`. Cola esse endereço em `MONGODB_URI=` no `.env`.
   - **Confirmar que o MongoDB responde:** `mongosh --eval "db.runCommand({ ping: 1 })"` deve dar `{ ok: 1 }`.
3. **Deixa este terminal aberto** durante todos os testes. Para parar o servidor: clica no terminal e carrega em **Ctrl+C**. Para o voltar a arrancar: seta para cima (↑) e Enter.

> Sempre que este guia disser «**reinicia o servidor**»: grava o `.env`, vai ao Terminal 1, Ctrl+C, seta ↑, Enter.

### 13.3 Preparar o segundo terminal (Terminal 2)

1. No VS Code, abre outro terminal: no painel do terminal, seta ao lado do `+` → **Git Bash**. Fica na pasta `E2-04`.
2. Cola estas linhas e carrega em Enter (definem atalhos usados nos comandos seguintes):
   ```bash
   B=http://localhost:3000
   J="Content-Type: application/json"
   ADMIN=$(grep '^ADMIN_TOKEN=' servidor/.env | cut -d= -f2- | tr -d '\r')
   MONGO=$(grep '^MONGODB_URI=' servidor/.env | cut -d= -f2- | tr -d '\r')
   echo "servidor: $B"
   ```
3. **Começar com a base de dados vazia** (apaga **todos** os dados da base do Reporta; usar só em testes):
   ```bash
   mongosh "$MONGO" --quiet --eval "db.dropDatabase()"
   ```
   **Deves ver:** `{ ok: 1, dropped: 'reporta' }`.

> Se fechares o Terminal 2, repete o passo 2 quando o abrires de novo.

### 13.4 Testes da API com `curl` (Terminal 2)

Copia cada bloco tal como está. Em cada resposta, a **primeira linha** (`HTTP/1.1 …`) é o código de estado.

**Passo 1 — Categorias.**
```bash
curl -s $B/v1/categorias
```
Deves ver as cinco categorias com os raios: buraco 15, semaforo 40, iluminacao 20, sinalizacao 20, outro 10.

**Passo 2 — Criar uma ocorrência (cidadão A).**
```bash
curl -s -i -X POST $B/v1/ocorrencias -H "$J" \
  -H "X-Cidadao: 11111111-1111-4111-8111-111111111111" \
  -H "Idempotency-Key: aaaaaaaa-0000-4000-8000-000000000001" \
  -d '{"categoria":"buraco","descricao":"Buraco grande junto a passadeira","localizacao":{"lat":40.66100,"lng":-7.91200,"precisao":5}}'
```
Deves ver: `HTTP/1.1 201 Created`, um cabeçalho `Location: /v1/ocorrencias/…` e no corpo `"resultado":"criada"` e `"comunicacoes":1`.

**Passo 3 — Repetir exatamente o mesmo pedido (idempotência).** Seta ↑ no terminal para voltar ao comando anterior e Enter.
Deves ver: outra vez `201 Created`, **mais** o cabeçalho `Idempotent-Replayed: true`, e a mesma resposta (`"comunicacoes":1`, mesmo `id`). Não foi criada outra ocorrência.

**Passo 4 — Mesma chave com outro corpo.**
```bash
curl -s -i -X POST $B/v1/ocorrencias -H "$J" \
  -H "X-Cidadao: 11111111-1111-4111-8111-111111111111" \
  -H "Idempotency-Key: aaaaaaaa-0000-4000-8000-000000000001" \
  -d '{"categoria":"buraco","descricao":"Outra descricao diferente","localizacao":{"lat":40.66100,"lng":-7.91200,"precisao":5}}'
```
Deves ver: `HTTP/1.1 409 Conflict`.

**Passo 5 — Cidadão B no mesmo sítio (reforço automático).**
```bash
curl -s -i -X POST $B/v1/ocorrencias -H "$J" \
  -H "X-Cidadao: 22222222-2222-4222-8222-222222222222" \
  -H "Idempotency-Key: aaaaaaaa-0000-4000-8000-000000000002" \
  -d '{"categoria":"buraco","descricao":"Buraco na estrada perto da escola","localizacao":{"lat":40.66101,"lng":-7.91201,"precisao":5}}'
```
Deves ver: `HTTP/1.1 200 OK`, `"resultado":"reforcada"` e `"comunicacoes":2`.

**Passo 6 — Cidadão A tenta outra vez, com chave nova.**
```bash
curl -s -i -X POST $B/v1/ocorrencias -H "$J" \
  -H "X-Cidadao: 11111111-1111-4111-8111-111111111111" \
  -H "Idempotency-Key: aaaaaaaa-0000-4000-8000-000000000003" \
  -d '{"categoria":"buraco","descricao":"Buraco grande junto a passadeira","localizacao":{"lat":40.66100,"lng":-7.91200,"precisao":5}}'
```
Deves ver: `200 OK`, `"resultado":"ja-comunicada"` e `"comunicacoes":2` (não subiu).

**Passo 7 — Procurar semelhantes e guardar o id.**
```bash
curl -s "$B/v1/ocorrencias/semelhantes?categoria=buraco&lat=40.66100&lng=-7.91200"
ID=$(curl -s "$B/v1/ocorrencias/semelhantes?categoria=buraco&lat=40.66100&lng=-7.91200" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
echo "ID = $ID"
```
Deves ver: `{"candidatas":[{"ocorrencia":{…},"distancia":0}]}` e depois `ID = ` seguido de um código comprido. Se `ID` ficar vazio, a base não estava limpa: repete 13.3 (passo 3) e começa de novo no passo 2.

**Passo 8 — Reforço explícito («É esta») pelo cidadão C.**
```bash
curl -s -i -X POST $B/v1/ocorrencias/$ID/reforcos -H "$J" \
  -H "X-Cidadao: 33333333-3333-4333-8333-333333333333" \
  -H "Idempotency-Key: aaaaaaaa-0000-4000-8000-000000000004" -d '{}'
```
Deves ver: `HTTP/1.1 201 Created`, `"resultado":"reforcada"` e `"comunicacoes":3`.

**Passo 9 — Pull (alterações) do cidadão A.**
```bash
curl -s "$B/v1/ocorrencias/alteracoes?desde=0" -H "X-Cidadao: 11111111-1111-4111-8111-111111111111"
```
Deves ver: `{"alteracoes":[{…a ocorrência…}],"cursor":N}`. **Anota o número N.** A lista `cidadaos` **não** aparece (é privada).

**Passo 10 — O município resolve a ocorrência.**
```bash
curl -s -X PATCH $B/v1/admin/ocorrencias/$ID -H "$J" -H "X-Admin-Token: $ADMIN" -d '{"estado":"resolvida"}'
```
Deves ver: a ocorrência com `"estado":"resolvida"`.

**Passo 11 — Pull desde o cursor anotado.** Troca `N` pelo número do passo 9:
```bash
curl -s "$B/v1/ocorrencias/alteracoes?desde=N" -H "X-Cidadao: 11111111-1111-4111-8111-111111111111"
```
Deves ver: só a ocorrência com `"estado":"resolvida"` e um cursor maior do que N.

**Passo 12 — Reforçar uma ocorrência resolvida (cenário h).**
```bash
curl -s -i -X POST $B/v1/ocorrencias/$ID/reforcos -H "$J" \
  -H "X-Cidadao: 44444444-4444-4444-8444-444444444444" \
  -H "Idempotency-Key: aaaaaaaa-0000-4000-8000-000000000005" -d '{}'
```
Deves ver: `HTTP/1.1 410 Gone`.

**Passo 13 — Nova comunicação no mesmo sítio depois de resolvida.**
```bash
curl -s -i -X POST $B/v1/ocorrencias -H "$J" \
  -H "X-Cidadao: 44444444-4444-4444-8444-444444444444" \
  -H "Idempotency-Key: aaaaaaaa-0000-4000-8000-000000000006" \
  -d '{"categoria":"buraco","descricao":"O buraco voltou a abrir","localizacao":{"lat":40.66100,"lng":-7.91200,"precisao":5}}'
```
Deves ver: `201 Created` e `"resultado":"criada"` (as resolvidas não contam como semelhantes).

**Passo 14 — «É outra» (lista `recusadas`).**
```bash
ID2=$(curl -s "$B/v1/ocorrencias/semelhantes?categoria=buraco&lat=40.66100&lng=-7.91200" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
curl -s -i -X POST $B/v1/ocorrencias -H "$J" \
  -H "X-Cidadao: 55555555-5555-4555-8555-555555555555" \
  -H "Idempotency-Key: aaaaaaaa-0000-4000-8000-000000000007" \
  -d "{\"categoria\":\"buraco\",\"descricao\":\"Outro buraco do lado oposto\",\"localizacao\":{\"lat\":40.66100,\"lng\":-7.91200,\"precisao\":5},\"recusadas\":[\"$ID2\"]}"
```
Deves ver: `201 Created` e `"resultado":"criada"` (não reforçou a candidata recusada).

**Passo 15 — Erros de validação.** Corre um de cada vez:
```bash
# Sem identificação -> 401
curl -s -i -X POST $B/v1/ocorrencias -H "$J" -d '{}' | head -1

# Idempotency-Key que não é UUID -> 400
curl -s -i -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: 11111111-1111-4111-8111-111111111111" -H "Idempotency-Key: abc" -d '{}' | head -1

# Descrição curta -> 400
curl -s -i -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: 11111111-1111-4111-8111-111111111111" \
  -d '{"categoria":"buraco","descricao":"curta","localizacao":{"lat":40.661,"lng":-7.912,"precisao":5}}' | head -1

# Fotografia que não é JPEG -> 400
curl -s -i -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: 11111111-1111-4111-8111-111111111111" \
  -d '{"categoria":"outro","descricao":"Teste de fotografia invalida","localizacao":{"lat":40.70,"lng":-7.90,"precisao":5},"fotografia":"data:image/png;base64,AAAA"}' | head -1

# Administração sem token -> 403
curl -s -i -X PATCH $B/v1/admin/ocorrencias/qualquer -H "$J" -d '{"estado":"resolvida"}' | head -1

# Pull sem identificação -> 401
curl -s -i "$B/v1/ocorrencias/alteracoes?desde=0" | head -1
```
Deves ver, por ordem: `401`, `400`, `400`, `400`, `403`, `401`.

**Passo 16 — Dois pedidos ao mesmo tempo (serialização).**
```bash
curl -s -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: 66666666-6666-4666-8666-666666666666" \
  -H "Idempotency-Key: aaaaaaaa-0000-4000-8000-000000000008" \
  -d '{"categoria":"iluminacao","descricao":"Candeeiro apagado na rua","localizacao":{"lat":40.65000,"lng":-7.90000,"precisao":5}}' &
curl -s -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: 77777777-7777-4777-8777-777777777777" \
  -H "Idempotency-Key: aaaaaaaa-0000-4000-8000-000000000009" \
  -d '{"categoria":"iluminacao","descricao":"Candeeiro sem luz a noite","localizacao":{"lat":40.65001,"lng":-7.90001,"precisao":5}}' &
wait
```
Deves ver: uma resposta com `"criada"` e a outra com `"reforcada"` e `"comunicacoes":2` (nunca duas `"criada"`).

**Passo 17 — Idempotência depois de reiniciar o servidor.** Reinicia o servidor (Terminal 1) e, no Terminal 2, repete o comando do **passo 2**.
Deves ver: `201 Created` com `Idempotent-Replayed: true` (a chave estava guardada no MongoDB).

**Passo 18 — Simulação de falha 503 (cenário f).** No `.env` põe `SIMULAR_503=2`, grava e reinicia o servidor. Depois:
```bash
for i in 1 2 3; do
  curl -s -o /dev/null -w "%{http_code}\n" -X POST $B/v1/ocorrencias -H "$J" \
    -H "X-Cidadao: 88888888-8888-4888-8888-888888888888" \
    -H "Idempotency-Key: aaaaaaaa-0000-4000-8000-000000000010" \
    -d '{"categoria":"sinalizacao","descricao":"Sinal de stop caido no chao","localizacao":{"lat":40.64,"lng":-7.89,"precisao":5}}'
done
```
Deves ver três linhas: `503`, `503`, `201`. **No fim, volta a pôr `SIMULAR_503=0` e reinicia.**

**Passo 19 — Simulação de perda de resposta (cenário g).** No `.env` põe `SIMULAR_PERDA_RESPOSTA=1` (com `SIMULAR_503=0`), grava e reinicia. Depois:
```bash
for i in 1 2; do
  curl -s -i -X POST $B/v1/ocorrencias -H "$J" \
    -H "X-Cidadao: 99999999-9999-4999-8999-999999999999" \
    -H "Idempotency-Key: aaaaaaaa-0000-4000-8000-000000000011" \
    -d '{"categoria":"semaforo","descricao":"Semaforo sempre intermitente","localizacao":{"lat":40.63,"lng":-7.88,"precisao":5}}'
  echo; echo "-----"
done
```
Deves ver: na 1.ª vez, nada (ou `curl: (52) Empty reply from server`): a ocorrência foi gravada mas a resposta «perdeu-se». Na 2.ª vez, `201 Created` com `Idempotent-Replayed: true`. **No fim, volta a pôr `SIMULAR_PERDA_RESPOSTA=0` e reinicia.**

### 13.5 Testes da autenticação com `curl` (Terminal 2)

**Passo 1 — Início da entrada.**
```bash
curl -s -i -c cookies.txt $B/v1/auth/github/inicio | grep -i "^HTTP\|^Location\|^Set-Cookie"
```
Deves ver: `HTTP/1.1 302 Found`; uma linha `Location: https://github.com/login/oauth/authorize?…` que contém `state=`, `code_challenge=` e `code_challenge_method=S256`; e `Set-Cookie: oauth_tmp=…; Max-Age=600; Path=/v1/auth; HttpOnly; Secure; SameSite=Lax`.

**Passo 2 — Retorno com o `state` alterado.**
```bash
curl -s -i -b cookies.txt "$B/v1/auth/github/retorno?code=qualquer&state=ALTERADO"
```
Deves ver: `HTTP/1.1 400 Bad Request`, a mensagem «O parâmetro state está em falta ou não é válido.» e só um `Set-Cookie: oauth_tmp=;` (a apagar o temporário). **Não** pode aparecer `Set-Cookie: sessao=`.

**Passo 3 — Recusa no GitHub.**
```bash
curl -s -i -b cookies.txt "$B/v1/auth/github/retorno?error=access_denied" | grep -i "^HTTP\|^Location"
```
Deves ver: `302 Found` e `Location: /?entrada=recusada` (nunca `500`).

**Passo 4 — Sessão, sessão inválida e saída.**
```bash
curl -s $B/v1/sessao; echo
curl -s -i -H "Cookie: sessao=invalido" "$B/v1/ocorrencias/alteracoes?desde=0" | head -1
curl -s -i -X DELETE $B/v1/sessao | head -1
rm -f cookies.txt
```
Deves ver: `{"autenticado":false}`, depois `401`, depois `204`.

### 13.6 Cenários (a) a (i) no browser

**Preparação (uma vez):**
1. Abre o **Chrome** e vai a `http://localhost:3000`.
2. Carrega em **F12** para abrir as DevTools.
3. **Fixar a localização** (sem isto o GPS falha sem rede): nas DevTools, carrega em **Ctrl+Shift+P**, escreve `sensors` e escolhe **Show Sensors**. Em *Location*, escolhe *Other…* e põe **Latitude** `40.661` e **Longitude** `-7.912`. Quando o site pedir autorização de localização, clica em **Permitir**.
4. Para ficar **sem rede**: DevTools → separador **Application** → à esquerda **Service workers** → marca a caixa **Offline**. Para voltar a ter rede, desmarca-a. (Esta caixa corta a rede à página e ao service worker.)
5. Para ver os dados guardados: **Application** → à esquerda **IndexedDB** → **reporta-bd** → `pendentes`, `minhas`, `ocorrencias`, `meta`. Para atualizar a vista, clica com o botão direito em `reporta-bd` → *Refresh*.

**(a) Comunicar sem rede.**
1. Marca **Offline**. No topo da página deve aparecer `[OFFLINE] Sem ligação`.
2. No formulário: Categoria **Buraco na estrada**, Descrição `Buraco grande no meio da estrada`, clica em **Obter localização GPS** e depois em **Enviar comunicação**.
3. **Deves ver:** em *As minhas comunicações*, «Por enviar (0 tentativas)»; em IndexedDB → `pendentes`, um registo com `attempts: 0`, `idempotencyKey` e `cidadao` (o UUID).

**(b) A rede volta (sincronização).**
1. Desmarca **Offline**.
2. **Deves ver**, sem recarregar a página: o item passa a «Criada — n.º …» e «Estado da ocorrência: aberta»; `pendentes` fica vazia e o registo aparece em `minhas` e `ocorrencias`.

**(c) Semelhante: «É esta».**
1. Abre uma **janela anónima** do Chrome (Ctrl+Shift+N), que conta como outro cidadão. Vai a `http://localhost:3000`, abre F12 e fixa a mesma localização (passo 3 da preparação).
2. Preenche Buraco, Descrição `Buraco grande junto ao passeio`, **Obter localização GPS**, **Enviar comunicação**.
3. **Deves ver** o painel «Ocorrências semelhantes encontradas» com a ocorrência da alínea (a). Clica em **É esta**.
4. **Deves ver:** «Juntada à n.º … (2 comunicações)».

**(d) Semelhante: «É outra».**
1. Ainda na janela anónima, preenche Buraco, Descrição `Outro buraco diferente deste`, **Obter localização GPS**, **Enviar comunicação**.
2. No painel, clica em **É outra**.
3. **Deves ver:** «Criada — n.º …» com um número diferente (nova ocorrência).

**(e) Fotografia grande.**
1. Marca **Offline** (para a pendente ficar guardada e se poder ver).
2. Preenche o formulário e, em *Fotografia*, escolhe uma imagem com **mais de 2 MB** (por exemplo, uma foto do telemóvel).
3. **Deves ver:** «Fotografia preparada (… KB, JPEG)» com um valor **≤ 300 KB**. Depois de enviar, em IndexedDB → `pendentes`, o campo `fotografia` é um **Blob** (não um texto base64). Em *Application* → *Local storage* não há nada.
4. Desmarca **Offline**: a comunicação é enviada.

**(f) Servidor com falhas temporárias (503).**
1. No `.env`, `SIMULAR_503=3`; reinicia o servidor.
2. No browser, abre o separador **Console** das DevTools e envia uma comunicação nova (outra localização: em *Sensors* muda a latitude para `40.670`).
3. **Deves ver:** na Console, mensagens amarelas «[app] Falha na sincronização (tentativa n). Nova tentativa em … ms» com tempos a crescer (no separador *Network* aparecem os pedidos `ocorrencias` com estado `503`, marcados com ⚙ por serem feitos pelo service worker); a lista mostra «Por enviar (1 tentativa)», «(2 tentativas)», …; à 4.ª tentativa fica «Criada — n.º …».
4. Volta a pôr `SIMULAR_503=0` e reinicia.

**(g) Resposta perdida (idempotência).**
1. No `.env`, `SIMULAR_PERDA_RESPOSTA=1`; reinicia o servidor.
2. Envia uma comunicação nova (em *Sensors*, latitude `40.680`).
3. **Deves ver:** primeiro «Por enviar (1 tentativa)», depois «Criada — n.º …».
4. Confirma que não há duplicado, no Terminal 2:
   ```bash
   mongosh "$MONGO" --quiet --eval 'db.ocorrencias.countDocuments({ "localizacao.lat": { $gt: 40.679, $lt: 40.681 } })'
   ```
   Deves ver `1`.
5. Volta a pôr `SIMULAR_PERDA_RESPOSTA=0` e reinicia.

**(h) Reforço de uma ocorrência que entretanto foi resolvida (410).**
1. Na **janela anónima**, com rede, envia uma comunicação no sítio de uma ocorrência aberta (latitude `40.661`) até aparecer o painel de semelhantes.
2. **Antes** de clicar, marca **Offline** nessa janela. Clica em **É esta**: fica «Por enviar».
3. Em DevTools → Application → IndexedDB → `reporta-bd` → `pendentes`, copia o valor do campo `ocorrenciaId` dessa pendente. No Terminal 2, resolve essa ocorrência:
   ```bash
   curl -s -X PATCH $B/v1/admin/ocorrencias/<id-da-ocorrência> -H "$J" -H "X-Admin-Token: $ADMIN" -d '{"estado":"resolvida"}'
   ```
4. Desmarca **Offline**.
5. **Deves ver:** «Erro: Não é possível reforçar uma ocorrência resolvida.» e o botão **Comunicar como nova**. As outras pendentes (se houver) são enviadas na mesma.

**(i) O município muda o estado (pull).**
1. Escolhe uma ocorrência aberta da lista e copia o seu número.
2. No Terminal 2:
   ```bash
   curl -s -X PATCH $B/v1/admin/ocorrencias/<id> -H "$J" -H "X-Admin-Token: $ADMIN" -d '{"estado":"em-resolucao"}'
   ```
3. Volta ao browser e clica na página (ou espera até 20 segundos).
4. **Deves ver**, sem recarregar: «Estado da ocorrência: em-resolucao».

**Cache sem `/v1`.** DevTools → **Application** → **Cache Storage** → `interface-v3`. **Deves ver** só ficheiros da interface (`/`, `/index.html`, `/app.js`, …) e **nenhum** caminho a começar por `/v1/`.

**Tabela de gatilhos.** Confirma no Chrome e no **Firefox** (abre `http://localhost:3000` no Firefox e repete (a) e (b)) que o comportamento corresponde à tabela da secção 3.

### 13.7 Autenticação no browser (etapa 4.6)

**Passo 1 — Entrar.**
1. No Chrome (janela normal), em `http://localhost:3000`, clica em **Entrar com GitHub** e autoriza no GitHub.
2. **Deves ver:** de volta à aplicação, no topo, «Sessão iniciada: <o teu nome>» e o botão **Sair**; o botão «Entrar com GitHub» desaparece.

**Passo 2 — Captura do redirecionamento (para o registo).**
1. Clica em **Sair**. Abre F12 → separador **Network** → marca **Preserve log**.
2. Clica em **Entrar com GitHub**. Na lista do *Network*, clica no pedido **inicio** (estado `302`).
3. Em *Headers* → *Response Headers* → **Location**: deves ver `state=`, `code_challenge=` e `code_challenge_method=S256`.
4. Tira a captura (tecla Windows + Shift + S) e grava-a como `capturas/oauth-redirecionamento.png`.

**Passo 3 — Cookie de sessão (para o registo).**
1. Depois de entrar: DevTools → **Application** → **Cookies** → `http://localhost:3000`.
2. **Deves ver** a linha `sessao` com ✓ em **HttpOnly** e em **Secure**, e **SameSite** = `Lax`.
3. Captura → `capturas/cookie-sessao.png`.

**Passo 4 — Nenhum token visível.** No separador **Console**, cola um bloco de cada vez:
```js
document.cookie
```
Deves ver: um texto que **não** contém `sessao`.
```js
await (await fetch('/v1/sessao')).json()
```
Deves ver: `{autenticado: true, fornecedor: 'github', nome: '…'}`.
```js
const bd = await new Promise((r) => { const p = indexedDB.open('reporta-bd'); p.onsuccess = () => r(p.result); });
for (const nome of bd.objectStoreNames) {
  const tudo = await new Promise((r) => { const p = bd.transaction(nome).objectStore(nome).getAll(); p.onsuccess = () => r(p.result); });
  console.log(nome, tudo.length, 'registos; token?', /gho_|access_token/.test(JSON.stringify(tudo)));
}
```
Deves ver: uma linha por loja, todas com `token? false`.
```js
for (const n of await caches.keys()) { const c = await caches.open(n); console.log(n, (await c.keys()).map((r) => new URL(r.url).pathname)); }
localStorage.length
```
Deves ver: só ficheiros da interface, sem `/v1/`, e `0`.

Por último, em **Network**, clica em alguns pedidos `/v1/…` (por exemplo, `sessao` e `alteracoes`) → *Response*: nenhum tem `access_token` nem texto começado por `gho_`.

**Passo 5 — Cenário (j): mesma conta em dois browsers.**
1. Entra com a **mesma conta GitHub** no Chrome e no **Firefox**. Põe as duas janelas lado a lado. No Firefox, fixa a localização como no Chrome (Firefox: `about:config` → `geo.provider.network.url` → muda para `data:application/json,{"location":{"lat":40.661,"lng":-7.912},"accuracy":5}`). Em alternativa, arrasta o marcador do mapa para o mesmo sítio.
2. No **Chrome**, comunica uma ocorrência nova num sítio livre (latitude `40.690`).
3. No **Firefox**, comunica no mesmo sítio e escolhe **É esta**.
4. **Deves ver:** no Firefox, «Já tinha comunicado»; o contador da ocorrência fica em **1**. Em até 20 segundos, sem recarregar, a ocorrência aparece também na lista do outro browser.
5. Confirma no Terminal 2:
   ```bash
   mongosh "$MONGO" --quiet --eval 'db.ocorrencias.find({ "localizacao.lat": { $gt: 40.689, $lt: 40.691 } }, { _id: 0, comunicacoes: 1, cidadaos: 1 })'
   ```
   Deves ver `comunicacoes: 1` e `cidadaos: [ 'github:…' ]` (um só).
6. Captura das duas janelas → `capturas/cenario-j.png`.

**Passo 6 — Autenticado e sem rede.**
1. No Chrome, com sessão iniciada, marca **Offline** (Application → Service workers).
2. Envia uma comunicação (latitude `40.700`). Fica «Por enviar».
3. Em IndexedDB → `pendentes`, o campo `cidadao` é `conta:github:<nome>`.
4. Desmarca **Offline**. Fica «Criada — n.º …».
5. No Terminal 2, `cidadaos` dessa ocorrência tem `github:…`:
   ```bash
   mongosh "$MONGO" --quiet --eval 'db.ocorrencias.find({ "localizacao.lat": { $gt: 40.699, $lt: 40.701 } }, { _id: 0, cidadaos: 1 })'
   ```

**Passo 7 — Pendentes anónimas criadas antes de entrar.**
1. No Chrome, clica em **Sair**.
2. No `.env`, põe `SIMULAR_503=1000` e reinicia o servidor (os envios falham, mas entrar no GitHub funciona).
3. Envia uma comunicação (latitude `40.710`). Fica «Por enviar»; em `pendentes`, `cidadao` é o UUID.
4. Clica em **Entrar com GitHub** e entra. A pendente continua «Por enviar».
5. No `.env`, volta a `SIMULAR_503=0` e reinicia o servidor (a sessão mantém-se).
6. Espera até a pendente passar a «Criada» (no máximo 1 minuto).
7. No Terminal 2:
   ```bash
   mongosh "$MONGO" --quiet --eval 'db.ocorrencias.find({ "localizacao.lat": { $gt: 40.709, $lt: 40.711 } }, { _id: 0, cidadaos: 1 })'
   ```
   **Deves ver** um UUID (por exemplo, `'3f2a…-…'`) e **não** `github:…`.

**Passo 8 — Sessão expirada com pendentes na fila.**
1. No `.env`, acrescenta a linha `SESSAO_DURACAO_S=60`; reinicia o servidor.
2. No Chrome: **Sair** e **Entrar com GitHub** de novo (a nova sessão dura 60 s).
3. **Logo a seguir** (antes de passar 1 minuto), marca **Offline**. Envia duas comunicações (latitudes `40.720` e `40.730`). Ficam «Por enviar» e, em `pendentes`, o `cidadao` é `conta:github:<nome>`.
4. Espera **mais de 1 minuto**. Desmarca **Offline**.
5. **Deves ver:** o aviso «⚠ A sessão terminou e há comunicações da conta por enviar… **Entrar de novo**»; as duas continuam «Por enviar»; em `pendentes` continuam lá; a **Console** não mostra erros a vermelho do Reporta.
6. Captura → `capturas/sessao-expirada.png`.
7. Clica em **Entrar de novo** e entra. As duas passam a «Criada».
8. No Terminal 2, cada uma existe uma única vez:
   ```bash
   mongosh "$MONGO" --quiet --eval 'db.ocorrencias.countDocuments({ "localizacao.lat": { $gt: 40.719, $lt: 40.731 } })'
   ```
   Deves ver `2`.
9. **Apaga** a linha `SESSAO_DURACAO_S=60` do `.env` e reinicia.

**Passo 9 — Sair não apaga nada.**
1. Com sessão iniciada, põe `SIMULAR_503=1000` no `.env` e reinicia o servidor (os envios ficam a falhar, mas a página continua com rede).
2. Envia uma comunicação (latitude `40.740`). Fica «Por enviar».
3. Clica em **Sair**.
4. **Deves ver:** o topo volta a «Entrar com GitHub»; a lista *As minhas comunicações* continua igual; a pendente continua em IndexedDB → `pendentes`. Na Console, `await (await fetch('/v1/sessao')).json()` dá `{autenticado: false}`.
5. Volta a pôr `SIMULAR_503=0` e reinicia. A pendente é da conta, por isso aparece o aviso «Entrar de novo»; depois de entrares, é enviada. Isto é o comportamento esperado (uma pendente da conta nunca é enviada como anónima).

### 13.8 Telemóvel, acessibilidade e armazenamento persistente

**Vista de telemóvel.**
1. No Chrome, F12 → carrega em **Ctrl+Shift+M** (barra de dispositivo) → escolhe, por exemplo, *iPhone 12 Pro* ou *Pixel 7*.
2. Confirma: tudo cabe na largura, sem barra de deslocamento horizontal; os botões são fáceis de tocar; dá para preencher e enviar uma comunicação.

**Telemóvel verdadeiro (opcional, mas recomendado).** O telemóvel não pode usar `http://192.168.x.x:3000` (o service worker e o cookie `Secure` exigem `localhost`). Faz assim:
1. No telemóvel Android: *Definições* → *Opções de programador* → ativa **Depuração USB**; liga o cabo ao computador.
2. No Chrome do computador, abre `chrome://inspect/#devices` → **Port forwarding…** → porta `3000` → `localhost:3000` → marca **Enable port forwarding** → *Done*.
3. No Chrome do telemóvel, abre `http://localhost:3000`.

**Estados sem depender só da cor.** Confirma que se lê em texto: `[ONLINE]` / `[OFFLINE]`, «Por enviar (n tentativas)», «Erro: …», «Criada — n.º …», «Juntada à n.º …», «Estado da ocorrência: …», e que os avisos começam com «⚠».

**Teclado.** Clica na barra de endereço e carrega várias vezes em **Tab**: deves conseguir chegar a todos os campos e botões, por ordem, sempre com um contorno visível no elemento ativo, e enviar com **Enter**.

**Lighthouse.**
1. F12 → separador **Lighthouse** (se não aparecer, está em `»`).
2. *Mode*: Navigation; *Device*: **Mobile**; *Categories*: só **Accessibility**. Clica em **Analyze page load**.
3. Anota a pontuação e os problemas na tabela da secção 8. Corrige o que for apontado e repete.

**`persist()` (secção 7).** No **Chrome** e depois no **Firefox**, em `http://localhost:3000`, Console:
```js
await navigator.storage.persisted()
```
Anota `true` ou `false` de cada browser na tabela da secção 7. No Firefox, se aparecer um pedido de autorização de armazenamento, anota também o que escolheste.

### 13.9 Contrato OpenAPI

1. Abre `https://editor.swagger.io` no browser.
2. Menu **File** → **Import file** → escolhe `Sprints/E2-04/reporta.openapi.yaml`.
3. **Deves ver:** do lado esquerdo, sem avisos a vermelho; do lado direito, a documentação com `1.0.0` no título e as operações `/v1/auth/{fornecedor}/inicio`, `/v1/auth/{fornecedor}/retorno`, `/v1/sessao` (GET e DELETE).
4. Confirma que o contrato bate com os testes feitos: criar → 201; reforço automático → 200; reforço com «É esta» → 201; repetido → `Idempotent-Replayed`; 409; 410; 401; 503; sessão `{ autenticado, fornecedor?, nome? }`; `DELETE /v1/sessao` → 204.

### 13.10 Repositório limpo

No Terminal 2 (pasta `E2-04`):

1. **Nada de `node_modules`, `.env` ou segredos no Git:**
   ```bash
   git ls-files | grep -E "node_modules|(^|/)\.env$" || echo "OK: nada encontrado"
   git check-ignore -v servidor/.env servidor/node_modules
   ```
   Deves ver: `OK: nada encontrado` e duas linhas a indicar `servidor/.gitignore` (ou seja, estão ignorados).
2. **Retirar ficheiros antigos que não fazem parte da versão MongoDB** (o `ocorrencias.json` e a pasta `fotografias`, que pode ter uma foto com dados pessoais). Os ficheiros ficam no computador, só deixam de ir para o Git:
   ```bash
   git rm --cached servidor/ocorrencias.json "servidor/fotografias/4d71c15a-b958-4dc7-913a-6b0338bea423.jpg.jpeg"
   ```
   Deves ver duas linhas `rm '…'`. (O `servidor/.gitignore` já tem `ocorrencias.json` e `fotografias/`, para não voltarem a entrar.)
3. **Dependências:**
   ```bash
   cat servidor/package.json
   ```
   Deves ver em `dependencies` só `express`, `mongoose` e `jsonwebtoken`.
4. **Cliente só com Leaflet:**
   ```bash
   grep -n "<script\|<link" servidor/public/index.html
   ```
   Deves ver só scripts locais (`/bd.js`, `/sincronizacao.js`, `/formulario.js`, `/app.js`) e o Leaflet (`unpkg.com/leaflet`).
5. **`.env.exemplo` completo e sem valores reais:**
   ```bash
   cat servidor/.env.exemplo
   ```
   Deves ver `PORTO`, `MONGODB_URI`, `ADMIN_TOKEN`, `SIMULAR_PERDA_RESPOSTA`, `SIMULAR_503`, `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET`, `OAUTH_URL_RETORNO` e `SESSAO_SEGREDO`, com `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET` e `SESSAO_SEGREDO` vazios.

### 13.11 Ensaio num clone limpo

1. **Gravar tudo no Git** (Terminal 2, pasta `E2-04`):
   ```bash
   git add -A .
   git commit -m "Entrega final: OAuth, consolidação e registo"
   git push
   ```
2. **Parar o servidor** do Terminal 1 (Ctrl+C), para libertar a porta 3000.
3. **Clonar para uma pasta nova** (fica na tua pasta pessoal, `C:\Users\santo\ensaio-entrega`):
   ```bash
   cd ~
   git clone https://github.com/rutesanttos1/AI3-2026-2027.git ensaio-entrega
   cd ensaio-entrega
   git checkout tarefa12
   cd Sprints/E2-04/servidor
   ls -a
   ```
   Deves ver: **não** há `node_modules` nem `.env`.
4. **Criar o `.env` como faria o professor:**
   ```bash
   cp .env.exemplo .env
   code .env
   ```
   (Se `code` não funcionar, abre o ficheiro `.env` dessa pasta no VS Code com *File → Open File*.)
   Preenche-o seguindo **só** as instruções da secção 12 e da 6.1 deste registo (podes copiar os valores do teu `.env` original). Grava.
5. **Arrancar:**
   ```bash
   npm install
   node --env-file=.env servidor.js
   ```
   Deves ver: `Servidor Reporta disponível em http://localhost:3000`.
6. **Passar o T1**: noutro terminal, corre o T1 da 4.7 (ver tabela de T1 a T7 na secção 2) e confirma o resultado registado.
7. Regista a data e o resultado na secção 12.1. Depois, Ctrl+C e podes apagar a pasta `ensaio-entrega`.

### 13.12 Vídeo (até 3 minutos)

1. Prepara antes: servidor a correr com `SIMULAR_503=0`, base com pelo menos uma ocorrência aberta, Chrome com as DevTools abertas em *Application*.
2. Grava com a **Barra de Jogo do Windows** (tecla Windows + **Alt + R** para começar e parar; o vídeo fica em *Vídeos → Capturas*) ou com o OBS.
3. Mostra, por esta ordem, e diz em voz alta o que está a acontecer:
   - **(b)** Offline → comunicar → «Por enviar» → desmarcar Offline → «Criada» sem recarregar;
   - **(d)** comunicar perto de uma existente → painel → **É outra** → «Criada» com outro número;
   - **(f)** parar o servidor, pôr `SIMULAR_503=3`, arrancar, comunicar, mostrar na Console os `503` e as tentativas, até «Criada».
4. Confirma que dura **3:00 ou menos** (vê nas propriedades do ficheiro).
5. Coloca-o no repositório (por exemplo, `capturas/demonstracao.mp4`) ou numa ligação partilhada, e escreve a localização na secção 10.

### 13.13 Revisão final do registo.md

Abre este `registo.md` no VS Code e carrega em **Ctrl+Shift+V** (pré-visualização). Confirma que:

1. Não ficou nenhum «_(a preencher)_», «_(a copiar)_» ou «captura a acrescentar».
2. Existem as secções: diagnóstico inicial, tabela da 4.1, «Antes de avançar» (4.1 e 4.2), justificação dos raios, T1 a T7, cenários (a) a (i) com capturas, tabela de gatilhos, reflexão 4.8, armazenamento persistente, vídeo e instruções de arranque.
3. Todas as imagens aparecem na pré-visualização (se uma não aparecer, o nome do ficheiro em `capturas/` está diferente).

### 13.14 Entrega

Só depois de todos os ✅ da tabela 13.0:
```bash
git add -A .
git commit -m "Entrega final"
git push
git tag entrega-final
git push origin entrega-final
```
Para confirmar: no GitHub, no repositório, clica em **Tags** (ou em *branches* → *Tags*) e deves ver `entrega-final`. Tem de estar feito **dentro do prazo**.

---

## 14. Cábula para a oral: «Como é que testas isto?»

Cada pergunta tem: **o comando a escrever**, **o que mostrar** e **onde está no código**. Os comandos não dependem uns dos outros, nem do que já está na base de dados.

### 14.0 Antes de começar (fazer sempre)

1. **Terminal 1, servidor:** VS Code → menu *Terminal* → *New Terminal* → seta ao lado do `+` → **Git Bash**. Escreve:
   ```bash
   cd servidor
   node --env-file=.env servidor.js
   ```
   Deixa ficar. Deve dizer `Servidor Reporta disponível em http://localhost:3000`.
2. **Terminal 2, testes:** abre outro terminal **Git Bash** (fica na pasta `E2-04`) e cola isto tudo de uma vez:
   ```bash
   B=http://localhost:3000
   J="Content-Type: application/json"
   ADMIN=$(grep '^ADMIN_TOKEN=' servidor/.env | cut -d= -f2- | tr -d '\r')
   MONGO=$(grep '^MONGODB_URI=' servidor/.env | cut -d= -f2- | tr -d '\r')
   uuid() { printf '%04x%04x-%04x-4%03x-%x%03x-%04x%04x%04x\n' $RANDOM $RANDOM $RANDOM $((RANDOM % 4096)) $((RANDOM % 4 + 8)) $((RANDOM % 4096)) $RANDOM $RANDOM $RANDOM; }
   sitio() { LAT="40.$((RANDOM % 800 + 100))"; LNG="-7.$((RANDOM % 800 + 100))"; echo "sítio novo: $LAT, $LNG"; }
   corpo() { echo "{\"categoria\":\"buraco\",\"descricao\":\"$1\",\"localizacao\":{\"lat\":$LAT,\"lng\":$LNG,\"precisao\":5}}"; }
   echo "pronto"
   ```
   Deve dizer `pronto`. Para confirmar, escreve `uuid`: deve aparecer algo como `3f2a9c1e-4b7d-4e21-9a3c-0d5e6f7a8b9c`. (`uuid` gera um identificador novo, só com o Git Bash; `sitio` escolhe um local novo; `corpo` monta o JSON de uma comunicação nesse local.)

> Se fechares o Terminal 2, cola o bloco do passo 2 outra vez.
>
> **Copia sempre o bloco inteiro de cada pergunta, incluindo a primeira linha `sitio`.** Sem ela, a localização fica vazia, o JSON fica mal formado e o servidor responde `400` «O corpo do pedido não é JSON válido.».

### 14.1 «O servidor está a funcionar?»
```bash
curl -s $B/v1/categorias
```
**Mostrar:** as cinco categorias com os raios. **Código:** `servidor.js`, `CATEGORIAS` e rota `GET /v1/categorias`.

### 14.2 «Como se cria uma ocorrência?»
```bash
sitio
curl -s -i -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $(uuid)" -H "Idempotency-Key: $(uuid)" -d "$(corpo 'Buraco grande na estrada')"
```
**Mostrar:** `201 Created`, cabeçalho `Location`, `"resultado":"criada"`, `"comunicacoes":1`. **Código:** `servidor.js`, rota `POST /v1/ocorrencias` (parte «Sem semelhante: cria uma ocorrência nova»).

### 14.3 «Como provas a idempotência?» (o mesmo pedido duas vezes não cria duas)
```bash
sitio; C=$(uuid); K=$(uuid)
curl -s -i -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $C" -H "Idempotency-Key: $K" -d "$(corpo 'Teste de idempotencia')"
curl -s -i -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $C" -H "Idempotency-Key: $K" -d "$(corpo 'Teste de idempotencia')"
```
**Mostrar:** as duas respostas têm o **mesmo `id`** e `"comunicacoes":1`; a segunda tem `Idempotent-Replayed: true`.
**Dizer:** «A segunda tentativa não volta a executar a operação: o servidor encontra a chave na coleção `ChaveIdempotencia` e devolve a resposta guardada.»
**Código:** `servidor.js`, `executarPOST` (comentário «Tentativa repetida»); no cliente, `bd.js`, `acrescentarPendente` (a chave é gerada uma só vez).

### 14.4 «E se a mesma chave vier com outro corpo?» (fazer logo a seguir a 14.3)
```bash
curl -s -i -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $C" -H "Idempotency-Key: $K" -d "$(corpo 'Corpo diferente agora')" | head -1
```
**Mostrar:** `409 Conflict`. **Código:** `servidor.js`, `hashCorpo` e `executarPOST`.

### 14.5 «E se o servidor reiniciar?» (fazer logo a seguir a 14.3)
1. Terminal 1: **Ctrl+C**, seta **↑**, **Enter** (servidor reiniciado).
2. Terminal 2:
   ```bash
   curl -s -i -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $C" -H "Idempotency-Key: $K" -d "$(corpo 'Teste de idempotencia')" | grep -i "^HTTP\|Replayed"
   ```
**Mostrar:** `201` com `Idempotent-Replayed: true`. **Dizer:** «A chave está no MongoDB, não em memória, por isso sobrevive ao reinício. Expira ao fim de 24 h (índice TTL).»

### 14.6 «Como vês as chaves e o TTL na base de dados?»
```bash
mongosh "$MONGO" --quiet --eval 'printjson(db.chaveidempotencias.getIndexes())'
mongosh "$MONGO" --quiet --eval 'db.chaveidempotencias.find({}, { _id: 0, cidadao: 1, chave: 1, estadoHttp: 1, criadaEm: 1 }).sort({ criadaEm: -1 }).limit(3).forEach(printjson)'
```
**Mostrar:** um índice com `expireAfterSeconds: 86400` (24 h) e outro `unique: true` em `{ cidadao, chave }`; as últimas chaves guardadas. **Código:** `servidor.js`, `chaveIdempotenciaSchema`.

### 14.7 «Como funciona o reforço automático?» (outro cidadão no mesmo sítio)
```bash
sitio
curl -s -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $(uuid)" -H "Idempotency-Key: $(uuid)" -d "$(corpo 'Primeira comunicacao aqui')"; echo
curl -s -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $(uuid)" -H "Idempotency-Key: $(uuid)" -d "$(corpo 'Segunda pessoa no mesmo sitio')"; echo
```
**Mostrar:** a 1.ª é `"criada"`; a 2.ª é `"reforcada"` com `"comunicacoes":2` e o **mesmo `id`**. **Código:** `servidor.js`, `procurarSemelhantes` e rota `POST /v1/ocorrencias` (parte «Há semelhante: reforça-a»).

### 14.8 «Como impedes que a mesma pessoa conte duas vezes?»
```bash
sitio; C=$(uuid)
curl -s -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $C" -H "Idempotency-Key: $(uuid)" -d "$(corpo 'Comunicacao do cidadao')"; echo
curl -s -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $C" -H "Idempotency-Key: $(uuid)" -d "$(corpo 'O mesmo cidadao outra vez')"; echo
```
**Mostrar:** a 2.ª dá `"ja-comunicada"` e `"comunicacoes":1` (chaves diferentes, mesmo cidadão). **Dizer:** «O servidor guarda em `cidadaos` quem já comunicou; a atualização só acontece se o cidadão não estiver lá (`cidadaos: { $ne: cidadao }`).» **Código:** `servidor.js`, rota `POST /v1/ocorrencias`.

### 14.9 «Como o formulário encontra semelhantes?»
```bash
sitio
curl -s -o /dev/null -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $(uuid)" -H "Idempotency-Key: $(uuid)" -d "$(corpo 'Ocorrencia para procurar')"
curl -s "$B/v1/ocorrencias/semelhantes?categoria=buraco&lat=$LAT&lng=$LNG"; echo
```
**Mostrar:** `{"candidatas":[{"ocorrencia":{…},"distancia":0}]}` (no máximo 5, da mais próxima para a mais distante). **Código:** `servidor.js`, rota `GET /v1/ocorrencias/semelhantes`; `formulario.js`, `pedirSemelhantes` (desiste ao fim de 3 s).

### 14.10 «"É esta": como se reforça uma ocorrência escolhida?»
```bash
sitio
ID=$(curl -s -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $(uuid)" -H "Idempotency-Key: $(uuid)" -d "$(corpo 'Ocorrencia a reforcar')" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p'); echo "ID = $ID"
curl -s -i -X POST $B/v1/ocorrencias/$ID/reforcos -H "$J" -H "X-Cidadao: $(uuid)" -H "Idempotency-Key: $(uuid)" -d '{}'
```
**Mostrar:** `201 Created`, `"reforcada"`, `"comunicacoes":2`. **Código:** `servidor.js`, rota `POST /v1/ocorrencias/:id/reforcos`; `formulario.js`, `guardarComunicacao` (tipo `reforco`).

### 14.11 «"É outra": como evitas juntar a uma ocorrência que o cidadão recusou?»
```bash
sitio
ID=$(curl -s -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $(uuid)" -H "Idempotency-Key: $(uuid)" -d "$(corpo 'Ocorrencia que vai ser recusada')" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p'); echo "ID = $ID"
curl -s -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $(uuid)" -H "Idempotency-Key: $(uuid)" \
  -d "{\"categoria\":\"buraco\",\"descricao\":\"Outro problema diferente\",\"localizacao\":{\"lat\":$LAT,\"lng\":$LNG,\"precisao\":5},\"recusadas\":[\"$ID\"]}"; echo
```
**Mostrar:** `"criada"` com um `id` **diferente** do primeiro, apesar de ser no mesmo sítio. **Código:** `servidor.js`, `procurarSemelhantes` (parâmetro `excluir`); `formulario.js`, `aoDecidirCandidata`.

### 14.12 «E se a ocorrência já estiver resolvida?» (410)
```bash
sitio
ID=$(curl -s -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $(uuid)" -H "Idempotency-Key: $(uuid)" -d "$(corpo 'Ocorrencia que vai ser resolvida')" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p'); echo "ID = $ID"
curl -s -X PATCH $B/v1/admin/ocorrencias/$ID -H "$J" -H "X-Admin-Token: $ADMIN" -d '{"estado":"resolvida"}'; echo
curl -s -i -X POST $B/v1/ocorrencias/$ID/reforcos -H "$J" -H "X-Cidadao: $(uuid)" -H "Idempotency-Key: $(uuid)" -d '{}' | head -1
```
**Mostrar:** o `PATCH` devolve `"estado":"resolvida"`; o reforço dá `410 Gone`. No browser, aparece «Erro: …» e o botão **Comunicar como nova** (cenário h). **Código:** `servidor.js`, rota de reforços e rota `PATCH /v1/admin/...`; `sincronizacao.js`, «Erros definitivos»; `app.js`, `podeComunicarComoNova`.

### 14.13 «Como é que o cidadão sabe que o município mudou o estado?» (pull com cursor)
```bash
sitio; C=$(uuid)
ID=$(curl -s -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $C" -H "Idempotency-Key: $(uuid)" -d "$(corpo 'Ocorrencia para o pull')" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
CUR=$(curl -s "$B/v1/ocorrencias/alteracoes?desde=0" -H "X-Cidadao: $C" | sed -n 's/.*"cursor":\([0-9]*\).*/\1/p'); echo "cursor = $CUR"
curl -s -X PATCH $B/v1/admin/ocorrencias/$ID -H "$J" -H "X-Admin-Token: $ADMIN" -d '{"estado":"em-resolucao"}' > /dev/null
curl -s "$B/v1/ocorrencias/alteracoes?desde=$CUR" -H "X-Cidadao: $C"; echo
```
**Mostrar:** a última resposta só traz essa ocorrência, com `"estado":"em-resolucao"`, e um `cursor` maior. **Dizer:** «Cada alteração recebe uma versão maior; o cliente guarda o cursor e só pede o que mudou depois dele.» **Código:** `servidor.js`, `obterProximaVersao` e rota `GET /v1/ocorrencias/alteracoes`; `sincronizacao.js`, `obterAlteracoes`; `bd.js`, `aplicarAlteracoes`.

### 14.14 «Como provas que dois pedidos ao mesmo tempo não criam duas ocorrências?»
```bash
sitio
curl -s -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $(uuid)" -H "Idempotency-Key: $(uuid)" -d "$(corpo 'Pedido simultaneo um')" & \
curl -s -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $(uuid)" -H "Idempotency-Key: $(uuid)" -d "$(corpo 'Pedido simultaneo dois')" & wait; echo
```
**Mostrar:** uma resposta `"criada"` e a outra `"reforcada"` com `"comunicacoes":2` (nunca duas criadas). **Dizer:** «Os pedidos da mesma categoria passam por uma fila de promessas e são tratados um de cada vez: procurar, decidir, escrever.» **Código:** `servidor.js`, `filasPorCategoria` e `serializarPorCategoria`.

### 14.15 «O que acontece com pedidos inválidos?»
```bash
echo "sem identificacao:";   curl -s -i -X POST $B/v1/ocorrencias -H "$J" -d '{}' | head -1
echo "chave invalida:";      curl -s -i -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $(uuid)" -H "Idempotency-Key: abc" -d '{}' | head -1
echo "descricao curta:";     curl -s -i -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $(uuid)" -d '{"categoria":"buraco","descricao":"curta","localizacao":{"lat":40.5,"lng":-7.5,"precisao":5}}' | head -1
echo "categoria invalida:";  curl -s -i -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $(uuid)" -d '{"categoria":"xpto","descricao":"Descricao valida aqui","localizacao":{"lat":40.5,"lng":-7.5,"precisao":5}}' | head -1
echo "fotografia nao JPEG:"; curl -s -i -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $(uuid)" -d '{"categoria":"outro","descricao":"Fotografia invalida","localizacao":{"lat":40.5,"lng":-7.5,"precisao":5},"fotografia":"data:image/png;base64,AAAA"}' | head -1
echo "admin sem token:";     curl -s -i -X PATCH $B/v1/admin/ocorrencias/x -H "$J" -d '{"estado":"resolvida"}' | head -1
echo "pull sem cursor:";     curl -s -i "$B/v1/ocorrencias/alteracoes" -H "X-Cidadao: $(uuid)" | head -1
echo "JSON mal formado:";    curl -s -i -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $(uuid)" -d '{"categoria":"buraco","localizacao":{"lat":,}}' | grep -i "^HTTP\|erro"
```
**Mostrar:** `401`, `400`, `400`, `400`, `400`, `403`, `400` e, no fim, `400` com `{"erro":"O corpo do pedido não é JSON válido."}` (resposta em JSON, sem detalhes internos do servidor). **Código:** `servidor.js`, `obterCidadao`, `uuidValido`, `localizacaoValida`, `decodificarFotografiaJPEG` e o tratamento de erros no fim do ficheiro (JSON mal formado).

### 14.16 «Como simulas o servidor em baixo?» (cenário f, 503)
1. No `.env`, muda para `SIMULAR_503=2` e grava. Reinicia o servidor (Terminal 1: Ctrl+C, ↑, Enter).
2. Terminal 2:
   ```bash
   sitio; K=$(uuid); C=$(uuid)
   for i in 1 2 3; do curl -s -o /dev/null -w "tentativa $i: %{http_code}\n" -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $C" -H "Idempotency-Key: $K" -d "$(corpo 'Teste do erro 503')"; done
   ```
3. **Mostrar:** `503`, `503`, `201`. No browser, a pendente fica «Por enviar (n tentativas)» e a Console mostra «Nova tentativa em … ms» com tempos a crescer (backoff exponencial com jitter).
4. **Repor:** `SIMULAR_503=0` no `.env` e reiniciar.

**Código:** `servidor.js`, `simulacoes503`; `sincronizacao.js`, «Erro temporário»; `app.js`, `tempoDeEspera`.

### 14.17 «Como simulas uma resposta que se perde?» (cenário g)
1. No `.env`, muda para `SIMULAR_PERDA_RESPOSTA=1` (e `SIMULAR_503=0`), grava e reinicia o servidor.
2. Terminal 2:
   ```bash
   sitio; K=$(uuid); C=$(uuid)
   curl -s -i -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $C" -H "Idempotency-Key: $K" -d "$(corpo 'Teste de resposta perdida')"; echo "(1.a tentativa: sem resposta)"
   curl -s -i -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $C" -H "Idempotency-Key: $K" -d "$(corpo 'Teste de resposta perdida')" | grep -i "^HTTP\|Replayed\|resultado"
   mongosh "$MONGO" --quiet --eval "db.ocorrencias.countDocuments({ 'localizacao.lat': $LAT, 'localizacao.lng': $LNG })"
   ```
3. **Mostrar:** a 1.ª não tem resposta (`Empty reply from server`); a 2.ª dá `201` com `Idempotent-Replayed: true`; a contagem no MongoDB é `1` (sem duplicado).
4. **Repor:** `SIMULAR_PERDA_RESPOSTA=0` e reiniciar.

**Código:** `servidor.js`, `chavesComPerdaSimulada` e `executarPOST`.

### 14.18 «Onde se vê que os dados pessoais não saem do servidor?»
```bash
sitio
curl -s -X POST $B/v1/ocorrencias -H "$J" -H "X-Cidadao: $(uuid)" -H "Idempotency-Key: $(uuid)" -d "$(corpo 'Teste de privacidade')"; echo
mongosh "$MONGO" --quiet --eval "db.ocorrencias.find({ 'localizacao.lat': $LAT, 'localizacao.lng': $LNG }, { _id: 0, id: 1, cidadaos: 1 }).forEach(printjson)"
```
**Mostrar:** a resposta da API **não** tem `cidadaos`; no MongoDB, `cidadaos` existe com o UUID. **Código:** `servidor.js`, `dadosPublicos`.

### 14.19 «Como funciona a entrada com o GitHub?» (state e PKCE)
```bash
curl -s -i -c c.txt $B/v1/auth/github/inicio | grep -i "^HTTP\|^Location\|^Set-Cookie" | tr '&' '\n'
```
**Mostrar:** `302 Found`; na `Location`, cada parâmetro numa linha: `response_type=code`, `client_id`, `redirect_uri`, `scope=read%3Auser`, `state`, `code_challenge`, `code_challenge_method=S256`; e o cookie `oauth_tmp` com `HttpOnly; Secure; SameSite=Lax` e `Path=/v1/auth`.

**Provar que `code_challenge = BASE64URL(SHA-256(code_verifier))`** (usa o `c.txt` do comando anterior):
```bash
node -e "const t=require('fs').readFileSync('c.txt','utf8').match(/oauth_tmp\s+(\S+)/)[1]; const d=JSON.parse(Buffer.from(t.split('.')[1],'base64url')); console.log('code_verifier (guardado no servidor):', d.codeVerifier); console.log('SHA-256 em BASE64URL:                ', require('crypto').createHash('sha256').update(d.codeVerifier).digest('base64url'))"
```
**Mostrar:** o valor da 2.ª linha é **igual** ao `code_challenge` da `Location`. **Dizer:** «O fornecedor só recebe o `code_challenge`. Na troca do código, o servidor envia o `code_verifier` e o GitHub confirma que o hash bate. Quem roubar o código não o consegue trocar, porque não tem o `code_verifier`.» **Código:** `auth.js`, rota `/auth/:fornecedor/inicio`.

### 14.20 «E se alguém alterar o `state`?»
```bash
curl -s -i -c c.txt -o /dev/null $B/v1/auth/github/inicio
curl -s -i -b c.txt "$B/v1/auth/github/retorno?code=qualquer&state=ALTERADO" | grep -i "^HTTP\|^Set-Cookie\|erro"
```
**Mostrar:** `400 Bad Request`; só aparece `Set-Cookie: oauth_tmp=;` (o temporário é apagado) e **nenhum** `Set-Cookie: sessao=`. **Dizer:** «O `state` protege contra CSRF: sem ele, um atacante podia fazer a vítima entrar na conta dele.» **Código:** `auth.js`, rota `/auth/:fornecedor/retorno`.

### 14.21 «E se o utilizador recusar no GitHub?»
```bash
curl -s -i -b c.txt "$B/v1/auth/github/retorno?error=access_denied" | grep -i "^HTTP\|^Location"
```
**Mostrar:** `302` para `/?entrada=recusada` (nunca `500`). Na página aparece «A entrada foi cancelada…». **Código:** `auth.js` (`req.query.error`); `app.js`, `tratarRegressoEntrada`.

### 14.22 «Como se vê se há sessão? E como se sai?»
```bash
echo "sem cookie:";       curl -s $B/v1/sessao; echo
echo "cookie invalido:";  curl -s -i -H "Cookie: sessao=invalido" "$B/v1/ocorrencias/alteracoes?desde=0" | head -1
echo "sair:";             curl -s -i -X DELETE $B/v1/sessao | grep -i "^HTTP\|^Set-Cookie"
```
**Mostrar:** `{"autenticado":false}`; `401` (sessão inválida → nova entrada, mesmo com rede); `204` com `Set-Cookie: sessao=; … Expires=Thu, 01 Jan 1970` (apaga o cookie). **Código:** `auth.js`, rotas `/sessao`; `servidor.js`, `obterCidadao` (ordem: sessão → X-Cidadao → 401).

### 14.23 «Como provas que o token do GitHub nunca chega à página?» (no browser, com sessão iniciada)
Abre `http://localhost:3000`, entra com o GitHub, **F12** → **Console**, e cola:
```js
console.log('document.cookie:', document.cookie || '(vazio)');
console.log('sessão:', await (await fetch('/v1/sessao')).json());
const bd = await new Promise((r) => { const p = indexedDB.open('reporta-bd'); p.onsuccess = () => r(p.result); });
for (const n of bd.objectStoreNames) { const t = await new Promise((r) => { const p = bd.transaction(n).objectStore(n).getAll(); p.onsuccess = () => r(p.result); }); console.log('IndexedDB', n, '- token?', /gho_|access_token/.test(JSON.stringify(t))); }
for (const n of await caches.keys()) { const c = await caches.open(n); console.log('Cache', n, (await c.keys()).map((r) => new URL(r.url).pathname).join(' ')); }
console.log('localStorage:', localStorage.length, 'entradas');
```
**Mostrar:** `document.cookie` sem `sessao` (é `HttpOnly`); sessão `{autenticado: true, …}` **sem** token; todas as lojas com `token? false`; cache sem `/v1/`; `localStorage: 0 entradas`. Depois: **Application** → **Cookies** → `sessao` com ✓ HttpOnly, ✓ Secure, SameSite `Lax`. **Código:** `auth.js` (o token só existe dentro do retorno e é descartado); `sw.js` (`/v1/` nunca vai para a cache).

### 14.24 «Como testas sem rede?» (no browser)
1. `http://localhost:3000`, **F12** → **Application** → **Service workers** → marca **Offline**.
2. Comunica uma ocorrência → «Por enviar (0 tentativas)». Mostra em **IndexedDB** → `reporta-bd` → `pendentes` (com `idempotencyKey` e `cidadao`).
3. Desmarca **Offline** → passa a «Criada — n.º …» sem recarregar; `pendentes` fica vazia.

(Se o GPS falhar: F12 → **Ctrl+Shift+P** → `sensors` → *Location* → *Other…* → `40.661` / `-7.912`.) **Código:** `formulario.js`, `guardarComunicacao`; `bd.js`, `acrescentarPendente` e `confirmarPendente`; `sw.js`, evento `sync`; `sincronizacao.js`, `executarSincronizacao`.

### 14.25 «Como provas que a mesma conta só conta uma vez em dois dispositivos?»
Ver 13.7, passo 5 (Chrome e Firefox com a mesma conta, «É esta» nos dois). Confirmação no terminal, com a latitude usada:
```bash
mongosh "$MONGO" --quiet --eval 'db.ocorrencias.find({ cidadaos: /^github:/ }, { _id: 0, id: 1, comunicacoes: 1, cidadaos: 1 }).forEach(printjson)'
```
**Mostrar:** `cidadaos` com **um** `github:<id>` e `comunicacoes: 1`. **Dizer:** «Com sessão, o servidor usa `github:<id>` como cidadão em todos os dispositivos, por isso a segunda vez é `ja-comunicada`.»

### 14.26 «O contrato está certo?» e «O repositório está limpo?»
- Contrato: abre `https://editor.swagger.io` → **File** → **Import file** → `reporta.openapi.yaml` → sem erros, versão `1.0.0`.
- Repositório:
  ```bash
  git ls-files | grep -E "node_modules|(^|/)\.env$" || echo "OK: sem node_modules nem .env no Git"
  grep -A4 '"dependencies"' servidor/package.json
  ```
  **Mostrar:** `OK: …` e só `express`, `jsonwebtoken` e `mongoose`.

---

## 15. Glossário para a oral: códigos HTTP e conceitos

### 15.1 Como se lê um código HTTP

Cada resposta do servidor começa com um número de três algarismos. O **primeiro algarismo** diz logo o tipo de resposta:

| Começa por | Significa | Quem «tem a culpa» |
| :--- | :--- | :--- |
| **2xx** | Correu bem. | Ninguém. |
| **3xx** | «Vai a outro sítio» (redirecionamento). | Ninguém; é normal. |
| **4xx** | O pedido está errado ou não é permitido. **Repetir igual não adianta.** | O cliente (quem fez o pedido). |
| **5xx** | O servidor falhou. **Repetir mais tarde pode resultar.** | O servidor. |

Esta divisão é a base da sincronização: em `sincronizacao.js`, um **4xx** marca a pendente com erro e passa à seguinte (não adianta repetir), e um **5xx** deixa a pendente na fila e tenta outra vez mais tarde.

### 15.2 Os códigos que o Reporta usa

| Código | Nome | O que significa | Quando acontece no Reporta | Para que serve |
| :--- | :--- | :--- | :--- | :--- |
| **200** | OK | Correu bem; não se criou nada novo. | `GET` (categorias, semelhantes, alterações, sessão); comunicação juntada a uma existente (`reforcada`); cidadão que já tinha comunicado (`ja-comunicada`); `PATCH` do município. | Dizer que o pedido foi aceite e devolver os dados. |
| **201** | Created | Correu bem e **foi criado** um recurso novo. | Ocorrência nova (`criada`); reforço registado com «É esta». Vem com o cabeçalho `Location` a apontar para a ocorrência. | Distinguir «criei algo novo» de «só li ou juntei». |
| **204** | No Content | Correu bem, mas não há nada para devolver. | `DELETE /v1/sessao` (sair). | Confirmar uma ação que não precisa de resposta. |
| **302** | Found (redirecionamento) | «Vai para este endereço» (indicado no cabeçalho `Location`). | `/v1/auth/github/inicio` manda o browser para o GitHub; `/retorno` manda de volta para a página (`/?entrada=ok`, `recusada` ou `falhou`). | Fazer o browser saltar entre a aplicação e o GitHub durante a entrada. |
| **400** | Bad Request | O pedido está mal feito. | JSON mal formado; descrição com menos de 10 ou mais de 500 caracteres; categoria que não existe; localização inválida; fotografia que não é JPEG ou passa de 300 KB; `Idempotency-Key` que não é UUID; cursor em falta; `state` errado no retorno do GitHub. | Rejeitar dados inválidos antes de mexer na base de dados. |
| **401** | Unauthorized | **Não sei quem és** (falta identificação ou é inválida). | Sem `X-Cidadao` nem sessão; `X-Cidadao` que não é UUID; cookie de sessão inválido ou expirado. | Obrigar a identificar o cidadão. Com sessão expirada, a página mostra «Entrar de novo». |
| **403** | Forbidden | **Sei quem és, mas não tens permissão.** | `PATCH /v1/admin/...` sem o `X-Admin-Token` certo. | Só o município pode mudar estados. |
| **404** | Not Found | Não existe. | Reforçar ou pedir a fotografia de uma ocorrência que não existe; fornecedor de entrada desconhecido. | Avisar que o recurso pedido não existe. |
| **409** | Conflict | O pedido entra em conflito com o que já existe. | A mesma `Idempotency-Key` usada com um corpo **diferente**. | Impedir que uma chave seja reaproveitada para outro pedido (sinal de erro no cliente). |
| **410** | Gone | Existiu, mas **já não está disponível**, e é definitivo. | Reforçar uma ocorrência já **resolvida** (cenário h). | Dizer ao cidadão que aquela ocorrência acabou; a interface oferece «Comunicar como nova». É diferente do 404: a ocorrência existe, mas fechou. |
| **503** | Service Unavailable | O servidor está **temporariamente** indisponível. Vem com `Retry-After: 2` («tenta daqui a 2 s»). | Só quando se liga a simulação `SIMULAR_503` (cenário f); também em `/v1/auth/...` se o OAuth não estiver configurado. | Testar que a aplicação não perde a comunicação e volta a tentar com backoff. |

**Diferença 401 e 403 (pergunta frequente):** 401 = «identifica-te» (não sei quem és); 403 = «já sei quem és, mas não podes».

**Diferença 404 e 410:** 404 = «isto não existe»; 410 = «isto existiu, mas acabou de vez».

**E o 500 e o 504?** O Reporta não os devolve de propósito:
- **500 Internal Server Error**: erro inesperado (por exemplo, o MongoDB foi abaixo a meio de um pedido). Nesse caso, o tratamento de erros no fim de `servidor.js` responde `500` com `{ "erro": "Erro interno do servidor." }` e escreve os detalhes só no terminal do servidor, nunca na resposta. O enunciado pede que a recusa no GitHub **não** dê 500, e por isso redireciona.
- **502 Bad Gateway / 504 Gateway Timeout**: aparecem quando há um intermediário (*proxy*, por exemplo o Nginx) à frente do servidor; 502 = o servidor respondeu mal ao intermediário; 504 = o servidor demorou demasiado a responder ao intermediário. O Reporta corre sem intermediário, por isso não acontecem. Se acontecessem, eram 5xx: a pendente ficava na fila e tentava-se de novo.
- **Sem resposta nenhuma** (ligação cortada): é o cenário (g). O `curl` mostra `Empty reply from server` e o browser dá um erro de rede. A aplicação trata-o como um 5xx: tenta outra vez, com a mesma `Idempotency-Key`.

### 15.3 Cabeçalhos (as linhas que vêm antes do corpo)

| Cabeçalho | Quem envia | Para que serve |
| :--- | :--- | :--- |
| `Content-Type: application/json` | Cliente | Diz que o corpo do pedido é JSON. |
| `X-Cidadao` | Cliente | Identifica o cidadão **anónimo** (UUID gerado no dispositivo). |
| `Idempotency-Key` | Cliente | Identifica **esta** comunicação. Repete-se em todas as tentativas, para o servidor saber que é a mesma. |
| `X-Admin-Token` | Município | Palavra-passe de administração para o `PATCH`. |
| `Cookie: sessao=…` | Browser (automaticamente) | Leva a sessão do cidadão autenticado. |
| `Location` | Servidor | Onde está a ocorrência (em 200/201) ou para onde ir (em 302). |
| `Idempotent-Replayed: true` | Servidor | «Esta resposta é repetida; não executei nada de novo.» |
| `Retry-After: 2` | Servidor | Com 503: «tenta daqui a 2 segundos». |
| `Cache-Control: no-store` | Servidor | «Não guardes esta resposta em cache»: os dados da API têm de vir sempre frescos. |
| `Set-Cookie` | Servidor | Cria ou apaga um cookie (`oauth_tmp` durante a entrada, `sessao` depois). |

### 15.4 Conceitos do servidor

- **API REST / rota `/v1`:** o conjunto de endereços a que a aplicação faz pedidos. O `v1` é a versão, para se poder mudar a API no futuro sem estragar os clientes antigos.
- **UUID:** identificador aleatório de 36 caracteres (por exemplo, `3f2a9c1e-…`), praticamente impossível de repetir. Usado no `id` das ocorrências, no `X-Cidadao` e na `Idempotency-Key`.
- **Idempotência:** fazer o mesmo pedido uma ou várias vezes tem o mesmo efeito. Serve para quando a resposta se perde: o cliente repete sem medo de criar duplicados. O servidor guarda cada chave na coleção `ChaveIdempotencia`.
- **Índice TTL (*time to live*):** o MongoDB apaga sozinho as chaves de idempotência 24 horas depois de criadas, para a coleção não crescer para sempre.
- **Índice único:** o MongoDB recusa dois documentos com o mesmo `{ cidadao, chave }`. Se dois pedidos iguais chegarem ao mesmo tempo, o segundo falha com o **erro 11000** (chave duplicada) e o servidor devolve a resposta do primeiro.
- **Hash (SHA-256):** «impressão digital» do corpo do pedido. Corpos iguais dão o mesmo hash; é assim que se deteta a mesma chave com corpo diferente (409).
- **Serialização por categoria:** os pedidos da mesma categoria são tratados um de cada vez (procurar → decidir → escrever), para dois pedidos simultâneos não criarem duas ocorrências para o mesmo problema.
- **Operação atómica (`$inc`, `$addToSet`):** o MongoDB faz a alteração inteira de uma só vez; ninguém vê o contador a meio. Junto com `cidadaos: { $ne: cidadao }`, garante que o mesmo cidadão não conta duas vezes.
- **Raio da categoria e Haversine:** duas comunicações da mesma categoria a menos de X metros são o mesmo problema; a fórmula de Haversine calcula a distância em metros entre duas coordenadas GPS.
- **Versão e cursor (pull):** cada alteração de uma ocorrência recebe um número maior do que todas as anteriores (`versao`). O cliente guarda o último número que viu (o **cursor**) e pergunta «o que mudou desde o cursor?» (`/alteracoes?desde=N`). Assim só recebe o que mudou.
- **Push e pull:** *push* = o cliente envia as pendentes; *pull* = o cliente pede as alterações.
- **Variáveis de ambiente (`.env`):** configurações e segredos fora do código (endereço do MongoDB, tokens). O `.env` não vai para o Git; vai o `.env.exemplo`, sem valores reais.

### 15.5 Conceitos do cliente (PWA)

- **PWA:** aplicação web que se instala como uma aplicação e funciona sem rede.
- **Offline-first:** a comunicação é **sempre** guardada primeiro no dispositivo e só depois enviada. Com ou sem rede, nunca se perde.
- **Service worker (`sw.js`):** um script que o browser corre em segundo plano, mesmo com a página fechada. No Reporta: guarda a interface em cache e faz a sincronização.
- **Cache API / cache-first:** os ficheiros da interface (HTML, CSS, JS) ficam guardados e são servidos daí, mesmo sem rede. As respostas `/v1` **nunca** vão para a cache.
- **IndexedDB:** base de dados dentro do browser. Lojas do Reporta: `pendentes` (por enviar), `minhas` (enviadas), `ocorrencias` (cópia local) e `meta` (UUID, sessão, cursores).
- **Pendente:** comunicação guardada no dispositivo e ainda não confirmada pelo servidor.
- **Transação:** várias escritas na IndexedDB que acontecem todas ou nenhuma (por exemplo, apagar a pendente e gravar em `minhas`).
- **Background Sync:** o browser (Chrome/Edge) avisa o service worker quando volta a haver rede, mesmo que a página esteja fechada. O Firefox não tem, por isso usa-se o **plano B**: a página pede a sincronização quando deteta rede (`online`, foco, visibilidade).
- **Backoff exponencial com jitter:** depois de uma falha, espera-se 1 s, 2 s, 4 s, 8 s… (cada vez o dobro, até um máximo), com um pouco de aleatoriedade (*jitter*), para não estarem todos os telemóveis a repetir ao mesmo tempo e a sobrecarregar o servidor.
- **Blob:** ficheiro binário guardado na IndexedDB (a fotografia). Só ao enviar é convertido para **data URL** (texto base64), que é o formato que o servidor recebe.
- **`navigator.storage.persist()`:** pede ao browser para não apagar a IndexedDB quando falta espaço no disco (senão podiam perder-se pendentes).

### 15.6 Conceitos da autenticação (etapa 4.6)

- **OAuth 2.0:** forma de entrar com uma conta de outro serviço (o GitHub) sem a aplicação ver a palavra-passe.
- **Authorization Code:** o GitHub devolve um **código** temporário; o servidor troca-o por um **token**. O token nunca passa pelo browser.
- **Backend for frontend (BFF):** o servidor do Reporta faz de intermediário: fala com o GitHub, fica com o token só o tempo necessário e entrega à página apenas um cookie de sessão próprio.
- **Token do fornecedor (`access_token`):** a «chave» que permite ler os dados da conta no GitHub. O Reporta usa-o uma vez para saber o id e o nome, e descarta-o.
- **`state`:** valor aleatório enviado ao GitHub e guardado num cookie; quando o GitHub devolve, tem de ser igual. Protege contra **CSRF** (um atacante fazer a vítima concluir uma entrada iniciada por ele).
- **PKCE (`code_verifier` e `code_challenge`):** o servidor inventa um segredo (`code_verifier`) e envia ao GitHub só o seu hash (`code_challenge`, com o método `S256` = SHA-256). Na troca do código, envia o segredo. Quem roubar o código não o consegue trocar, porque não tem o segredo.
- **Âmbito (`scope=read:user`):** o mínimo de permissões pedidas ao GitHub: só ler o id e o nome públicos.
- **JWT (JSON Web Token):** texto assinado com `SESSAO_SEGREDO` que contém a identidade `github:<id>`, o nome e a data de expiração. Se alguém o alterar, a assinatura deixa de bater e o servidor responde 401.
- **Atributos do cookie:**
  - **HttpOnly:** o JavaScript da página **não** o consegue ler (`document.cookie` não o mostra). Protege contra roubo por scripts maliciosos (XSS).
  - **Secure:** só é enviado em HTTPS (ou em `localhost`). Impede que viaje sem cifra.
  - **SameSite=Lax:** não é enviado em pedidos feitos por outros sites (só em navegação normal), o que protege contra CSRF.
- **Sessão expirada:** o JWT tem validade (8 h, ou 60 s no ensaio). Expirado → 401 → o service worker pára sem apagar nada e a página mostra «Entrar de novo».
- **Identidade anónima e identidade da conta:** sem sessão, o cidadão é o UUID do dispositivo; com sessão, é `github:<id>` em todos os dispositivos. Cada pendente é enviada com a identidade com que foi criada (justificação na secção 6.3).
