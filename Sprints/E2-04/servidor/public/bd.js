/*
 * Reporta — base de dados local (IndexedDB 'reporta-bd')
 * Carregado pela página (<script>) e pelo service worker (importScripts), por isso
 * as funções ficam globais e também em globalThis.ReportaBD.
 *
 * Lojas (object stores):
 *   ocorrencias .. cópia local das ocorrências do cidadão (respostas e pull)
 *   pendentes .... fila de saída: comunicações e reforços ainda por enviar
 *                  (índice porCidadao: separa a fila anónima da fila da conta)
 *   minhas ....... comprovativo de cada comunicação já aceite pelo servidor
 *   meta ......... valores soltos: 'cidadao' (UUID), 'sessao' (última sessão
 *                  conhecida), 'categorias' e 'cursor:<identidade>' (pull)
 */
'use strict';

const NOME_BD = 'reporta-bd';
const VERSAO_BD = 1;

let promessaBd = null;

// ======================================================
// 1. ABRIR OU CRIAR A BASE DE DADOS
// ======================================================

// Abre a base de dados uma só vez e reutiliza a mesma promessa.
function abrirBd() {
  if (promessaBd) return promessaBd;

  promessaBd = new Promise((resolve, reject) => {
    const pedido = indexedDB.open(NOME_BD, VERSAO_BD);

    // Corre na primeira abertura (ou ao subir VERSAO_BD): cria as lojas.
    pedido.onupgradeneeded = (evento) => {
      const bd = evento.target.result;

      if (!bd.objectStoreNames.contains('ocorrencias')) {
        const store = bd.createObjectStore('ocorrencias', {
          keyPath: 'id'
        });
        store.createIndex('porEstado', 'estado', {
          unique: false
        });
      }

      if (!bd.objectStoreNames.contains('pendentes')) {
        const store = bd.createObjectStore('pendentes', {
          keyPath: 'idLocal',
          autoIncrement: true
        });
        store.createIndex('porCidadao', 'cidadao', {
          unique: false
        });
      }

      if (!bd.objectStoreNames.contains('minhas')) {
        const store = bd.createObjectStore('minhas', {
          keyPath: 'idLocal'
        });
        store.createIndex('porOcorrencia', 'ocorrenciaId', {
          unique: false
        });
      }

      if (!bd.objectStoreNames.contains('meta')) {
        bd.createObjectStore('meta', {
          keyPath: 'chave'
        });
      }
    };

    pedido.onsuccess = () => {
      const bd = pedido.result;

      // Se outra aba abrir uma versão mais recente, fecha esta ligação.
      bd.onversionchange = () => {
        bd.close();
        promessaBd = null;
      };

      resolve(bd);
    };

    pedido.onerror = () => {
      promessaBd = null;
      reject(pedido.error);
    };
  });

  return promessaBd;
}

// ======================================================
// 2. FUNÇÕES AUXILIARES DA STORE META
// ======================================================

// Lê um valor da loja meta (null se não existir).
async function lerMeta(chave) {
  const bd = await abrirBd();

  return new Promise((resolve, reject) => {
    const transacao = bd.transaction('meta', 'readonly');
    const pedido = transacao.objectStore('meta').get(chave);

    pedido.onsuccess = () => {
      resolve(pedido.result ? pedido.result.valor : null);
    };

    pedido.onerror = () => reject(pedido.error);
    transacao.onabort = () => reject(transacao.error);
  });
}

// Grava um valor na loja meta; resolve só quando a transação termina.
async function guardarMeta(chave, valor) {
  const bd = await abrirBd();

  return new Promise((resolve, reject) => {
    const transacao = bd.transaction('meta', 'readwrite');
    transacao.objectStore('meta').put({ chave, valor });

    transacao.oncomplete = () => resolve();
    transacao.onerror = () => reject(transacao.error);
    transacao.onabort = () => reject(transacao.error);
  });
}

// UUID v4: identificador anónimo do dispositivo e Idempotency-Key das pendentes.
function gerarChave() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

