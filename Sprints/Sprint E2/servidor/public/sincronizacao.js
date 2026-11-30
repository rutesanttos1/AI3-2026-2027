'use strict';

const API_REPORTA = 'http://localhost:3000/v1';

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

  for (const byte of bytes) {
    binario += String.fromCharCode(byte);
  }

  return `data:${fotografia.type || 'image/jpeg'};base64,${btoa(binario)}`;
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

  const cabecalhos = {
    'Content-Type': 'application/json',
    'X-Cidadao': cidadao,
    'Idempotency-Key': pendente.chave
  };

  // REFORÇO
  if (tipo === 'reforco') {
    const id =
      pendente.ocorrenciaId ||
      dados.ocorrenciaId;

    if (!id) {
      throw new Error('O reforço não tem ID da ocorrência.');
    }

    delete dados.ocorrenciaId;
    delete dados.tipo;

    const url =
      `${API_REPORTA}/ocorrencias/${encodeURIComponent(id)}/reforcos`;

    return fetch(url, {
      method: 'POST',
      headers: cabecalhos,
      body: JSON.stringify(dados)
    });
  }

  // NOVA OCORRÊNCIA
  delete dados.tipo;

  return fetch(`${API_REPORTA}/ocorrencias`, {
    method: 'POST',
    headers: cabecalhos,
    body: JSON.stringify(dados)
  });
}

// ======================================================
// 3. OBTER ALTERAÇÕES DO SERVIDOR
// ======================================================

async function obterAlteracoes(cidadao) {
  const chaveCursor = `cursor:${cidadao}`;
  const cursorGuardado = await lerMeta(chaveCursor);
  const cursor = Number(cursorGuardado || 0);

  const resposta = await fetch(
    `${API_REPORTA}/ocorrencias/alteracoes?desde=${cursor}`,
    {
      headers: {
        'X-Cidadao': cidadao
      }
    }
  );

  if (!resposta.ok) {
    throw new Error(
      `Erro ao obter alterações: HTTP ${resposta.status}`
    );
  }

  const dados = await resposta.json();

  await aplicarAlteracoes(
    cidadao,
    dados.alteracoes || [],
    dados.cursor
  );

  return (dados.alteracoes || []).length;
}

// ======================================================
// 4. EXECUTAR SINCRONIZAÇÃO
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
    throw new Error(
      'É necessário indicar o identificador do cidadão.'
    );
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
      } catch (erro) {
        await marcarErro(pendente.idLocal, erro.message);
        break;
      }

      if (resposta.status === 401) {
        break;
      }

      if ([400, 404, 409, 410].includes(resposta.status)) {
        const erro = await resposta.json().catch(() => ({}));

        await marcarErro(
          pendente.idLocal,
          erro.erro?.mensagem ||
          erro.mensagem ||
          `Erro HTTP ${resposta.status}`
        );

        recusadas++;
        continue;
      }

      if (resposta.status >= 500) {
        await marcarErro(
          pendente.idLocal,
          `Erro temporário do servidor: ${resposta.status}`
        );

        break;
      }

      if (!resposta.ok) {
        await marcarErro(
          pendente.idLocal,
          `Resposta inesperada: ${resposta.status}`
        );

        continue;
      }

      const resultado = await resposta.json();

      const ocorrencia =
        resultado.ocorrencia ||
        resultado.dados?.ocorrencia ||
        null;

      await confirmarPendente(
        pendente.idLocal,
        resultado,
        ocorrencia
      );

      if (resultado.resultado === 'criada') {
        criadas++;
      } else if (
        resultado.resultado === 'reforcada' ||
        resultado.resultado === 'reforçada'
      ) {
        reforcadas++;
      }
    }

    try {
      recebidas = await obterAlteracoes(cidadao);
    } catch (erro) {
      console.error('Erro ao receber alterações:', erro);
    }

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
// 5. PEDIR SINCRONIZAÇÃO
// ======================================================

async function pedirSync() {
  if (!('serviceWorker' in navigator)) {
    return false;
  }

  try {
    const registo = await navigator.serviceWorker.ready;

    if (registo.sync) {
      await registo.sync.register('sincronizar-reporta');
      return true;
    }

    if (registo.active) {
      registo.active.postMessage({
        tipo: 'sincronizar'
      });

      return true;
    }

    return false;

  } catch (erro) {
    console.error(
      'Não foi possível pedir sincronização:',
      erro
    );

    return false;
  }
}