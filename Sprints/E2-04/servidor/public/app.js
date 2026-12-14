/*
 * Reporta — lógica geral da página
 *   1. backoff entre tentativas falhadas
 *   2. indicador de rede (com / sem ligação)
 *   3. pedir sincronização (Background Sync ou plano B)
 *   3.1 sessão OAuth: entrar, sair, nome, aviso de sessão expirada (4.6)
 *   4. lista 'As minhas comunicações'
 *   5. gatilhos: mensagens do service worker, rede, visibilidade, foco e intervalo
 * O formulário está em formulario.js; a IndexedDB em bd.js; o envio em sincronizacao.js.
 */
'use strict';

// Fornecedor OAuth usado nos botões 'Entrar com GitHub' (tem de ser o de auth.js).
const FORNECEDOR_OAUTH = 'github';
const NOME_FORNECEDOR = 'GitHub';

// Registo do service worker, n.º de falhas seguidas e temporizador da próxima tentativa.
let registoSW = null;
let falhasSincronizacao = 0;
let temporizadorBackoff = null;

// ======================================================
// 1. TEMPO DE ESPERA ENTRE TENTATIVAS (BACKOFF + JITTER)
// ======================================================

// Versão usada na página: 1, 2, 4, 8, 16, 32, 60 s, com variação de ±30 %.
function tempoDeEspera(falhas) {
  const segundos = [1, 2, 4, 8, 16, 32, 60];

  const indice = Math.min(
    Math.max(falhas, 1),
    segundos.length
  ) - 1;

  const base = segundos[indice];
  const variacao = 0.7 + Math.random() * 0.6;

  return Math.round(base * variacao * 1000);
}

// Cancela a próxima tentativa agendada.
function limparBackoff() {
  if (temporizadorBackoff) {
    clearTimeout(temporizadorBackoff);
    temporizadorBackoff = null;
  }
}

// ======================================================
// 2. ESTADO DA REDE
// ======================================================

// Mostra 'Com ligação' / 'Sem ligação' (o CSS acrescenta [ONLINE] / [OFFLINE]).
function mostrarEstadoRede() {
  const elemento = document.getElementById('estado-rede');
  if (!elemento) return;

  const online = navigator.onLine;
  elemento.textContent = online ? 'Com ligação' : 'Sem ligação';
  elemento.dataset.estado = online ? 'online' : 'offline';
}

// ======================================================
// 3. PEDIR SINCRONIZAÇÃO (BACKGROUND SYNC + PLANO B)
// ======================================================

// Corre a sincronização num único contexto: no service worker, se já controla a
// página (o resultado chega pelas mensagens 'sincronizacao-*'); só sem service
// worker a página sincroniza ela própria. Assim a mesma fila nunca é drenada em
// dois contextos ao mesmo tempo (no Firefox acontecia, por não haver reg.sync).
async function agendarPlanoB() {
  limparBackoff();

  if (!navigator.onLine) {
    return false;
  }

  const controlador = navigator.serviceWorker?.controller;
  if (controlador) {
    controlador.postMessage({ tipo: 'sincronizar' });
    return true;
  }

  if (typeof executarSincronizacao !== 'function') {
    return false;
  }

  try {
    const resumo = await executarSincronizacao();
    falhasSincronizacao = 0;

    if (resumo.sessaoExpirada) {
      await mostrarSessao({ expirada: true });
    }

    document.dispatchEvent(
      new CustomEvent('reporta:sincronizado', { detail: resumo })
    );
    await atualizarMinhasComunicacoes();
    return true;
  } catch (erro) {
    falhasSincronizacao++;
    const espera = tempoDeEspera(falhasSincronizacao);
    console.warn(
      `[app] Falha na sincronização (tentativa ${falhasSincronizacao}). Nova tentativa em ${espera} ms.`,
      erro
    );

    temporizadorBackoff = setTimeout(() => {
      agendarPlanoB();
    }, espera);

    return false;
  }
}

