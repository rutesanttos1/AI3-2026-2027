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