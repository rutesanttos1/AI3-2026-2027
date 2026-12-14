/*
 * Reporta — sincronização (push das pendentes e pull das alterações)
 * Carregado pela página e pelo service worker (importScripts('/bd.js', '/sincronizacao.js')).
 *
 * Ordem: para cada identidade (anónima e, se houver sessão, a conta):
 *   1. push: envia as pendentes dessa identidade, por ordem;
 *   2. pull: pede GET /v1/ocorrencias/alteracoes desde o cursor dessa identidade.
 *
 * Nota: tempoDeEspera() e pedirSync() também existem em app.js. Na página vale a
 * versão de app.js (é carregada depois e substitui esta); no service worker vale esta.
 */
'use strict';

const API_REPORTA = '/v1';

// Impede duas sincronizações ao mesmo tempo no mesmo contexto.
let sincronizacaoEmCurso = false;

// ======================================================
// 1. FOTOGRAFIA PARA DATA URL
// ======================================================

// A fotografia está guardada como Blob; o servidor espera uma data URL base64.
async function fotografiaParaDataURL(fotografia) {
  if (!fotografia) return undefined;

  if (typeof fotografia === 'string') {
    return fotografia;
  }

  const bytes = new Uint8Array(await fotografia.arrayBuffer());
  let binario = '';

  for (let i = 0; i < bytes.length; i++) {
    binario += String.fromCharCode(bytes[i]);
  }

  const mime = fotografia.type || 'image/jpeg';
  return `data:${mime};base64,${btoa(binario)}`;
}

// ======================================================
// 2. PEDIDOS COM A IDENTIDADE CERTA (ANÓNIMA OU CONTA)
// ======================================================
//
// Regra (etapa 4.6): cada pendente é enviada com a identidade com que foi criada.
//   - anónima: cabeçalho X-Cidadao e credentials: 'omit' (o cookie de sessão
//     não vai, para o servidor não a atribuir à conta);
//   - conta: credentials: 'same-origin' (vai o cookie de sessão) e sem X-Cidadao.

function opcoesIdentidade(identidade, cabecalhos = {}) {
  if (eIdentidadeConta(identidade)) {
    return { headers: cabecalhos, credentials: 'same-origin' };
  }
  return {
    headers: { ...cabecalhos, 'X-Cidadao': identidade },
    credentials: 'omit'
  };
}

// Pergunta ao servidor se há sessão (GET /v1/sessao, com o cookie).
async function consultarSessao() {
  const resposta = await fetch(`${API_REPORTA}/sessao`, {
    credentials: 'same-origin',
    cache: 'no-store'
  });
  if (!resposta.ok) {
    throw new Error(`Erro ao consultar a sessão: HTTP ${resposta.status}`);
  }
  return resposta.json();
}

// ======================================================
// 3. ENVIAR PENDENTE
// ======================================================

// Envia uma pendente: POST /v1/ocorrencias (nova) ou
// POST /v1/ocorrencias/:id/reforcos (reforço), sempre com a mesma Idempotency-Key
// e com a identidade com que a pendente foi criada.
async function enviarPendente(pendente, identidade) {
  const dados = { ...(pendente.dados || {}) };

  const fotografia =
    pendente.fotografia ||
    dados.fotografia ||
    dados.foto ||
    dados.photo;

  delete dados.fotografia;
  delete dados.foto;
  delete dados.photo;

  if (fotografia) {
    dados.fotografia = await fotografiaParaDataURL(fotografia);
  }

  const tipoOriginal = String(
    pendente.tipo || dados.tipo || 'ocorrencia'
  );

  // Normaliza o tipo (sem acentos, minúsculas): 'Reforço' -> 'reforco'.
  const tipo = tipoOriginal
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

  const chaveIdempotencia = pendente.idempotencyKey || pendente.chave;

  const opcoes = opcoesIdentidade(identidade, {
    'Content-Type': 'application/json',
    'Idempotency-Key': chaveIdempotencia
  });

  if (tipo === 'reforco') {
    const id = pendente.ocorrenciaId || dados.ocorrenciaId;

    if (!id) {
      throw new Error('O reforço não tem ID da ocorrência.');
    }

    delete dados.ocorrenciaId;
    delete dados.tipo;

    return fetch(`${API_REPORTA}/ocorrencias/${encodeURIComponent(id)}/reforcos`, {
      method: 'POST',
      ...opcoes,
      body: JSON.stringify(dados)
    });
  }

  delete dados.tipo;

  return fetch(`${API_REPORTA}/ocorrencias`, {
    method: 'POST',
    ...opcoes,
    body: JSON.stringify(dados)
  });
}

