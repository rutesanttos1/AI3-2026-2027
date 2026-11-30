
'use strict';

const CACHE_INTERFACE = 'reporta-interface-v2';

const FICHEIROS_CACHE = [
  '/',
  '/index.html',
  '/estilos.css',
  '/app.js',
  '/formulario.js',
  '/bd.js',
  '/sincronizacao.js',
  '/manifest.webmanifest'
];

// ======================================================
// 1. INSTALAÇÃO
// ======================================================

self.addEventListener('install', (evento) => {
  evento.waitUntil(
    caches.open(CACHE_INTERFACE)
      .then(cache => cache.addAll(FICHEIROS_CACHE))
      .then(() => self.skipWaiting())
  );
});

// ======================================================
// 2. ATIVAÇÃO
// ======================================================

self.addEventListener('activate', (evento) => {
  evento.waitUntil(
    caches.keys()
      .then(chaves => Promise.all(
        chaves
          .filter(chave => chave !== CACHE_INTERFACE)
          .map(chave => caches.delete(chave))
      ))
      .then(() => self.clients.claim())
  );
});

// ======================================================
// 3. INTERCEÇÃO DOS PEDIDOS
// ======================================================

self.addEventListener('fetch', (evento) => {
  const pedido = evento.request;
  const url = new URL(pedido.url);

  // API: nunca guardar respostas na Cache API
  if (url.pathname.startsWith('/v1/')) {
    return;
  }

  // Mapa: pedidos sempre pela rede
  if (
    url.hostname.includes('tile.openstreetmap.org') ||
    url.pathname.includes('/tiles/')
  ) {
    return;
  }

  // Apenas pedidos GET da mesma origem
  if (
    pedido.method !== 'GET' ||
    url.origin !== self.location.origin
  ) {
    return;
  }

  // Interface: estratégia Cache First
  evento.respondWith(
    caches.match(pedido)
      .then(resposta => {
        if (resposta) return resposta;

        return fetch(pedido);
      })
  );
});

// ======================================================
// 4. SINCRONIZAÇÃO EM SEGUNDO PLANO
// ======================================================

self.addEventListener('sync', (evento) => {
  if (evento.tag === 'sincronizar-reporta') {
    evento.waitUntil(sincronizar());
  }
});

// ======================================================
// 5. EXECUTAR SINCRONIZAÇÃO
// ======================================================

async function sincronizar() {
  const clientes = await self.clients.matchAll({
    type: 'window',
    includeUncontrolled: true
  });

  // Obter o cidadão guardado na base de dados
  const bd = await abrirBd();
  const transacao = bd.transaction('meta', 'readonly');

  const pedido = transacao.objectStore('meta').get('cidadao');

  const cidadao = await new Promise((resolve, reject) => {
    pedido.onsuccess = () => resolve(
      pedido.result ? pedido.result.valor : null
    );

    pedido.onerror = () => reject(pedido.error);
  });

  if (!cidadao) return;

  try {
    const resultado = await executarSincronizacao(cidadao);

    // Avisar as páginas abertas
    for (const cliente of clientes) {
      cliente.postMessage({
        tipo: 'sincronizacao-concluida',
        resultado
      });
    }

  } catch (erro) {
    console.error('Erro na sincronização:', erro);
  }
}

// ======================================================
// 6. CARREGAR OS FICHEIROS PARTILHADOS
// ======================================================

importScripts('/bd.js', '/sincronizacao.js');

// ======================================================
// 7. RECEBER MENSAGENS DA PÁGINA
// ======================================================

self.addEventListener('message', (evento) => {
  if (evento.data?.tipo === 'sincronizar') {
    evento.waitUntil?.(sincronizar());
  }
});
