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

async function obterAlteracoes(identidade) {
  const cursor = await lerCursor(identidade);

  const resposta = await fetch(
    `${API_REPORTA}/ocorrencias/alteracoes?desde=${encodeURIComponent(cursor)}`,
    opcoesIdentidade(identidade)
  );

  if (resposta.status === 401) {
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

    if (resposta.status === 401) {
      if (eIdentidadeConta(identidade)) {
        // Sessão expirada: parar sem erro e sem apagar pendentes.
        const erro = new Error('Sessão expirada');
        erro.sessaoExpirada = true;
        throw erro;
      }
      return false; // UUID anónimo inválido: comportamento anterior
    }

    if ([400, 404, 409, 410].includes(resposta.status)) {
      const corpoErro = await resposta.json().catch(() => ({}));
      await marcarErro(
        pendente.idLocal,
        corpoErro.erro || corpoErro.mensagem || `Erro HTTP ${resposta.status}`
      );
      resumo.recusadas++;
      continue;
    }

    if (resposta.status >= 500) {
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

async function contarPorEnviar() {
  const identidades = await lerIdentidadesComPendentes();
  let total = 0;
  for (const identidade of identidades) {
    total += (await lerPendentesDe(identidade)).length;
  }
  return total;
}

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