// ======================================================
// 4. OBTER ALTERAÇÕES DO SERVIDOR (PULL COM CURSOR)
// ======================================================
//
// Um cursor por identidade: cursor:<uuid> para a anónima e
// cursor:conta:<fornecedor>:<nome> para a conta.

// Pull: devolve o número de ocorrências recebidas; 401 com conta = sessão expirada.
async function obterAlteracoes(identidade) {
  const cursor = await lerCursor(identidade);

  const resposta = await fetch(
    `${API_REPORTA}/ocorrencias/alteracoes?desde=${encodeURIComponent(cursor)}`,
    opcoesIdentidade(identidade)
  );

  if (resposta.status === 401) {  // 401 no pull da conta: a sessão expirou
    const erro = new Error('Sessão expirada');
    erro.sessaoExpirada = true;
    throw erro;
  }

  if (!resposta.ok) {
    throw new Error(`Erro ao obter alterações: HTTP ${resposta.status}`);
  }

  const dados = await resposta.json();
  const alteracoes = Array.isArray(dados.alteracoes) ? dados.alteracoes : [];
  const novoCursor = Number.isFinite(Number(dados.cursor))
    ? Number(dados.cursor)
    : cursor;

  await aplicarAlteracoes(identidade, alteracoes, novoCursor);

  return alteracoes.length;
}

// ======================================================
// 5. SINCRONIZAR UMA IDENTIDADE (PUSH E PULL)
// ======================================================

// Push e pull de uma identidade; devolve false se o UUID anónimo for recusado.
async function sincronizarIdentidade(identidade, resumo) {
  const pendentes = await lerPendentesDe(identidade);
  pendentes.sort((a, b) => a.idLocal - b.idLocal);

  for (const pendente of pendentes) {
    await registarTentativa(pendente.idLocal);

    let resposta;
    try {
      resposta = await enviarPendente(pendente, identidade);
    } catch (erroRede) {
      const err = new Error(erroRede?.message || 'Falha de rede na sincronização');
      err.porEnviar = (await lerPendentesDe(identidade)).length;
      throw err;
    }

    if (resposta.status === 401) {  // 401: sessão expirada (conta) ou UUID anónimo recusado
      if (eIdentidadeConta(identidade)) {
        // Sessão expirada: parar sem erro e sem apagar pendentes.
        const erro = new Error('Sessão expirada');
        erro.sessaoExpirada = true;
        throw erro;
      }
      return false; // UUID anónimo inválido: comportamento anterior
    }

    // Erros definitivos: repetir não adianta. Marca a pendente com erro e passa
    // à seguinte, sem bloquear a fila (cenário h: 410 de ocorrência resolvida).
    if ([400, 404, 409, 410].includes(resposta.status)) {  // 4xx definitivos: 400 dados inválidos, 404 não existe, 409 chave reutilizada, 410 resolvida
      const corpoErro = await resposta.json().catch(() => ({}));
      await marcarErro(
        pendente.idLocal,
        corpoErro.erro || corpoErro.mensagem || `Erro HTTP ${resposta.status}`
      );
      resumo.recusadas++;
      continue;
    }

    // Erro temporário (503, cenário f): pára sem apagar a pendente; quem chamou
    // volta a tentar mais tarde com backoff exponencial.
    if (resposta.status >= 500) {  // 5xx (ex.: 503): falha temporária do servidor -> parar, manter a pendente e tentar mais tarde
      const err = new Error(`Erro temporário do servidor: HTTP ${resposta.status}`);
      err.porEnviar = (await lerPendentesDe(identidade)).length;
      throw err;
    }

    if (!resposta.ok) {
      await marcarErro(
        pendente.idLocal,
        `Resposta inesperada: HTTP ${resposta.status}`
      );
      resumo.recusadas++;
      continue;
    }

    // Sucesso (200 ou 201): confirma a pendente (apaga da fila, grava em 'minhas').
    const resultado = await resposta.json();
    const ocorrencia =
      resultado.ocorrencia ||
      resultado.dados?.ocorrencia ||
      null;

    await confirmarPendente(pendente.idLocal, resultado, ocorrencia);

    if (resultado.resultado === 'criada') {
      resumo.criadas++;
    } else if (
      resultado.resultado === 'reforcada' ||
      resultado.resultado === 'reforçada'
    ) {
      resumo.reforcadas++;
    }
  }

  // Depois de enviar tudo, pull das alterações desta identidade.
  resumo.recebidas += await obterAlteracoes(identidade);
  return true;
}

