
'use strict';

// ======================================================
// 1. REGISTAR O SERVICE WORKER
// ======================================================

let registoSW = null;

if ('serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    try {
      registoSW = await navigator.serviceWorker.register('/sw.js', {
        scope: '/'
      });

      console.log('[app] Service Worker registado:', registoSW.scope);

      if (navigator.onLine) {
        await pedirSync();
      }

    } catch (erro) {
      console.error('[app] Erro ao registar Service Worker:', erro);
    }
  });
} else {
  console.warn('[app] Este navegador não suporta Service Workers.');
}

// ======================================================
// 2. ESTADO DA REDE
// ======================================================

function mostrarEstadoRede() {
  const elemento = document.getElementById('estado-rede');

  if (!elemento) return;

  elemento.textContent = navigator.onLine
    ? 'Com ligação'
    : 'Sem ligação';

  elemento.dataset.estado = navigator.onLine
    ? 'online'
    : 'offline';
}

window.addEventListener('online', () => {
  mostrarEstadoRede();
  pedirSync();
  atualizarMinhasComunicacoes();
});

window.addEventListener('offline', () => {
  mostrarEstadoRede();
  atualizarMinhasComunicacoes();
});

// ======================================================
// 3. PEDIR SINCRONIZAÇÃO
// ======================================================

async function pedirSync() {
  if (!('serviceWorker' in navigator)) return false;

  try {
    const registo = await navigator.serviceWorker.ready;

    if (registo.sync) {
      await registo.sync.register('sincronizar-reporta');
      console.log('[app] Sincronização agendada.');
      return true;
    }

    if (registo.active) {
      registo.active.postMessage({
        tipo: 'sincronizar'
      });

      console.log('[app] Pedido de sincronização enviado.');
      return true;
    }

    return false;

  } catch (erro) {
    console.error('[app] Erro ao pedir sincronização:', erro);
    return false;
  }
}

// ======================================================
// 4. AS MINHAS COMUNICAÇÕES
// ======================================================

async function atualizarMinhasComunicacoes() {
  const lista = document.getElementById('lista-comunicacoes');

  if (!lista || typeof abrirBd !== 'function') return;

  try {
    const db = await abrirBd();

    const nomes = ['pendentes', 'minhas', 'ocorrencias'];
    const dados = {};

    await Promise.all(nomes.map(nome => {
      return new Promise((resolve, reject) => {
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
      });
    }));

    lista.replaceChildren();

    const pendentes = dados.pendentes || [];
    const minhas = dados.minhas || [];
    const ocorrencias = dados.ocorrencias || [];

    const registos = [];

    pendentes.forEach(pendente => {
      registos.push({
        tipo: 'pendente',
        id: pendente.idLocal,
        categoria: pendente.dados?.categoria || 'Comunicação',
        descricao: pendente.dados?.descricao || 'Sem descrição',
        estado: pendente.error
          ? 'Com erro: ' + pendente.error
          : 'Pendente de envio'
      });
    });

    minhas.forEach(minha => {
      const ocorrencia = minha.resposta?.ocorrencia ||
        ocorrencias.find(o =>
          o.id === minha.ocorrenciaId ||
          o.ocorrenciaId === minha.ocorrenciaId
        ) || {};

      registos.push({
        tipo: 'enviada',
        id: minha.idLocal,
        categoria: ocorrencia.categoria || 'Comunicação',
        descricao: ocorrencia.descricao || 'Ocorrência comunicada',
        estado: minha.resultado === 'criada'
          ? 'Enviada'
          : minha.resultado === 'reforcada'
            ? 'Reforço enviado'
            : minha.resultado === 'ja-comunicada'
              ? 'Já comunicada'
              : minha.resultado
      });
    });

    if (registos.length === 0) {
      const vazio = document.createElement('li');
      vazio.className = 'vazio';
      vazio.textContent = 'Ainda não existem comunicações para apresentar.';
      lista.appendChild(vazio);
      return;
    }

    registos.sort((a, b) => b.id - a.id);

    registos.forEach(registo => {
      const item = document.createElement('li');

      const titulo = document.createElement('strong');
      titulo.textContent = registo.categoria;

      const descricao = document.createElement('p');
      descricao.textContent = registo.descricao;

      const estado = document.createElement('p');
      estado.textContent = 'Estado: ' + registo.estado;

      item.append(titulo, descricao, estado);
      lista.appendChild(item);
    });

  } catch (erro) {
    console.error('[app] Erro ao atualizar comunicações:', erro);
  }
}

// ======================================================
// 5. RECEBER MENSAGENS DO SERVICE WORKER
// ======================================================

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', evento => {
    if (evento.data?.tipo === 'sincronizacao-concluida') {
      console.log(
        '[app] Sincronização concluída:',
        evento.data.resultado
      );

      document.dispatchEvent(
        new CustomEvent('reporta:sincronizado', {
          detail: evento.data.resultado
        })
      );

      atualizarMinhasComunicacoes();
    }
  });
}

// Atualizar a lista quando uma comunicação é guardada
document.addEventListener('reporta:sincronizado', () => {
  atualizarMinhasComunicacoes();
});

// ======================================================
// 6. INICIALIZAÇÃO
// ======================================================

document.addEventListener('DOMContentLoaded', () => {
  mostrarEstadoRede();
  atualizarMinhasComunicacoes();
});

// ======================================================
// 7. TEMPO DE ESPERA ENTRE TENTATIVAS
// ======================================================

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
