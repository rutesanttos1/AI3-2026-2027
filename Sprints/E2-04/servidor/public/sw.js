/*
 * Reporta — service worker
 *   - guarda a interface na Cache API (funciona sem rede);
 *   - nunca guarda respostas de /v1 (dados sempre do servidor ou da IndexedDB);
 *   - corre a sincronização no evento 'sync' (Background Sync, Chrome/Edge) ou
 *     quando a página pede por postMessage (Firefox, plano B);
 *   - avisa as páginas abertas do resultado ('sincronizacao-concluida',
 *     'sincronizacao-erro' e 'sessao-expirada').
 */
'use strict';

// Reutiliza no service worker as mesmas funções da página (IndexedDB e sincronização).
importScripts('/bd.js', '/sincronizacao.js');

// Mudar o nome sempre que mudam ficheiros da interface (cache-first):
// sem isto, os browsers continuam a servir o app.js e o estilos.css antigos.
const CACHE_INTERFACE = 'interface-v3';

// Ficheiros da interface guardados na instalação (o Leaflet vem da CDN e não é guardado).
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

// Promessa da sincronização em curso: um segundo pedido espera pela mesma.
let sincronizacaoSwEmCurso = null;

// ======================================================
// 1. INSTALAÇÃO
// ======================================================

// Instalação: guarda os ficheiros, um a um (a falha de um não impede os outros),
// e ativa logo a nova versão (skipWaiting).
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

// Ativação: apaga as caches de versões anteriores e passa a controlar as páginas abertas.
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

// Interceção dos pedidos: decide o que vem da cache e o que vai sempre à rede.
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

// Envia uma mensagem a todas as páginas abertas do Reporta.
async function notificarClientes(mensagem) {
  const clientes = await self.clients.matchAll({
    type: 'window',
    includeUncontrolled: true
  });

  for (const cliente of clientes) {
    cliente.postMessage(mensagem);
  }
}

// Corre executarSincronizacao() (sincronizacao.js) uma vez de cada vez.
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

// Background Sync (Chrome/Edge): o browser dispara 'sync' quando há rede.
// Se falhar, o erro faz o browser voltar a tentar mais tarde.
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

// Pedido de sincronização vindo da página (Firefox ou backoff da página).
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