// Pede uma sincronização:
//   - Chrome/Edge: regista o 'sync' e o service worker trata dele;
//   - Firefox (sem Background Sync): plano B, agendarPlanoB().
async function pedirSync() {
  if (!('serviceWorker' in navigator)) {
    return agendarPlanoB();
  }

  try {
    const registo = await navigator.serviceWorker.ready;
    registoSW = registo;

    if (registo.sync && typeof registo.sync.register === 'function') {
      await registo.sync.register('sincronizar-reporta');
      return true;
    }

    // Sem Background Sync (Firefox): plano B, num único contexto.
    return agendarPlanoB();
  } catch (erro) {
    console.warn('[app] Background Sync indisponível, a usar plano B:', erro);
    return agendarPlanoB();
  }
}

// ======================================================
// 3.1 SESSÃO (ETAPA 4.6)
// ======================================================

// Mensagem por baixo do topo (entrada cancelada, falhada ou sessão terminada).
function mostrarMensagemEntrada(texto) {
  const elemento = document.getElementById('mensagem-entrada');
  if (elemento) elemento.textContent = texto || '';
}

// Desenha «Entrar com GitHub» ou o nome do cidadão e «Sair».
async function mostrarSessao({ expirada = false } = {}) {
  const sessao = await lerSessaoGuardada();
  const btnEntrar = document.getElementById('btn-entrar');
  const nome = document.getElementById('sessao-nome');
  const btnSair = document.getElementById('btn-sair');
  const aviso = document.getElementById('aviso-sessao');

  if (btnEntrar) {
    btnEntrar.href = `/v1/auth/${FORNECEDOR_OAUTH}/inicio`;
    btnEntrar.textContent = `Entrar com ${NOME_FORNECEDOR}`;
    btnEntrar.hidden = sessao.autenticado;
  }
  if (nome) {
    nome.hidden = !sessao.autenticado;
    nome.textContent = sessao.autenticado ? `Sessão iniciada: ${sessao.nome}` : '';
  }
  if (btnSair) {
    btnSair.hidden = !sessao.autenticado;
  }
  if (aviso) {
    aviso.hidden = !expirada || sessao.autenticado;
  }
}

// Consulta GET /v1/sessao (com rede) e guarda a última sessão conhecida em meta.
async function atualizarSessao() {
  if (navigator.onLine) {
    try {
      await guardarSessao(await consultarSessao());
    } catch (erro) {
      console.warn('[app] Não foi possível consultar a sessão:', erro);
    }
  }
  await mostrarSessao();
}

// 'Sair': apaga o cookie no servidor (DELETE /v1/sessao) e a sessão guardada.
async function sair() {
  try {
    await fetch('/v1/sessao', { method: 'DELETE', credentials: 'same-origin' });
  } catch (erro) {
    console.warn('[app] Falha ao terminar a sessão no servidor:', erro);
  }
  // Sair não apaga pendentes nem o histórico local.
  await guardarSessao({ autenticado: false });
  await mostrarSessao();
  mostrarMensagemEntrada('Sessão terminada. As comunicações guardadas no dispositivo mantêm-se.');
}

// Trata o regresso do fornecedor (/?entrada=ok|recusada|falhou).
async function tratarRegressoEntrada() {
  const parametros = new URLSearchParams(location.search);
  const entrada = parametros.get('entrada');
  if (!entrada) return;

  history.replaceState(null, '', location.pathname);

  if (entrada === 'ok') {
    await atualizarSessao();
    mostrarMensagemEntrada('');
    await pedirSync(); // envia as pendentes que esperavam pela nova entrada
  } else if (entrada === 'recusada') {
    mostrarMensagemEntrada('A entrada foi cancelada. Podes continuar a comunicar sem conta.');
  } else {
    mostrarMensagemEntrada('Não foi possível entrar. Tenta de novo mais tarde.');
  }
}

// Pede ao browser que não apague a IndexedDB quando falta espaço; o resultado
// aparece na consola e é registado no registo.md (secção 7).
async function pedirArmazenamentoPersistente() {
  if (!navigator.storage || typeof navigator.storage.persist !== 'function') {
    console.info('[app] navigator.storage.persist() não disponível.');
    return;
  }
  try {
    const jaPersistente = await navigator.storage.persisted();
    const concedido = jaPersistente || (await navigator.storage.persist());
    console.info(`[app] Armazenamento persistente: ${concedido ? 'concedido' : 'recusado'}`);
  } catch (erro) {
    console.warn('[app] Erro ao pedir armazenamento persistente:', erro);
  }
}