// UUID anónimo do dispositivo (X-Cidadao): criado uma vez e guardado em meta.
async function obterOuCriarCidadao() {
  const existente = await lerMeta('cidadao');
  if (existente) return existente;

  const novoId = gerarChave();
  await guardarMeta('cidadao', novoId);
  return novoId;
}

// ======================================================
// 2.1 IDENTIDADE: ANÓNIMA (UUID) OU CONTA (ETAPA 4.6)
// ======================================================
//
// Cada pendente guarda em `cidadao` a identidade com que foi criada:
//   - anónima: o UUID do dispositivo (enviado em X-Cidadao, sem cookies);
//   - conta:   'conta:<fornecedor>:<nome>' (enviada com o cookie de sessão).
// GET /v1/sessao não devolve o identificador da conta, por isso a chave local
// usa o fornecedor e o nome; serve só para separar filas e cursores no dispositivo.
// O identificador real da conta é sempre decidido pelo servidor a partir do cookie.

const PREFIXO_CONTA = 'conta:';

// Chave local de uma conta, por exemplo 'conta:github:Rute'.
function chaveConta(sessao) {
  return `${PREFIXO_CONTA}${sessao.fornecedor}:${sessao.nome}`;
}

// true se a identidade é de uma conta; false se é o UUID anónimo.
function eIdentidadeConta(identidade) {
  return typeof identidade === 'string' && identidade.startsWith(PREFIXO_CONTA);
}

// Última sessão conhecida (funciona sem rede).
async function lerSessaoGuardada() {
  const sessao = await lerMeta('sessao');
  return sessao && sessao.autenticado ? sessao : { autenticado: false };
}

// Guarda o resultado de GET /v1/sessao em meta (só autenticado, fornecedor e nome).
async function guardarSessao(sessao) {
  const valor = sessao && sessao.autenticado
    ? { autenticado: true, fornecedor: sessao.fornecedor, nome: sessao.nome }
    : { autenticado: false };
  await guardarMeta('sessao', valor);
  return valor;
}

// Identidade com que se criam novas pendentes: a da última sessão conhecida,
// mesmo sem rede; sem sessão, o UUID anónimo do dispositivo.
async function obterIdentidadeAtual() {
  const sessao = await lerSessaoGuardada();
  if (sessao.autenticado) {
    return chaveConta(sessao);
  }
  return obterOuCriarCidadao();
}

// Lista as identidades (UUID e/ou contas) que têm pendentes na fila.
async function lerIdentidadesComPendentes() {
  const bd = await abrirBd();

  return new Promise((resolve, reject) => {
    const transacao = bd.transaction('pendentes', 'readonly');
    const valores = transacao.objectStore('pendentes').getAll();

    valores.onsuccess = () => {
      const identidades = new Set((valores.result || []).map((p) => p.cidadao).filter(Boolean));
      resolve([...identidades]);
    };

    valores.onerror = () => reject(valores.error);
    transacao.onabort = () => reject(transacao.error);
  });
}

// Categorias guardadas para o formulário funcionar sem rede.
async function guardarCategorias(categorias) {
  await guardarMeta('categorias', Array.isArray(categorias) ? categorias : []);
}

async function lerCategorias() {
  return (await lerMeta('categorias')) || [];
}

// Cursor do pull de uma identidade (0 se ainda não houve pull).
async function lerCursor(cidadao) {
  const valor = await lerMeta(`cursor:${cidadao}`);
  const numero = Number(valor);
  return Number.isFinite(numero) && numero >= 0 ? numero : 0;
}

// A fotografia guarda-se sempre como Blob (nunca base64 nem localStorage).
function normalizarFotografiaBlob(foto) {
  if (!foto) return null;
  if (foto instanceof Blob) return foto;

  if (typeof foto === 'string') {
    const match = foto.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (match) {
      const mime = match[1];
      const bin = atob(match[2]);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      return new Blob([bytes], { type: mime });
    }
  }

  return null;
}

// ======================================================
// 3. FILA DE PENDENTES
// ======================================================

