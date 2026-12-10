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
    transacao.onabort = () => reject(transacao.error);
  });
}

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

function chaveConta(sessao) {
  return `${PREFIXO_CONTA}${sessao.fornecedor}:${sessao.nome}`;
}

function eIdentidadeConta(identidade) {
  return typeof identidade === 'string' && identidade.startsWith(PREFIXO_CONTA);
}

async function lerSessaoGuardada() {
  const sessao = await lerMeta('sessao');
  return sessao && sessao.autenticado ? sessao : { autenticado: false };
}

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

async function guardarCategorias(categorias) {
  await guardarMeta('categorias', Array.isArray(categorias) ? categorias : []);
}

async function lerCategorias() {
  return (await lerMeta('categorias')) || [];
}

async function lerCursor(cidadao) {
  const valor = await lerMeta(`cursor:${cidadao}`);
  const numero = Number(valor);
  return Number.isFinite(numero) && numero >= 0 ? numero : 0;
}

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