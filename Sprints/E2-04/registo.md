# Registo — Sprint 03: Reporta (Offline-first e Sincronização)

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

## 7. Instruções de Arranque

1. Instalar o Node.js (versão 20.6 ou superior, para `--env-file`).
2. Obter uma base MongoDB:
   - **local:** instalar o MongoDB Community Server e usar `MONGODB_URI=mongodb://127.0.0.1:27017/reporta`;
   - **alojada:** criar um cluster gratuito no MongoDB Atlas, criar um utilizador da base de dados, autorizar o endereço IP e copiar a *connection string* para `MONGODB_URI`.
3. Na pasta `servidor`, criar o `.env` a partir de `.env.exemplo` e preencher as variáveis (ver secção 6.1 para as de OAuth).
4. Executar `npm install` e depois `node --env-file=.env servidor.js` (ou `npm start`).
5. Abrir `http://localhost:3000` no browser.
