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


   ## Critérios de aceitação
- [ ] O servidor arranca com `npm install` e `node --env-file=.env servidor.js` ligado ao MongoDB indicado em `MONGODB_URI`; `express` e `mongoose` são as únicas dependências e já não há ficheiro JSON de dados
1 Arranque com npm install e node --env-file=.env servidor.js ligado ao MongoDB; apenas express e mongoose como dependências e sem ficheiro JSON de dados
Como mostrar: Abre o package.json do servidor (mostrando só "express" e "mongoose" em "dependencies"), abre a pasta servidor/ para confirmar que não existe nenhum ficheiro .json de persistência, mostra o .env / .env.exemplo com MONGODB_URI e aponta para o terminal onde correu npm start (node --env-file=.env servidor.js) sem erros de ligação.

- [ ] Os testes T1 a T7 da 4.7 dão os mesmos resultados que no sprint anterior, e os dados sobrevivem a um reinício do servidor
2 Testes T1 a T7 dão os mesmos resultados que no sprint anterior e os dados sobrevivem a um reinício
•
Como mostrar: Corre a suite de testes do servidor (ou um GET http://localhost:3000/v1/ocorrencias), reinicia o servidor com Ctrl + C e npm start, e volta a fazer GET http://localhost:3000/v1/ocorrencias (ou mostra os documentos na coleção ocorrencias no MongoDB Compass) provando que os dados continuam lá.

- [ ] Dois `POST /v1/ocorrencias` simultâneos do mesmo buraco por cidadãos diferentes (por exemplo, dois `curl` em paralelo) dão uma só ocorrência com `comunicacoes = 2`
3 Dois POST /v1/ocorrencias simultâneos do mesmo buraco por cidadãos diferentes dão uma só ocorrência com comunicacoes = 2
•
Como mostrar: Mostra a Secção 5 (ponto 1) do teu registo.md — onde o primeiro POST devolveu "resultado":"criada" (comunicacoes: 1) e o segundo POST paralelo devolveu "resultado":"reforcada" no mesmo id com "comunicacoes": 2 — e aponta no servidor.js para a fila de serialização por categoria (serializarPorCategoria).

- [ ] Dois reforços simultâneos do mesmo cidadão fazem subir o contador uma só vez, e duas alterações nunca recebem a mesma `versao`
4 Dois reforços simultâneos do mesmo cidadão sobem o contador uma só vez e duas alterações nunca recebem a mesma versao
•
Como mostrar: Abre o servidor.js e aponta para duas linhas específicas:
1.
A rota de reforço com Ocorrencia.updateOne usando { id, estado: { $ne: 'resolvida' }, cidadaos: { $ne: cidadao } } + $inc: { comunicacoes: 1 } + $addToSet: { cidadaos: cidadao } (que devolve ja-comunicada se o cidadão já constar).
2.
A função de incremento de versão usando Contador.findOneAndUpdate({ _id: 'versao' }, { $inc: { valor: 1 } }, { upsert: true, new: true }).
- [ ] As chaves de idempotência ficam na coleção própria, com índice TTL de 24 h, e uma repetição depois de reiniciar o servidor continua a devolver `Idempotent-Replayed: true`
5 Chaves de idempotência em coleção própria com índice TTL de 24 h e repetição após reinício devolve Idempotent-Replayed: true
•
Como mostrar: Abre o schema ChaveIdempotencia no servidor.js (ou o separador Indexes da coleção chaveidempotencias no MongoDB Compass) mostrando o índice TTL (expireAfterSeconds: 86400), e exibe a Secção 5 (ponto 2) do registo.md onde a repetição após reinício devolveu HTTP/1.1 201 Created com Idempotent-Replayed: true.
- [ ] A aplicação instala-se no Chrome, abre em modo avião e permite comunicar uma ocorrência com fotografia e localização, que aparece de imediato como «Por enviar»
6 Aplicação instala-se no Chrome, abre em modo avião e permite comunicar ocorrência com foto e localização como «Por enviar»
•
Como mostrar: No Chrome, aponta para o ícone de instalação na barra de endereço (ou DevTools → Application → Manifest), muda para Offline (DevTools → Network → Offline), recarrega a página (abre sem rede), submete uma ocorrência com foto e localização e mostra-a imediatamente na lista como Por enviar (0 tentativas) (e em IndexedDB → reporta-bd → pendentes com fotografia: Blob).
- [ ] Nenhuma resposta de `/v1/` está guardada na Cache API (DevTools → Application → Cache Storage)
7 Nenhuma resposta de /v1/ está guardada na Cache API
•
Como mostrar: Abre DevTools → Application → Cache Storage → interface-v1 (ou mostra a captura capturas/cache-estatica.png no registo.md), exibindo a lista de entradas em cache onde apenas constam os ficheiros estáticos da interface (index.html, .js, .css, manifesto, ícones) e zero URLs /v1/.
- [ ] Com a aplicação fechada, ao ligar a rede, a ocorrência criada sem ligação chega ao servidor (Chrome, evento `sync`)
8 Com a aplicação fechada, ao ligar a rede, a ocorrência criada sem ligação chega ao servidor (Chrome, evento sync)
•
Como mostrar: Cria uma ocorrência em modo Offline no Chrome, fecha o separador da aplicação, volta a colocar a rede Online no sistema/DevTools e confirma no MongoDB Compass (ou GET /v1/ocorrencias) que a ocorrência chegou ao servidor em segundo plano pelo evento sync do Service Worker.
- [ ] No Firefox, a sincronização acontece pelo plano B; com `SIMULAR_503=3`, os instantes das tentativas seguem aproximadamente 1 s, 2 s, 4 s… com variação
9 No Firefox, a sincronização acontece pelo plano B; com SIMULAR_503=3, as tentativas seguem ~1 s, 2 s, 4 s… com variação
•
Como mostrar: Mostra a Tabela de Gatilhos no registo.md (linha do Firefox → Plano B via postMessage / executarSincronizacao) e as capturas da alínea (f) (capturas/captura-erro.png e capturas/captura-tentativas.png), onde a consola regista os erros HTTP 503 e os agendamentos crescentes com jitter (2548 ms, 3623 ms, etc.) até concluir à 4.ª tentativa.
- [ ] Com rede, comunicar o mesmo problema como outro cidadão mostra a candidata; «É esta» faz subir `comunicacoes` e «É outra» cria uma ocorrência nova
10 Com rede, comunicar o mesmo problema como outro cidadão mostra a candidata; «É esta» sobe comunicacoes e «É outra» cria nova
•
Como mostrar: Abre a app num segundo perfil/janela anónima (UUID de cidadão diferente) com rede ativa, preenche uma ocorrência na mesma categoria e zona da existente para surgir o painel de candidatas (GET /v1/ocorrencias/semelhantes): clica em «É esta» num teste para mostrar comunicacoes a subir, e num segundo teste clica em «É outra» (enviando o ID em recusadas) para mostrar a criação de uma ocorrência independente.
- [ ] Sem rede, comunicar um problema que já existe no servidor termina em «Juntada à n.º …»; em IndexedDB, a pendente desaparece, `minhas` aponta para a ocorrência existente e `ocorrencias` tem o contador atualizado
11 Sem rede, comunicar um problema que já existe no servidor termina em «Juntada à n.º …»; em IndexedDB, pendentes desaparece, minhas aponta para a ocorrência e ocorrencias atualiza o contador
•
Como mostrar: Cria uma ocorrência igual à existente em modo Offline (como não há rede, grava diretamente como pendente de ocorrencia), volta a ligar a rede e abre DevTools → Application → IndexedDB → reporta-bd: mostra a vista com Juntada à n.º …, a store pendentes vazia, minhas com ocorrenciaId a apontar para a ocorrência existente e ocorrencias com comunicacoes atualizado.
- [ ] Com `SIMULAR_PERDA_RESPOSTA=1`, um reforço é tentado duas vezes, a segunda resposta traz `Idempotent-Replayed: true` e o contador sobe uma única vez
12 Com SIMULAR_PERDA_RESPOSTA=1, um reforço é tentado duas vezes, a segunda resposta traz Idempotent-Replayed: true e o contador sobe uma única vez
•
Como mostrar: Mostra a alínea (g) do registo.md (capturas/simular-perda-resposta-criada.png), ou arranca temporariamente o servidor com SIMULAR_PERDA_RESPOSTA=1, envia um reforço e mostra no separador Network / consola do servidor que a 2.ª tentativa devolveu Idempotent-Replayed: true sem duplicar o incremento.
- [ ] Uma falha de rede ou um `5xx` nunca apaga uma pendente; um `400`/`409`/`410` marca-a com erro e a sincronização continua para a seguinte
13 Uma falha de rede ou 5xx nunca apaga uma pendente; um 400/409/410 marca-a com erro e continua para a seguinte
•
Como mostrar: Abre sincronizacao.js e aponta para o tratamento de status HTTP no ciclo da fila:
o
5xx ou exceção de rede → lança erro / interrompe o ciclo mantendo o item em pendentes;
o
400, 404, 409, 410 → chama marcarErro(idLocal, mensagem) e faz continue para processar a pendente seguinte da fila.
- [ ] Um reforço sem rede de uma ocorrência entretanto resolvida termina com `410`, mostrado ao cidadão com uma ação possível (por exemplo, comunicar como nova)
14 Um reforço sem rede de uma ocorrência entretanto resolvida termina com 410, mostrado ao cidadão com ação possível
•
Como mostrar: Reforça uma ocorrência em modo Offline (ou aponta para a alínea (h) do registo.md), marca essa ocorrência como resolvida no servidor via PATCH /v1/admin/ocorrencias/:id, repõe a rede e mostra na vista As minhas comunicações o estado de erro 410 acompanhado do botão «Comunicar como nova».
- [ ] Um `PATCH` de administração para `resolvida` aparece na vista do cidadão sem recarregar a página
15 Um PATCH de administração para resolvida aparece na vista do cidadão sem recarregar a página
•
Como mostrar: Com a vista As minhas comunicações aberta no browser, executa PATCH /v1/admin/ocorrencias/:id com {"estado":"resolvida"} no terminal, dispara a sincronização/mudança de separador (visibilitychange / pull GET /v1/ocorrencias/alteracoes?desde=<cursor>) e mostra o estado mudar para resolvida sem fazer F5.
- [ ] `bd.js` é importado pela página e pelo service worker sem erros, e o cliente não usa bibliotecas (exceto Leaflet): nada de Workbox, idb, Dexie ou localForage
16 bd.js é importado pela página e pelo service worker sem erros, e o cliente não usa bibliotecas além de Leaflet
•
Como mostrar: Mostra o topo de bd.js (sem window, document ou localStorage), o importScripts('bd.js') (ou import) no Service Worker e na página sem erros na consola, e a pasta do cliente/index.html provando que apenas Leaflet é carregado (zero Workbox, idb, Dexie ou localForage).


- [ ] `registo.md` tem os cenários (a) a (i) com as capturas e a tabela de gatilhos preenchida
17 registo.md tem os cenários (a) a (i) com as capturas e a tabela de gatilhos preenchida
•
Como mostrar: Abre o registo.md no VS Code (em pré-visualização Markdown Ctrl + Shift + V) e percorre a Secção 1 (serialização), Secção 2 (cenários (a) a (i) com as capturas renderizadas), Secção 3 (tabela de gatilhos Chrome/Firefox), Secção 4 (transação única IndexedDB) e Secção 5 (concorrência e idempotência).