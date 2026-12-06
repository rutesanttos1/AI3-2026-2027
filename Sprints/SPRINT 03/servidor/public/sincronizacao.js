'use strict';

const API_REPORTA = '/v1';

let sincronizacaoEmCurso = false;

// ======================================================
// 1. FOTOGRAFIA PARA DATA URL
// ======================================================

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
// 2. ENVIAR PENDENTE
// ======================================================

async function enviarPendente(pendente, cidadao) {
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

  const tipo = tipoOriginal
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const chaveIdempotencia = pendente.idempotencyKey || pendente.chave;

  const cabecalhos = {
    'Content-Type': 'application/json',
    'X-Cidadao': cidadao,
    'Idempotency-Key': chaveIdempotencia
  };

  if (tipo === 'reforco') {
    const id = pendente.ocorrenciaId || dados.ocorrenciaId;

    if (!id) {
      throw new Error('O reforço não tem ID da ocorrência.');
    }

    delete dados.ocorrenciaId;
    delete dados.tipo;

    return fetch(`${API_REPORTA}/ocorrencias/${encodeURIComponent(id)}/reforcos`, {
      method: 'POST',
      headers: cabecalhos,
      body: JSON.stringify(dados)
    });
  }

  delete dados.tipo;

  return fetch(`${API_REPORTA}/ocorrencias`, {
    method: 'POST',
    headers: cabecalhos,
    body: JSON.stringify(dados)
  });
}

// ======================================================
// 3. OBTER ALTERAÇÕES DO SERVIDOR (PULL COM CURSOR)
// ======================================================

async function obterAlteracoes(cidadao) {
  const cursor = typeof lerCursor === 'function'
    ? await lerCursor(cidadao)
    : Number((await lerMeta(`cursor:${cidadao}`)) || 0);

  const resposta = await fetch(
    `${API_REPORTA}/ocorrencias/alteracoes?desde=${encodeURIComponent(cursor)}`,
    {
      headers: {
        'X-Cidadao': cidadao
      }
    }
  );

  if (!resposta.ok) {
    throw new Error(`Erro ao obter alterações: HTTP ${resposta.status}`);
  }

  const dados = await resposta.json();
  const alteracoes = Array.isArray(dados.alteracoes) ? dados.alteracoes : [];
  const novoCursor = Number.isFinite(Number(dados.cursor))
    ? Number(dados.cursor)
    : cursor;

  await aplicarAlteracoes(cidadao, alteracoes, novoCursor);

  return alteracoes.length;
}

// ======================================================
// 4. EXECUTAR SINCRONIZAÇÃO (PUSH E PULL)
// ======================================================

async function executarSincronizacao(cidadao) {
  if (sincronizacaoEmCurso) {
    return {
      tipo: 'em-curso',
      criadas: 0,
      reforcadas: 0,
      recusadas: 0,
      recebidas: 0,
      porEnviar: 0
    };
  }

  if (!cidadao) {
    throw new Error('É necessário indicar o identificador do cidadão.');
  }

  sincronizacaoEmCurso = true;

  let criadas = 0;
  let reforcadas = 0;
  let recusadas = 0;
  let recebidas = 0;

  try {
    const pendentes = await lerPendentesDe(cidadao);
    pendentes.sort((a, b) => a.idLocal - b.idLocal);

    for (const pendente of pendentes) {
      await registarTentativa(pendente.idLocal);

      let resposta;
      try {
        resposta = await enviarPendente(pendente, cidadao);
      } catch (erroRede) {
        const restantes = await lerPendentesDe(cidadao);
        const err = new Error(erroRede?.message || 'Falha de rede na sincronização');
        err.porEnviar = restantes.length;
        throw err;
      }

      if (resposta.status === 401) {
        const restantes = await lerPendentesDe(cidadao);
        return {
          tipo: 'sincronizado',
          criadas,
          reforcadas,
          recusadas,
          recebidas,
          porEnviar: restantes.length
        };
      }

      if ([400, 404, 409, 410].includes(resposta.status)) {
        const corpoErro = await resposta.json().catch(() => ({}));
        await marcarErro(
          pendente.idLocal,
          corpoErro.erro || corpoErro.mensagem || `Erro HTTP ${resposta.status}`
        );
        recusadas++;
        continue;
      }

      if (resposta.status >= 500) {
        const restantes = await lerPendentesDe(cidadao);
        const err = new Error(`Erro temporário do servidor: HTTP ${resposta.status}`);
        err.porEnviar = restantes.length;
        throw err;
      }

      if (!resposta.ok) {
        await marcarErro(
          pendente.idLocal,
          `Resposta inesperada: HTTP ${resposta.status}`
        );
        recusadas++;
        continue;
      }

      const resultado = await resposta.json();
      const ocorrencia =
        resultado.ocorrencia ||
        resultado.dados?.ocorrencia ||
        null;

      await confirmarPendente(pendente.idLocal, resultado, ocorrencia);

      if (resultado.resultado === 'criada') {
        criadas++;
      } else if (
        resultado.resultado === 'reforcada' ||
        resultado.resultado === 'reforçada'
      ) {
        reforcadas++;
      }
    }

    recebidas = await obterAlteracoes(cidadao);
    const restantes = await lerPendentesDe(cidadao);

    return {
      tipo: 'sincronizado',
      criadas,
      reforcadas,
      recusadas,
      recebidas,
      porEnviar: restantes.length
    };
  } finally {
    sincronizacaoEmCurso = false;
  }
}

// ======================================================
// 5. PEDIR SINCRONIZAÇÃO (BACKGROUND SYNC + PLANO B)
// ======================================================

function tempoDeEspera(falhas) {
  const base = Math.min(30000, 1000 * (2 ** Math.max(0, falhas)));
  const jitter = Math.floor(Math.random() * 400);
  return base + jitter;
}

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