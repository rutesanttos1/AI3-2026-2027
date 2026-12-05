
'use strict';

const NOME_BD = 'reporta-bd';
const VERSAO_BD = 1;

let promessaBd = null;

// ======================================================
// 1. ABRIR OU CRIAR A BASE DE DADOS
// ======================================================

function abrirBd() {
  if (promessaBd) return promessaBd;

  promessaBd = new Promise((resolve, reject) => {
    const pedido = indexedDB.open(NOME_BD, VERSAO_BD);

    pedido.onupgradeneeded = (evento) => {
      const bd = evento.target.result;

      // Ocorrências recebidas do servidor
      if (!bd.objectStoreNames.contains('ocorrencias')) {
        const store = bd.createObjectStore('ocorrencias', {
          keyPath: 'id'
        });

        store.createIndex('porEstado', 'estado', {
          unique: false
        });
      }

      // Pedidos pendentes de sincronização
      if (!bd.objectStoreNames.contains('pendentes')) {
        const store = bd.createObjectStore('pendentes', {
          keyPath: 'idLocal',
          autoIncrement: true
        });

        store.createIndex('porCidadao', 'cidadao', {
          unique: false
        });
      }

      // Histórico das comunicações do cidadão
      if (!bd.objectStoreNames.contains('minhas')) {
        const store = bd.createObjectStore('minhas', {
          keyPath: 'idLocal'
        });

        store.createIndex('porOcorrencia', 'ocorrenciaId', {
          unique: false
        });
      }

      // Metadados e cursores
      if (!bd.objectStoreNames.contains('meta')) {
        bd.createObjectStore('meta', {
          keyPath: 'chave'
        });
      }
    };

    pedido.onsuccess = () => {
      const bd = pedido.result;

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

async function lerMeta(chave) {
  const bd = await abrirBd();

  return new Promise((resolve, reject) => {
    const transacao = bd.transaction('meta', 'readonly');
    const pedido = transacao.objectStore('meta').get(chave);

    pedido.onsuccess = () => {
      resolve(pedido.result ? pedido.result.valor : null);
    };

    pedido.onerror = () => reject(pedido.error);
  });
}

async function guardarMeta(chave, valor) {
  const bd = await abrirBd();

  return new Promise((resolve, reject) => {
    const transacao = bd.transaction('meta', 'readwrite');

    transacao.objectStore('meta').put({
      chave,
      valor
    });

    transacao.oncomplete = () => resolve();
    transacao.onerror = () => reject(transacao.error);
    transacao.onabort = () => reject(transacao.error);
  });
}

// ======================================================
// 3. GERAR CHAVE DE IDEMPOTÊNCIA
// ======================================================

function gerarChave() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }

  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    const v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
}

// ======================================================
// 4. ACRESCENTAR PEDIDO À FILA DE PENDENTES
// ======================================================

async function acrescentarPendente(dados, cidadao) {
  const bd = await abrirBd();

  const fotografia =
    dados.fotografia ||
    dados.foto ||
    dados.dados?.fotografia ||
    dados.dados?.foto ||
    null;

  const corpo = { ...(dados.dados || dados) };

  delete corpo.tipo;
  delete corpo.chave;
  delete corpo.fotografia;
  delete corpo.foto;
  delete corpo.idLocal;

  const registo = {
    tipo: dados.tipo || 'ocorrencia',
    dados: corpo,
    fotografia,
    ocorrenciaId: dados.ocorrenciaId || null,
    chave: dados.chave || gerarChave(),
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

// ======================================================
// 5. LER PEDIDOS PENDENTES DE UM CIDADÃO
// ======================================================

async function lerPendentesDe(cidadao) {
  const bd = await abrirBd();

  return new Promise((resolve, reject) => {
    const transacao = bd.transaction('pendentes', 'readonly');

    const indice = transacao
      .objectStore('pendentes')
      .index('porCidadao');

    const pedido = indice.getAll(IDBKeyRange.only(cidadao));

    pedido.onsuccess = () => {
      const resultados = pedido.result || [];

      resultados.sort((a, b) => a.idLocal - b.idLocal);

      resolve(resultados);
    };

    pedido.onerror = () => reject(pedido.error);
  });
}

// ======================================================
// 6. REGISTAR TENTATIVA DE ENVIO
// ======================================================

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

// ======================================================
// 7. MARCAR ERRO SEM APAGAR O PEDIDO
// ======================================================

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

// ======================================================
// 8. CONFIRMAR PEDIDO SINCRONIZADO
// ======================================================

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
// 9. APLICAR ALTERAÇÕES RECEBIDAS DO SERVIDOR
// ======================================================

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