// Acrescenta uma comunicação ou reforço à fila de pendentes.
// 'cidadao' é a identidade com que a pendente foi criada e com que será enviada.
async function acrescentarPendente(dados, cidadao) {
  const bd = await abrirBd();

  const fotoBruta =
    dados.fotografia ||
    dados.foto ||
    dados.dados?.fotografia ||
    dados.dados?.foto ||
    null;

  const fotografia = normalizarFotografiaBlob(fotoBruta);

  const corpo = { ...(dados.dados || dados) };
  delete corpo.tipo;
  delete corpo.chave;
  delete corpo.idempotencyKey;
  delete corpo.fotografia;
  delete corpo.foto;
  delete corpo.idLocal;

  // A Idempotency-Key é gerada aqui, uma única vez, e repete-se em todas as
  // tentativas de envio desta pendente: o servidor reconhece as repetições.
  const idempotencyKey = dados.idempotencyKey || dados.chave || gerarChave();

  const registo = {
    tipo: dados.tipo || 'ocorrencia',
    dados: corpo,
    fotografia,
    ocorrenciaId: dados.ocorrenciaId || null,
    idempotencyKey,
    chave: idempotencyKey,
    cidadao,
    createdAt: new Date().toISOString(),
    attempts: 0,
    lastAttempt: null,
    error: null
  };

  return new Promise((resolve, reject) => {
    const transacao = bd.transaction('pendentes', 'readwrite');
    const pedido = transacao.objectStore('pendentes').add(registo);

    pedido.onsuccess = () => {
      registo.idLocal = pedido.result;
    };

    transacao.oncomplete = () => resolve(registo);
    transacao.onerror = () => reject(transacao.error);
    transacao.onabort = () => reject(transacao.error);
  });
}

// Pendentes de uma identidade, pela ordem de criação (idLocal).
async function lerPendentesDe(cidadao) {
  const bd = await abrirBd();

  return new Promise((resolve, reject) => {
    const transacao = bd.transaction('pendentes', 'readonly');
    const indice = transacao.objectStore('pendentes').index('porCidadao');
    const pedido = indice.getAll(IDBKeyRange.only(cidadao));

    pedido.onsuccess = () => {
      const resultados = pedido.result || [];
      resultados.sort((a, b) => a.idLocal - b.idLocal);
      resolve(resultados);
    };

    pedido.onerror = () => reject(pedido.error);
    transacao.onabort = () => reject(transacao.error);
  });
}

// Soma uma tentativa e regista a hora (mostrado em 'Por enviar (n tentativas)').
async function registarTentativa(idLocal) {
  const bd = await abrirBd();

  return new Promise((resolve, reject) => {
    const transacao = bd.transaction('pendentes', 'readwrite');
    const store = transacao.objectStore('pendentes');
    const pedido = store.get(idLocal);

    pedido.onsuccess = () => {
      if (!pedido.result) return;
      const registo = pedido.result;
      registo.attempts = (registo.attempts || 0) + 1;
      registo.lastAttempt = new Date().toISOString();
      store.put(registo);
    };

    transacao.oncomplete = () => resolve();
    transacao.onerror = () => reject(transacao.error);
    transacao.onabort = () => reject(transacao.error);
  });
}

// Erro definitivo (400, 404, 409, 410): a pendente fica com a mensagem de erro.
async function marcarErro(idLocal, mensagem) {
  const bd = await abrirBd();

  return new Promise((resolve, reject) => {
    const transacao = bd.transaction('pendentes', 'readwrite');
    const store = transacao.objectStore('pendentes');
    const pedido = store.get(idLocal);

    pedido.onsuccess = () => {
      if (!pedido.result) return;
      const registo = pedido.result;
      registo.error = mensagem;
      store.put(registo);
    };

    transacao.oncomplete = () => resolve();
    transacao.onerror = () => reject(transacao.error);
    transacao.onabort = () => reject(transacao.error);
  });
}