// ======================================================
// 4. AS MINHAS COMUNICAÇÕES
// ======================================================

// Texto do estado de uma comunicação já enviada: Criada / Juntada / Já tinha comunicado.
function formatarEstadoEnviada(minha, ocorrencia) {
  const resTipo = minha.resultado || minha.resposta?.resultado || '';
  // A versão na loja 'ocorrencias' é a mais recente (atualizada pelo pull);
  // a da resposta guardada só serve se ainda não houver outra.
  const oc = ocorrencia?.id ? ocorrencia : (minha.resposta?.ocorrencia || {});
  const idOc = oc.id || minha.ocorrenciaId || '—';
  const totalCom = oc.comunicacoes ?? 1;

  if (resTipo === 'criada') {
    return `Criada — n.º ${idOc}`;
  }

  if (resTipo === 'reforcada' || resTipo === 'reforçada') {
    return `Juntada à n.º ${idOc} (${totalCom} comunicações)`;
  }

  if (resTipo === 'ja-comunicada') {
    return 'Já tinha comunicado';
  }

  return resTipo || 'Sincronizada';
}

// Mostra 'Comunicar como nova' quando a ocorrência foi resolvida (410 ou estado).
function podeComunicarComoNova(pendente, ocReferencia) {
  const erroTexto = String(pendente?.error || '').toLowerCase();
  const erro410 = erroTexto.includes('410') || erroTexto.includes('resolvida');  // 410 Gone = a ocorrência foi resolvida -> mostrar «Comunicar como nova»
  const ocResolvida = ocReferencia?.estado === 'resolvida';
  return erro410 || ocResolvida;
}