// ======================================================
// 6. EXECUTAR SINCRONIZAÇÃO (TODAS AS IDENTIDADES)
// ======================================================
//
// Ordem: identidade anónima do dispositivo e, se houver sessão, a conta.
// Pendentes de uma conta sem sessão ativa ficam na fila (não se apagam nem se
// enviam com outra identidade) e a página é avisada para pedir nova entrada.

// Total de pendentes ainda na fila, de todas as identidades.
async function contarPorEnviar() {
  const identidades = await lerIdentidadesComPendentes();
  let total = 0;
  for (const identidade of identidades) {
    total += (await lerPendentesDe(identidade)).length;
  }
  return total;
}

// Ponto de entrada da sincronização (chamado pelo service worker ou pela página).
// Devolve um resumo: criadas, reforçadas, recusadas, recebidas, por enviar e
// se a sessão expirou.
async function executarSincronizacao() {
  const resumo = {
    tipo: 'sincronizado',
    criadas: 0,
    reforcadas: 0,
    recusadas: 0,
    recebidas: 0,
    porEnviar: 0,
    sessaoExpirada: false
  };

  if (sincronizacaoEmCurso) {
    return { ...resumo, tipo: 'em-curso' };
  }

  sincronizacaoEmCurso = true;

  try {
    const anonimo = await obterOuCriarCidadao();

    // Atualizar a última sessão conhecida (sem rede, fica a guardada).
    const anterior = await lerSessaoGuardada();
    let sessao = anterior;
    try {
      sessao = await guardarSessao(await consultarSessao());
    } catch {
      sessao = anterior;
    }

    // Identidades a sincronizar: sempre a anónima; a conta só se houver sessão.
    const identidades = [anonimo];
    if (sessao.autenticado) {
      identidades.push(chaveConta(sessao));
    }

    // Pendentes de uma conta que já não tem sessão: avisar, não enviar.
    const comPendentes = await lerIdentidadesComPendentes();
    if (comPendentes.some((id) => eIdentidadeConta(id) && !identidades.includes(id))) {
      resumo.sessaoExpirada = true;
    }

    for (const identidade of identidades) {
      try {
        await sincronizarIdentidade(identidade, resumo);
      } catch (erro) {
        if (erro.sessaoExpirada) {
          await guardarSessao({ autenticado: false });
          resumo.sessaoExpirada = true;
          break;
        }
        throw erro;
      }
    }

    resumo.porEnviar = await contarPorEnviar();
    return resumo;
  } finally {
    sincronizacaoEmCurso = false;
  }
}

// ======================================================
// 7. PEDIR SINCRONIZAÇÃO (BACKGROUND SYNC + PLANO B)
// ======================================================

// Versão usada no service worker: espera 1 s, 2 s, 4 s, ... até 30 s, mais um
// valor aleatório (jitter) para os dispositivos não repetirem todos ao mesmo tempo.
function tempoDeEspera(falhas) {
  const base = Math.min(30000, 1000 * (2 ** Math.max(0, falhas)));
  const jitter = Math.floor(Math.random() * 400);
  return base + jitter;
}

// Versão usada no service worker (a página usa a de app.js).
async function pedirSync() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return false;
  }

  try {
    const registo = await navigator.serviceWorker.ready;

    if (registo.sync && typeof registo.sync.register === 'function') {
      await registo.sync.register('sincronizar-reporta');
      return true;
    }

    if (registo.active) {
      registo.active.postMessage({ tipo: 'sincronizar' });
      return true;
    }

    return false;
  } catch (erro) {
    console.error('Não foi possível pedir sincronização:', erro);
    return false;
  }
}