'use strict';

importScripts('/bd.js', '/sincronizacao.js');

const CACHE_INTERFACE = 'interface-v2';

const FICHEIROS_CACHE = [
  '/',
  '/index.html',
  '/estilos.css',
  '/app.js',
  '/formulario.js',
  '/bd.js',
  '/sincronizacao.js',
  '/manifest.webmanifest',
  '/icones/icone-192.png',
  '/icones/icone-512.png'
];

let sincronizacaoSwEmCurso = null;

// ======================================================
// 1. INSTALAÇÃO
// ======================================================

self.addEventListener('install', (evento) => {
  evento.waitUntil(
    caches.open(CACHE_INTERFACE)
      .then(async (cache) => {
        for (const ficheiro of FICHEIROS_CACHE) {
          try {
            await cache.add(ficheiro);
          } catch (erro) {
            console.warn('[sw] Falha ao colocar em cache:', ficheiro, erro);
          }
        }
      })
      .then(() => self.skipWaiting())
  );
});

// ======================================================
// 2. ATIVAÇÃO
// ======================================================

self.addEventListener('activate', (evento) => {
  evento.waitUntil(
    caches.keys()
      .then((chaves) =>
        Promise.all(
          chaves
            .filter((chave) => chave !== CACHE_INTERFACE)
            .map((chave) => caches.delete(chave))
        )
      )
      .then(() => self.clients.claim())
  );
});

// ======================================================
// 3. INTERCEÇÃO DOS PEDIDOS
// ======================================================

self.addEventListener('fetch', (evento) => {
  const pedido = evento.request;
  const url = new URL(pedido.url);

  // API: nunca passa pela Cache API
  if (url.pathname.startsWith('/v1/')) {
    return;
  }

  // Mosaicos do mapa: network-only
  if (
    url.hostname.includes('tile.openstreetmap.org') ||
    url.pathname.includes('/tiles/')
  ) {
    return;
  }

  // Apenas GET da mesma origem
  if (
    pedido.method !== 'GET' ||
    url.origin !== self.location.origin
  ) {
    return;
  }

  // Interface: cache-first (a navegação para /?entrada=ok usa a página em cache)
  evento.respondWith(
    caches.match(pedido, { ignoreSearch: pedido.mode === 'navigate' })
      .then((resposta) => resposta || fetch(pedido))
  );
});

// ======================================================
// 4. COORDENAÇÃO E NOTIFICAÇÃO DE SINCRONIZAÇÃO
// ======================================================

async function notificarClientes(mensagem) {
  const clientes = await self.clients.matchAll({
    type: 'window',
    includeUncontrolled: true
  });

  for (const cliente of clientes) {
    cliente.postMessage(mensagem);
  }
}

async function correrSincronizacaoSegura() {
  if (sincronizacaoSwEmCurso) {
    return sincronizacaoSwEmCurso;
  }

  sincronizacaoSwEmCurso = (async () => {
    // Sincroniza a identidade anónima e, se houver sessão, a conta.
    const resumo = await executarSincronizacao();

    // Com 401 (ou pendentes de uma conta sem sessão), o SW pára sem erro e
    // sem apagar pendentes, e avisa as páginas abertas.
    if (resumo.sessaoExpirada) {
      await notificarClientes({ tipo: 'sessao-expirada' });
    }

    await notificarClientes({
      tipo: 'sincronizacao-concluida',
      resultado: resumo
    });
    return resumo;
  })();

  try {
    return await sincronizacaoSwEmCurso;
  } finally {
    sincronizacaoSwEmCurso = null;
  }
}

// ======================================================
// 5. EVENTOS SYNC E MESSAGE
// ======================================================

self.addEventListener('sync', (evento) => {
  if (evento.tag === 'sincronizar-reporta') {
    evento.waitUntil(
      correrSincronizacaoSegura().catch(async (erro) => {
        await notificarClientes({
          tipo: 'sincronizacao-erro',
          erro: erro?.message || 'Falha na sincronização'
        });
        throw erro;
      })
    );
  }
});

self.addEventListener('message', (evento) => {
  if (evento.data?.tipo === 'sincronizar') {
    evento.waitUntil(
      correrSincronizacaoSegura().catch(async (erro) => {
        await notificarClientes({
          tipo: 'sincronizacao-erro',
          erro: erro?.message || 'Falha na sincronização'
        });
      })
    );
  }
});