// Redesenha a lista 'As minhas comunicações' a partir da IndexedDB
// (pendentes, comunicações aceites e ocorrências recebidas pelo pull).
async function atualizarMinhasComunicacoes() {
  const lista = document.getElementById('lista-comunicacoes');
  if (!lista || typeof abrirBd !== 'function') return;

  try {
    const db = await abrirBd();
    const nomes = ['pendentes', 'minhas', 'ocorrencias'];
    const dados = {};

    await Promise.all(
      nomes.map(
        (nome) =>
          new Promise((resolve, reject) => {
            if (!db.objectStoreNames.contains(nome)) {
              dados[nome] = [];
              resolve();
              return;
            }

            const tx = db.transaction(nome, 'readonly');
            const pedido = tx.objectStore(nome).getAll();

            pedido.onsuccess = () => {
              dados[nome] = pedido.result || [];
              resolve();
            };

            pedido.onerror = () => reject(pedido.error);
          })
      )
    );

    lista.replaceChildren();

    const pendentes = dados.pendentes || [];
    const minhas = dados.minhas || [];
    const ocorrencias = dados.ocorrencias || [];
    const registos = [];

    // 1) Pendentes: 'Por enviar (n tentativas)' ou 'Erro: ...'.
    pendentes.forEach((pendente) => {
      const tentativas = pendente.attempts ?? 0;
      const palavraTentativa = tentativas === 1 ? 'tentativa' : 'tentativas';
      const estadoTexto = pendente.error
        ? `Erro: ${pendente.error}`
        : `Por enviar (${tentativas} ${palavraTentativa})`;

      const ocAlvo = ocorrencias.find((o) => o.id === pendente.ocorrenciaId) || null;
      const permitirNova = podeComunicarComoNova(pendente, ocAlvo);

      registos.push({
        ordem: pendente.idLocal || 0,
        categoria:
          pendente.dados?.categoria ||
          ocAlvo?.categoria ||
          (pendente.tipo === 'reforco' ? 'Reforço' : 'Comunicação'),
        descricao:
          pendente.dados?.descricao ||
          ocAlvo?.descricao ||
          (pendente.tipo === 'reforco'
            ? `Reforço da ocorrência ${pendente.ocorrenciaId || ''}`
            : 'Sem descrição'),
        estado: estadoTexto,
        estadoServidor: ocAlvo?.estado || null,
        resolvida: permitirNova,
        dadosNova: permitirNova
          ? {
              categoria: pendente.dados?.categoria || ocAlvo?.categoria || 'outro',
              descricao:
                pendente.dados?.descricao ||
                ocAlvo?.descricao ||
                'Nova comunicação após ocorrência resolvida.',
              localizacao:
                pendente.dados?.localizacao ||
                ocAlvo?.localizacao || { lat: 40.661, lng: -7.912, precisao: 10 },
              fotografia: pendente.fotografia || pendente.dados?.fotografia || null
            }
          : null
      });
    });

    // 2) Comunicações aceites pelo servidor, com o estado atual da ocorrência.
    minhas.forEach((minha) => {
      const ocAtual =
        ocorrencias.find(
          (o) => o.id === minha.ocorrenciaId || o.ocorrenciaId === minha.ocorrenciaId
        ) ||
        minha.resposta?.ocorrencia ||
        {};

      const estadoServidor = ocAtual.estado || null;
      const resolvida = estadoServidor === 'resolvida';

      registos.push({
        ordem: minha.idLocal || 0,
        categoria: ocAtual.categoria || 'Comunicação',
        descricao: ocAtual.descricao || 'Ocorrência comunicada',
        estado: formatarEstadoEnviada(minha, ocAtual),
        estadoServidor,
        resolvida,
        dadosNova:
          resolvida && ocAtual.categoria && ocAtual.descricao
            ? {
                categoria: ocAtual.categoria,
                descricao: ocAtual.descricao,
                localizacao: ocAtual.localizacao || { lat: 40.661, lng: -7.912, precisao: 10 },
                fotografia: null
              }
            : null
      });
    });

    // Ocorrências recebidas pelo pull sem comunicação feita neste dispositivo:
    // foram comunicadas ou reforçadas pela mesma conta noutro dispositivo (4.6).
    const idsComRegisto = new Set([
      ...minhas.map((m) => m.ocorrenciaId),
      ...pendentes.map((p) => p.ocorrenciaId)
    ].filter(Boolean));

    ocorrencias
      .filter((o) => o?.id && !idsComRegisto.has(o.id))
      .forEach((oc) => {
        registos.push({
          ordem: 0,
          categoria: oc.categoria || 'Comunicação',
          descricao: oc.descricao || 'Ocorrência comunicada',
          estado: `Comunicada noutro dispositivo — n.º ${oc.id} (${oc.comunicacoes ?? 1} comunicações)`,
          estadoServidor: oc.estado || null,
          resolvida: oc.estado === 'resolvida',
          dadosNova: null
        });
      });

    if (registos.length === 0) {
      const vazio = document.createElement('li');
      vazio.className = 'vazio';
      vazio.textContent = 'Ainda não existem comunicações para apresentar.';
      lista.appendChild(vazio);
      return;
    }

    // Mais recentes primeiro.
    registos.sort((a, b) => b.ordem - a.ordem);

    registos.forEach((registo) => {
      const item = document.createElement('li');
      item.className = 'item-comunicacao';
      item.dataset.resolvida = registo.resolvida ? 'true' : 'false';

      const titulo = document.createElement('strong');
      titulo.textContent = registo.categoria;

      const descricao = document.createElement('p');
      descricao.textContent = registo.descricao;

      const estado = document.createElement('p');
      estado.className = 'estado-comunicacao';
      estado.textContent = `Estado: ${registo.estado}`;

      item.append(titulo, descricao, estado);

      if (registo.estadoServidor) {
        const estadoOc = document.createElement('p');
        estadoOc.className = 'estado-ocorrencia';
        estadoOc.textContent = `Estado da ocorrência: ${registo.estadoServidor}`;
        item.appendChild(estadoOc);
      }

      if (registo.resolvida && registo.dadosNova) {
        const btnNova = document.createElement('button');
        btnNova.type = 'button';
        btnNova.textContent = 'Comunicar como nova';
        // Cria uma nova pendente com os mesmos dados (ocorrência anterior já resolvida).
        btnNova.addEventListener('click', async () => {
          const cidadao = await obterIdentidadeAtual();
          await acrescentarPendente(
            {
              tipo: 'ocorrencia',
              fotografia: registo.dadosNova.fotografia || undefined,
              dados: {
                categoria: registo.dadosNova.categoria,
                descricao: registo.dadosNova.descricao,
                localizacao: registo.dadosNova.localizacao
              }
            },
            cidadao
          );
          window.dispatchEvent(new CustomEvent('reporta:pendente-adicionada'));
          await pedirSync();
        });
        item.appendChild(btnNova);
      }

      lista.appendChild(item);
    });
  } catch (erro) {
    console.error('[app] Erro ao atualizar comunicações:', erro);
  }
}