// Pendente aceite pelo servidor: numa só transação apaga-a de 'pendentes', grava o
// comprovativo em 'minhas' e atualiza 'ocorrencias'. Ou as três escritas acontecem,
// ou nenhuma (secção 4 do registo.md).
async function confirmarPendente(idLocal, resultado, ocorrencia) {
  const bd = await abrirBd();

  return new Promise((resolve, reject) => {
    const transacao = bd.transaction(
      ['pendentes', 'minhas', 'ocorrencias'],
      'readwrite'
    );

    const pendentes = transacao.objectStore('pendentes');
    const minhas = transacao.objectStore('minhas');
    const ocorrencias = transacao.objectStore('ocorrencias');

    pendentes.delete(idLocal);

    const registoLocal = {
      idLocal,
      ocorrenciaId:
        ocorrencia?.id ||
        resultado?.ocorrencia?.id ||
        resultado?.ocorrenciaId ||
        null,
      resultado: resultado?.resultado || 'sincronizado',
      sentAt: new Date().toISOString(),
      resposta: resultado
    };

    minhas.put(registoLocal);

    if (ocorrencia?.id) {
      ocorrencias.put(ocorrencia);
    }

    transacao.oncomplete = () => resolve();
    transacao.onerror = () => reject(transacao.error);
    transacao.onabort = () => reject(transacao.error);
  });
}

// ======================================================
// 4. ALTERAÇÕES E LEITURA LOCAL
// ======================================================

// Resultado do pull: grava as ocorrências alteradas e o novo cursor na mesma
// transação, para o cursor nunca avançar sem as ocorrências gravadas.
async function aplicarAlteracoes(cidadao, alteracoes, cursor) {
  const bd = await abrirBd();

  return new Promise((resolve, reject) => {
    const transacao = bd.transaction(
      ['ocorrencias', 'meta'],
      'readwrite'
    );

    const ocorrencias = transacao.objectStore('ocorrencias');
    const meta = transacao.objectStore('meta');

    for (const alteracao of alteracoes || []) {
      const ocorrencia = alteracao.ocorrencia || alteracao;
      if (ocorrencia?.id) {
        ocorrencias.put(ocorrencia);
      }
    }

    meta.put({
      chave: `cursor:${cidadao}`,
      valor: cursor
    });

    transacao.oncomplete = () => resolve();
    transacao.onerror = () => reject(transacao.error);
    transacao.onabort = () => reject(transacao.error);
  });
}

// Todas as ocorrências guardadas no dispositivo.
async function lerTodasOcorrencias() {
  const bd = await abrirBd();

  return new Promise((resolve, reject) => {
    const transacao = bd.transaction('ocorrencias', 'readonly');
    const pedido = transacao.objectStore('ocorrencias').getAll();

    pedido.onsuccess = () => resolve(pedido.result || []);
    pedido.onerror = () => reject(pedido.error);
    transacao.onabort = () => reject(transacao.error);
  });
}

// Todos os comprovativos da loja 'minhas'.
async function lerMinhasComunicações() {
  const bd = await abrirBd();

  return new Promise((resolve, reject) => {
    const transacao = bd.transaction('minhas', 'readonly');
    const pedido = transacao.objectStore('minhas').getAll();

    pedido.onsuccess = () => resolve(pedido.result || []);
    pedido.onerror = () => reject(pedido.error);
    transacao.onabort = () => reject(transacao.error);
  });
}

// Agrupa as funções num objeto, acessível em globalThis.ReportaBD.
const ReportaBD = {
  abrirBd,
  lerMeta,
  guardarMeta,
  gerarChave,
  obterOuCriarCidadao,
  chaveConta,
  eIdentidadeConta,
  lerSessaoGuardada,
  guardarSessao,
  obterIdentidadeAtual,
  lerIdentidadesComPendentes,
  guardarCategorias,
  lerCategorias,
  lerCursor,
  acrescentarPendente,
  lerPendentesDe,
  registarTentativa,
  marcarErro,
  confirmarPendente,
  aplicarAlteracoes,
  lerTodasOcorrencias,
  lerMinhasComunicações
};

if (typeof globalThis !== 'undefined') {
  globalThis.ReportaBD = ReportaBD;
}