// ======================================================
// 5. EVENTOS DO SERVICE WORKER, REDE E VISIBILIDADE
// ======================================================

// Regista o service worker e ouve as mensagens que ele envia.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    try {
      registoSW = await navigator.serviceWorker.register('/sw.js', {
        scope: '/'
      });

      if (navigator.onLine) {
        await pedirSync();
      }
    } catch (erro) {
      console.error('[app] Erro ao registar Service Worker:', erro);
    }
  });

  // Mensagens do service worker:
  //   sessao-expirada ......... mostra 'Entrar de novo' (pendentes ficam na fila)
  //   sincronizacao-concluida . zera o backoff e atualiza a lista
  //   sincronizacao-erro ...... agenda nova tentativa com backoff
  navigator.serviceWorker.addEventListener('message', async (evento) => {
    if (evento.data?.tipo === 'sessao-expirada') {
      await mostrarSessao({ expirada: true });
      await atualizarMinhasComunicacoes();
    } else if (evento.data?.tipo === 'sincronizacao-concluida') {
      falhasSincronizacao = 0;
      limparBackoff();

      document.dispatchEvent(
        new CustomEvent('reporta:sincronizado', {
          detail: evento.data.resultado
        })
      );

      await atualizarMinhasComunicacoes();
    } else if (evento.data?.tipo === 'sincronizacao-erro') {
      falhasSincronizacao++;
      const espera = tempoDeEspera(falhasSincronizacao);
      // Mesma mensagem do plano B, para a evidência do cenário (f) aparecer na Console.
      console.warn(
        `[app] Falha na sincronização (tentativa ${falhasSincronizacao}). Nova tentativa em ${espera} ms.`,
        evento.data.erro
      );
      limparBackoff();
      temporizadorBackoff = setTimeout(() => {
        agendarPlanoB();
      }, espera);
      await atualizarMinhasComunicacoes();
    }
  });
}

// A rede voltou: atualiza o indicador e sincroniza.
window.addEventListener('online', async () => {
  mostrarEstadoRede();
  await atualizarMinhasComunicacoes();
  await pedirSync();
});

// A rede caiu: só atualiza o indicador e a lista.
window.addEventListener('offline', async () => {
  mostrarEstadoRede();
  await atualizarMinhasComunicacoes();
});

// O utilizador voltou à aba: atualiza e sincroniza.
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'visible') {
    mostrarEstadoRede();
    await atualizarMinhasComunicacoes();
    if (navigator.onLine) {
      await pedirSync();
    }
  }
});

// Pull ao ganhar foco e periodicamente enquanto a página está visível: com dois
// browsers lado a lado, visibilitychange não dispara e a alteração feita no outro
// dispositivo da mesma conta tem de chegar sem recarregar a página.
const INTERVALO_PULL_MS = 20000;

window.addEventListener('focus', () => {
  if (navigator.onLine) pedirSync();
});

setInterval(() => {
  if (document.visibilityState === 'visible' && navigator.onLine) {
    pedirSync();
  }
}, INTERVALO_PULL_MS);

window.addEventListener('reporta:pendente-adicionada', async () => {
  await atualizarMinhasComunicacoes();
});

// Evento interno disparado no fim de uma sincronização feita na página.
document.addEventListener('reporta:sincronizado', async () => {
  await atualizarMinhasComunicacoes();
});

// Arranque da página: rede, armazenamento persistente, botão Sair, sessão
// (ou regresso do fornecedor), lista e primeira sincronização.
document.addEventListener('DOMContentLoaded', async () => {
  mostrarEstadoRede();
  pedirArmazenamentoPersistente();

  document.getElementById('btn-sair')?.addEventListener('click', sair);

  if (new URLSearchParams(location.search).has('entrada')) {
    await tratarRegressoEntrada();
  } else {
    await atualizarSessao();
  }

  await atualizarMinhasComunicacoes();
  if (navigator.onLine) {
    await pedirSync();
  }
});