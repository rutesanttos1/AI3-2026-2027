/*
 * Reporta — servidor da API /v1 (Express + MongoDB/Mongoose)
 *
 * Mapa deste ficheiro:
 *   1. Configurações ............ categorias, raios e estados válidos
 *   2. Modelos Mongoose ......... Ocorrencia, Fotografia, ChaveIdempotencia, Contador
 *   3. Versão e serialização .... contador atómico (cursor do pull) e fila por categoria
 *   4. Validação e fotografia ... identificação do cidadão (4.6), UUID, localização, JPEG
 *   5. procurarSemelhantes ...... função pura que decide se há ocorrência semelhante
 *   6. Idempotência ............. executarPOST: Idempotency-Key, simulações 503 e perda
 *   7. Rotas /v1 ................ categorias, semelhantes, ocorrências, reforços,
 *                                 fotografia, alterações (pull) e admin
 *   8. Estáticos e arranque ..... pasta public (PWA) e ligação ao MongoDB
 *
 * A autenticação OAuth (etapa 4.6) está em auth.js; aqui só se usa auth.router
 * (rotas /v1/auth e /v1/sessao) e auth.lerSessao() em obterCidadao().
 */
'use strict';

// Dependências permitidas: express e mongoose (jsonwebtoken só em auth.js).
// path, crypto e fetch são do próprio Node.
const express = require('express');
const path = require('node:path');
const crypto = require('node:crypto');
const mongoose = require('mongoose');

// geo.js: distância em metros entre duas coordenadas (fórmula de Haversine).
const { distanciaEmMetros } = require('./geo');
// auth.js: OAuth 2.0 com PKCE e sessão em cookie (etapa 4.6).
const auth = require('./auth');

// Variáveis de ambiente lidas do .env (node --env-file=.env servidor.js).
const app = express();
const PORTO = Number(process.env.PORTO || 3000);
const MONGODB_URI = process.env.MONGODB_URI;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';

// Lê corpos JSON até 500 KB: a fotografia (até 300 KB) chega em base64,
// que ocupa cerca de mais um terço.
app.use(express.json({ limit: '500kb' }));

// =====================================================
// 1. CONFIGURAÇÕES
// =====================================================

// Categorias aceites e raio, em metros, dentro do qual duas comunicações da
// mesma categoria são consideradas o mesmo problema (justificação no registo.md).
const CATEGORIAS = [
  { id: 'buraco', nome: 'Buraco', raioMetros: 15 },
  { id: 'semaforo', nome: 'Semáforo', raioMetros: 40 },
  { id: 'iluminacao', nome: 'Iluminação', raioMetros: 20 },
  { id: 'sinalizacao', nome: 'Sinalização', raioMetros: 20 },
  { id: 'outro', nome: 'Outro', raioMetros: 10 }
];

// Estados que o município pode atribuir (PATCH /v1/admin/ocorrencias/:id).
const ESTADOS_VALIDOS = ['aberta', 'em-resolucao', 'resolvida'];

// =====================================================
// 2. MODELOS MONGOOSE
// =====================================================

// Modelo Ocorrencia:
//   id ............ UUID público (o _id do Mongo nunca sai nas respostas)
//   comunicacoes .. contador de cidadãos distintos que comunicaram ou reforçaram
//   versao ........ número da última alteração; o pull devolve versao > cursor
//   cidadaos ...... identidades que comunicaram (UUID anónimo ou <fornecedor>:<id>);
//                   serve para não contar duas vezes e para o pull; nunca é público
const ocorrenciaSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    categoria: { type: String, required: true },
    descricao: { type: String, required: true },
    localizacao: {
      lat: { type: Number, required: true },
      lng: { type: Number, required: true },
      precisao: { type: Number, required: true }
    },
    temFotografia: { type: Boolean, default: false },
    estado: { type: String, enum: ESTADOS_VALIDOS, default: 'aberta' },
    comunicacoes: { type: Number, default: 1 },
    criadaEm: { type: String, required: true },
    atualizadaEm: { type: String, required: true },
    versao: { type: Number, required: true, index: true },
    cidadaos: { type: [String], default: [] }
  },
  { versionKey: false }
);

// Índice que acelera a procura de semelhantes (mesma categoria, não resolvidas).
ocorrenciaSchema.index({ categoria: 1, estado: 1 });

// Fotografias numa coleção à parte, para não pesarem nas listagens de ocorrências.
const fotografiaSchema = new mongoose.Schema(
  {
    ocorrenciaId: { type: String, required: true, unique: true, index: true },
    dados: { type: Buffer, required: true },
    contentType: { type: String, default: 'image/jpeg' }
  },
  { versionKey: false }
);

// Modelo ChaveIdempotencia: guarda a resposta dada a cada (cidadao, chave).
// Se o mesmo pedido chegar outra vez (resposta perdida, nova tentativa), devolve-se
// a resposta guardada em vez de repetir a escrita. 'expires' cria um índice TTL:
// o MongoDB apaga cada chave 24 h depois de criada (ver reflexão 9.3).
const chaveIdempotenciaSchema = new mongoose.Schema(
  {
    cidadao: { type: String, required: true },
    chave: { type: String, required: true },
    corpoHash: { type: String, required: true },
    estadoHttp: { type: Number, required: true },
    resposta: { type: mongoose.Schema.Types.Mixed, required: true },
    headers: { type: mongoose.Schema.Types.Mixed, default: {} },
    criadaEm: { type: Date, default: Date.now, expires: 24 * 60 * 60 }
  },
  { versionKey: false }
);

// Índice único: duas tentativas simultâneas com a mesma chave não gravam duas vezes
// (a segunda falha com o erro 11000, tratado em executarPOST).
chaveIdempotenciaSchema.index({ cidadao: 1, chave: 1 }, { unique: true });

// Contador global de versões, num documento com _id 'versao_ocorrencias'.
const contadorSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true },
    valor: { type: Number, default: 0 }
  },
  { versionKey: false }
);

const Ocorrencia = mongoose.model('Ocorrencia', ocorrenciaSchema);
const Fotografia = mongoose.model('Fotografia', fotografiaSchema);
const ChaveIdempotencia = mongoose.model('ChaveIdempotencia', chaveIdempotenciaSchema);
const Contador = mongoose.model('Contador', contadorSchema);

// =====================================================
// 3. VERSÃO ATÓMICA E SERIALIZAÇÃO
// =====================================================

// Incrementa o contador de forma atómica ($inc) e devolve o novo valor.
// Cada alteração de uma ocorrência recebe uma versão maior do que todas as anteriores.
async function obterProximaVersao() {
  const doc = await Contador.findOneAndUpdate(
    { _id: 'versao_ocorrencias' },
    { $inc: { valor: 1 } },
    { upsert: true, returnDocument: 'after' }  // devolve o contador já incrementado
  );
  return doc.valor;
}

// Versão atual, sem incrementar: é o cursor devolvido ao cliente no pull.
async function obterVersaoAtual() {
  const doc = await Contador.findById('versao_ocorrencias').lean();
  return doc ? doc.valor : 0;
}

// Prepara uma ocorrência para a resposta: retira o _id interno e a lista de
// cidadãos (dados pessoais que não devem sair do servidor).
function dadosPublicos(doc) {
  const obj = doc && typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
  delete obj._id;
  delete obj.cidadaos;
  return obj;
}

// Serialização por categoria: os pedidos POST da mesma categoria correm um de cada
// vez (procurar -> decidir -> escrever), para que dois pedidos simultâneos não criem
// duas ocorrências para o mesmo problema. Cada categoria tem uma cadeia de promessas;
// categorias diferentes continuam a correr em paralelo. (Resposta 4.2 no registo.md.)
const filasPorCategoria = new Map();

function serializarPorCategoria(categoria, tarefa) {
  const anterior = filasPorCategoria.get(categoria) || Promise.resolve();
  const seguinte = anterior.catch(() => {}).then(tarefa);
  const guardada = seguinte.finally(() => {
    if (filasPorCategoria.get(categoria) === guardada) {
      filasPorCategoria.delete(categoria);
    }
  });
  filasPorCategoria.set(categoria, guardada);
  return seguinte;
}

// =====================================================
// 4. VALIDAÇÃO E FOTOGRAFIA
// =====================================================

// Resposta de erro uniforme { erro: mensagem }, sem cache.
function responderErro(res, estado, mensagem) {
  res.set('Cache-Control', 'no-store');
  return res.status(estado).json({ erro: mensagem });  // envia o código HTTP recebido (400, 401, 404, ...) com o corpo { erro: mensagem }
}

// Verifica se o valor tem o formato de um UUID (X-Cidadao e Idempotency-Key).
function uuidValido(valor) {
  return (
    typeof valor === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(valor)
  );
}

// Ordem de identificação (etapa 4.6):
//   sessão válida -> conta (<fornecedor>:<id>)
//   sem cookie de sessão -> X-Cidadao (UUID do dispositivo)
//   sessão inválida ou expirada -> 401
// O identificador devolvido é o que se guarda em Ocorrencia.cidadaos e em
// ChaveIdempotencia.cidadao, pelo que reforços e chaves passam a contar por conta.
// Devolve o identificador do cidadão ou null (já com a resposta 401 enviada).
function obterCidadao(req, res) {
  const sessao = auth.lerSessao(req);
  if (sessao.estado === 'valida') {
    return sessao.conta;
  }
  if (sessao.estado === 'invalida') {
    responderErro(res, 401, 'A sessão é inválida ou expirou. É necessário entrar de novo.');  // 401: o cookie de sessão é inválido ou expirou -> a página pede «Entrar de novo»
    return null;
  }

  const cidadao = req.get('X-Cidadao');
  if (!uuidValido(cidadao)) {
    responderErro(res, 401, 'Identificação do cidadão inválida ou em falta.');  // 401: sem sessão e sem X-Cidadao válido -> não se sabe quem é o cidadão
    return null;
  }
  return cidadao;
}

// Valida { lat, lng, precisao } recebida no corpo do POST.
function localizacaoValida(localizacao) {
  return (
    localizacao &&
    typeof localizacao === 'object' &&
    !Array.isArray(localizacao) &&
    Number.isFinite(localizacao.lat) &&
    Number.isFinite(localizacao.lng) &&
    Number.isFinite(localizacao.precisao) &&
    localizacao.lat >= -90 &&
    localizacao.lat <= 90 &&
    localizacao.lng >= -180 &&
    localizacao.lng <= 180 &&
    localizacao.precisao >= 0
  );
}

// Ordena as chaves dos objetos, para que o hash do corpo não dependa da ordem
// dos campos (o mesmo pedido gera sempre o mesmo hash).
function normalizarJSON(valor) {
  if (Array.isArray(valor)) {
    return valor.map(normalizarJSON);
  }
  if (valor && typeof valor === 'object') {
    return Object.keys(valor)
      .sort()
      .reduce((acc, k) => {
        acc[k] = normalizarJSON(valor[k]);
        return acc;
      }, {});
  }
  return valor;
}

// SHA-256 do corpo normalizado: permite detetar a mesma Idempotency-Key usada
// com um corpo diferente (responde 409).
function hashCorpo(body) {
  const normalizado = JSON.stringify(normalizarJSON(body || {}));
  return crypto.createHash('sha256').update(normalizado).digest('hex');
}

// Converte a data URL 'data:image/jpeg;base64,...' em bytes e valida-a:
// base64 correto, no máximo 300 KB e assinatura JPEG (FF D8 FF) no início.
// Sem fotografia devolve null; inválida lança FOTOGRAFIA_INVALIDA (resposta 400).
function decodificarFotografiaJPEG(dataUrl) {
  if (dataUrl === undefined || dataUrl === null || dataUrl === '') {
    return null;
  }
  if (typeof dataUrl !== 'string') {
    throw new Error('FOTOGRAFIA_INVALIDA');
  }

  const match = dataUrl.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match) {
    throw new Error('FOTOGRAFIA_INVALIDA');
  }

  const imagem = Buffer.from(match[1], 'base64');
  if (
    imagem.length < 3 ||
    imagem.length > 300 * 1024 ||
    imagem.toString('base64') !== match[1] ||
    imagem[0] !== 0xff ||
    imagem[1] !== 0xd8 ||
    imagem[2] !== 0xff
  ) {
    throw new Error('FOTOGRAFIA_INVALIDA');
  }

  return imagem;
}

// Grava (ou substitui) a fotografia de uma ocorrência.
async function gravarFotografia(ocorrenciaId, bufferJPEG) {
  await Fotografia.findOneAndUpdate(
    { ocorrenciaId },
    { ocorrenciaId, dados: bufferJPEG, contentType: 'image/jpeg' },
    { upsert: true, returnDocument: 'after' }  // cria ou substitui e devolve o documento final
  );
}

// =====================================================
// 5. FUNÇÃO PURA: PROCURAR SEMELHANTES
// =====================================================

// Função pura (não acede à base de dados): recebe as candidatas e devolve as que
// são da mesma categoria, não estão resolvidas, não foram recusadas pelo cidadão
// ('É outra') e estão dentro do raio da categoria, ordenadas da mais próxima para
// a mais distante. É usada no GET /semelhantes e no POST /ocorrencias.
function procurarSemelhantes(candidatas, categoria, localizacao, excluir = []) {
  const catInfo = CATEGORIAS.find((c) => c.id === categoria);
  if (!catInfo) return [];

  const exclusao = new Set(Array.isArray(excluir) ? excluir : []);

  return (candidatas || [])
    .filter((o) => {
      if (!o || exclusao.has(o.id)) return false;
      if (o.categoria !== categoria) return false;
      if (o.estado === 'resolvida') return false;
      if (!o.localizacao) return false;

      const dist = distanciaEmMetros(localizacao, o.localizacao);
      return dist <= catInfo.raioMetros;
    })
    .map((o) => ({
      ...o,
      distanciaMetros: distanciaEmMetros(localizacao, o.localizacao)
    }))
    .sort((a, b) => a.distanciaMetros - b.distanciaMetros);
}

// =====================================================
// 6. SIMULAÇÃO E IDEMPOTÊNCIA COM MONGODB
// =====================================================

// Cenário (f): SIMULAR_503=n faz os primeiros n pedidos POST responderem 503.
let simulacoes503 = Math.max(
  0,
  Number.parseInt(process.env.SIMULAR_503 || '0', 10) || 0
);
// Cenário (g): com SIMULAR_PERDA_RESPOSTA=1, a primeira resposta de cada chave é
// gravada mas a ligação é cortada, como se a resposta se perdesse na rede.
const chavesComPerdaSimulada = new Set();

// Envolve todos os POST de cidadãos (criar ocorrência e reforçar):
//   1. simulação de 503 (cenário f);
//   2. identifica o cidadão (sessão, X-Cidadao ou 401);
//   3. se a Idempotency-Key já existir, devolve a resposta guardada
//      (ou 409 se o corpo for diferente);
//   4. executa a operação e, se teve sucesso, grava a chave e a resposta;
//   5. simulação de perda de resposta (cenário g).
async function executarPOST(req, res, operacao) {
  if (simulacoes503 > 0) {
    simulacoes503--;
    res.set('Retry-After', '2');
    return responderErro(res, 503, 'O servidor está temporariamente indisponível.');  // 503 Service Unavailable (simulado, cenário f): o cliente mantém a pendente e tenta depois
  }

  const cidadao = obterCidadao(req, res);
  if (!cidadao) return;

  const chave = req.get('Idempotency-Key');
  if (chave !== undefined && !uuidValido(chave)) {
    return responderErro(res, 400, 'A Idempotency-Key tem de ser um UUID válido.');  // 400 Bad Request: pedido mal feito (dados inválidos); repetir igual não adianta
  }

  // Hash do corpo, para comparar com o de uma tentativa anterior com a mesma chave.
  const corpoHash = hashCorpo(req.body);

  // Tentativa repetida: devolve exatamente a mesma resposta, com Idempotent-Replayed.
  if (chave) {
    const existente = await ChaveIdempotencia.findOne({ cidadao, chave }).lean();
    if (existente) {
      if (existente.corpoHash !== corpoHash) {
        return responderErro(res, 409, 'Esta chave já foi utilizada com outro corpo.');  // 409 Conflict: esta Idempotency-Key já foi usada com um corpo diferente
      }
      res.set('Cache-Control', 'no-store');
      res.set('Idempotent-Replayed', 'true');
      for (const [k, v] of Object.entries(existente.headers || {})) {
        res.set(k, v);
      }
      return res.status(existente.estadoHttp).json(existente.resposta);  // devolve o MESMO código (ex.: 201) e o MESMO corpo da primeira vez
    }
  }

  // Primeira vez que esta chave chega: executa a operação (criar ou reforçar).
  const resultado = await operacao(cidadao);

  // Só se guardam respostas de sucesso; um erro pode ser corrigido e repetido.
  if (chave && resultado.estado >= 200 && resultado.estado < 300) {  // códigos 2xx (200 a 299) = sucesso; só esses ficam guardados
    try {
      await ChaveIdempotencia.create({
        cidadao,
        chave,
        corpoHash,
        estadoHttp: resultado.estado,
        resposta: resultado.resposta,
        headers: resultado.headers || {}
      });
    } catch (err) {
      // Outra tentativa com a mesma chave gravou primeiro (pedidos simultâneos):
      // devolve-se a resposta dessa tentativa.
      if (err && err.code === 11000) {
        const repetida = await ChaveIdempotencia.findOne({ cidadao, chave }).lean();
        if (repetida && repetida.corpoHash !== corpoHash) {
          return responderErro(res, 409, 'Esta chave já foi utilizada com outro corpo.');  // 409 Conflict: esta Idempotency-Key já foi usada com um corpo diferente
        }
        res.set('Cache-Control', 'no-store');
        res.set('Idempotent-Replayed', 'true');
        for (const [k, v] of Object.entries(repetida?.headers || {})) {
          res.set(k, v);
        }
        return res.status(repetida?.estadoHttp || resultado.estado).json(repetida?.resposta || resultado.resposta);  // devolve o código e o corpo guardados pela tentativa que chegou primeiro
      }
      throw err;
    }

    // Cenário (g): a chave já ficou gravada; corta-se a ligação sem responder.
    const chaveInterna = `${cidadao}:${chave}`;
    if (
      process.env.SIMULAR_PERDA_RESPOSTA === '1' &&
      !chavesComPerdaSimulada.has(chaveInterna)
    ) {
      chavesComPerdaSimulada.add(chaveInterna);
      req.socket.destroy();
      return;
    }
  }

  res.set('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(resultado.headers || {})) {
    res.set(k, v);
  }
  return res.status(resultado.estado).json(resultado.resposta);  // envia o código decidido pela operação (200, 201, 400, 404, 410, ...)
}

// =====================================================
// 7. ROTAS /v1
// =====================================================

// Autenticação OAuth 2.0 com PKCE e sessão (etapa 4.6)
app.use('/v1', auth.router);

// GET /v1/categorias — lista de categorias e raios (pública).
app.get('/v1/categorias', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  return res.json(CATEGORIAS);
});

// GET /v1/ocorrencias/semelhantes?categoria=&lat=&lng= — até 5 candidatas
// mostradas no formulário antes de enviar ('É esta' / 'É outra').
app.get('/v1/ocorrencias/semelhantes', async (req, res) => {
  const { categoria, lat, lng } = req.query;

  if (!CATEGORIAS.some((c) => c.id === categoria)) {
    return responderErro(res, 400, 'A categoria indicada não é válida.');  // 400 Bad Request: pedido mal feito (dados inválidos); repetir igual não adianta
  }

  if (
    typeof lat !== 'string' ||
    typeof lng !== 'string' ||
    lat.trim() === '' ||
    lng.trim() === ''
  ) {
    return responderErro(res, 400, 'A latitude ou longitude não é válida.');  // 400 Bad Request: pedido mal feito (dados inválidos); repetir igual não adianta
  }

  const localizacao = { lat: Number(lat), lng: Number(lng) };
  if (
    !Number.isFinite(localizacao.lat) ||
    !Number.isFinite(localizacao.lng) ||
    localizacao.lat < -90 ||
    localizacao.lat > 90 ||
    localizacao.lng < -180 ||
    localizacao.lng > 180
  ) {
    return responderErro(res, 400, 'A latitude ou longitude não é válida.');  // 400 Bad Request: pedido mal feito (dados inválidos); repetir igual não adianta
  }

  const candidatasBase = await Ocorrencia.find({
    categoria,
    estado: { $ne: 'resolvida' }
  }).lean();

  const semelhantes = procurarSemelhantes(candidatasBase, categoria, localizacao);
  const candidatas = semelhantes.slice(0, 5).map((o) => ({
    ocorrencia: dadosPublicos(o),
    distancia: o.distanciaMetros
  }));

  res.set('Cache-Control', 'no-store');
  return res.json({ candidatas });
});

// GET /v1/ocorrencias?bbox=minLng,minLat,maxLng,maxLat — ocorrências não
// resolvidas dentro de um retângulo do mapa (pública).
app.get('/v1/ocorrencias', async (req, res) => {
  const bbox = req.query.bbox;
  if (typeof bbox !== 'string') {
    return responderErro(res, 400, 'É necessário indicar bbox=minLng,minLat,maxLng,maxLat.');  // 400 Bad Request: pedido mal feito (dados inválidos); repetir igual não adianta
  }

  const valores = bbox.split(',').map(Number);
  if (valores.length !== 4 || !valores.every(Number.isFinite)) {
    return responderErro(res, 400, 'Os limites da área indicada não são válidos.');  // 400 Bad Request: pedido mal feito (dados inválidos); repetir igual não adianta
  }

  const [minLng, minLat, maxLng, maxLat] = valores;
  if (
    minLng < -180 ||
    maxLng > 180 ||
    minLat < -90 ||
    maxLat > 90 ||
    minLng >= maxLng ||
    minLat >= maxLat
  ) {
    return responderErro(res, 400, 'Os limites da área indicada são inválidos.');  // 400 Bad Request: pedido mal feito (dados inválidos); repetir igual não adianta
  }

  const encontradas = await Ocorrencia.find({
    estado: { $ne: 'resolvida' },
    'localizacao.lng': { $gte: minLng, $lte: maxLng },
    'localizacao.lat': { $gte: minLat, $lte: maxLat }
  }).lean();

  res.set('Cache-Control', 'no-store');
  return res.json(encontradas.map(dadosPublicos));
});

// POST /v1/ocorrencias — comunicar uma ocorrência.
// Se houver uma semelhante dentro do raio, a comunicação é juntada a ela (reforço
// automático, 200 'reforcada'); se não, cria-se uma nova (201 'criada').
// 'recusadas' traz as candidatas a que o cidadão respondeu 'É outra'.
app.post('/v1/ocorrencias', async (req, res) => {
  return executarPOST(req, res, async (cidadao) => {
    const {
      categoria,
      descricao,
      localizacao,
      fotografia,
      recusadas = []
    } = req.body || {};

    if (!CATEGORIAS.some((c) => c.id === categoria)) {
      return { estado: 400, resposta: { erro: 'A categoria indicada não é válida.' } };  // 400 Bad Request: pedido mal feito (dados inválidos); repetir igual não adianta
    }

    if (
      typeof descricao !== 'string' ||
      descricao.trim().length < 10 ||
      descricao.trim().length > 500
    ) {
      return { estado: 400, resposta: { erro: 'A descrição deve ter entre 10 e 500 caracteres.' } };  // 400 Bad Request: pedido mal feito (dados inválidos); repetir igual não adianta
    }

    if (!localizacaoValida(localizacao)) {
      return { estado: 400, resposta: { erro: 'A localização indicada não é válida.' } };  // 400 Bad Request: pedido mal feito (dados inválidos); repetir igual não adianta
    }

    if (!Array.isArray(recusadas) || !recusadas.every((id) => typeof id === 'string')) {
      return { estado: 400, resposta: { erro: 'A lista de ocorrências recusadas não é válida.' } };  // 400 Bad Request: pedido mal feito (dados inválidos); repetir igual não adianta
    }

    let bufferFoto = null;
    try {
      bufferFoto = decodificarFotografiaJPEG(fotografia);
    } catch {
      return {
        estado: 400,  // 400: fotografia não é JPEG ou passa de 300 KB
        resposta: { erro: 'A fotografia deve ser JPEG e não pode ultrapassar 300 KB.' }
      };
    }

    // Daqui em diante, um pedido de cada vez por categoria (ver filasPorCategoria).
    return serializarPorCategoria(categoria, async () => {
      const candidatasBase = await Ocorrencia.find({
        categoria,
        estado: { $ne: 'resolvida' }
      }).lean();

      const semelhantes = procurarSemelhantes(candidatasBase, categoria, localizacao, recusadas);
      const semelhante = semelhantes[0];

      // Há semelhante: reforça-a. A condição cidadaos: { $ne: cidadao } garante que o
      // mesmo cidadão (ou a mesma conta noutro dispositivo) não conta duas vezes;
      // $inc e $addToSet acontecem na mesma operação atómica.
      if (semelhante) {
        const versao = await obterProximaVersao();
        const agora = new Date().toISOString();

        const atualizada = await Ocorrencia.findOneAndUpdate(
          { id: semelhante.id, estado: { $ne: 'resolvida' }, cidadaos: { $ne: cidadao } },
          {
            $inc: { comunicacoes: 1 },
            $addToSet: { cidadaos: cidadao },
            $set: {
              versao,
              atualizadaEm: agora,
              ...(bufferFoto ? { temFotografia: true } : {})
            }
          },
          { returnDocument: 'after' }  // devolve a ocorrência já atualizada (null se não alterou)
        );

        if (atualizada) {
          if (bufferFoto) {
            await gravarFotografia(atualizada.id, bufferFoto);
          }
          return {
            estado: 200,  // 200 OK: juntada a uma ocorrência que já existia (não se criou nada novo)
            resposta: { resultado: 'reforcada', ocorrencia: dadosPublicos(atualizada) },
            headers: { Location: `/v1/ocorrencias/${atualizada.id}` }
          };
        }

        // Nada foi alterado: este cidadão já tinha comunicado ('ja-comunicada').
        const existente = await Ocorrencia.findOne({ id: semelhante.id }).lean();
        return {
          estado: 200,  // 200 OK: o contador não subiu; em regra 'ja-comunicada' (este cidadão já tinha comunicado)
          resposta: {
            resultado: existente && (existente.cidadaos || []).includes(cidadao)
              ? 'ja-comunicada'
              : 'reforcada',
            ocorrencia: dadosPublicos(existente || semelhante)
          },
          headers: { Location: `/v1/ocorrencias/${semelhante.id}` }
        };
      }

      // Sem semelhante: cria uma ocorrência nova, com comunicacoes = 1.
      const id = crypto.randomUUID();
      const versao = await obterProximaVersao();
      const agora = new Date().toISOString();

      if (bufferFoto) {
        await gravarFotografia(id, bufferFoto);
      }

      const criada = await Ocorrencia.create({
        id,
        categoria,
        descricao: descricao.trim(),
        localizacao,
        temFotografia: Boolean(bufferFoto),
        estado: 'aberta',
        comunicacoes: 1,
        criadaEm: agora,
        atualizadaEm: agora,
        versao,
        cidadaos: [cidadao]
      });

      return {
        estado: 201,  // 201 Created: foi criada uma ocorrência nova
        resposta: { resultado: 'criada', ocorrencia: dadosPublicos(criada) },
        headers: { Location: `/v1/ocorrencias/${criada.id}` }
      };
    });
  });
});

// POST /v1/ocorrencias/:id/reforcos — 'É esta': reforça uma ocorrência concreta.
// 404 se não existe, 410 se já foi resolvida, 'ja-comunicada' se este cidadão já
// tinha comunicado; caso contrário incrementa o contador (201 'reforcada').
app.post('/v1/ocorrencias/:id/reforcos', async (req, res) => {
  return executarPOST(req, res, async (cidadao) => {
    const { comentario } = req.body || {};
    if (comentario !== undefined && (typeof comentario !== 'string' || comentario.length > 500)) {
      return { estado: 400, resposta: { erro: 'O comentário não é válido.' } };  // 400 Bad Request: pedido mal feito (dados inválidos); repetir igual não adianta
    }

    const atual = await Ocorrencia.findOne({ id: req.params.id }).lean();
    if (!atual) {
      return { estado: 404, resposta: { erro: 'A ocorrência não foi encontrada.' } };  // 404 Not Found: não existe
    }
    if (atual.estado === 'resolvida') {
      return { estado: 410, resposta: { erro: 'Não é possível reforçar uma ocorrência resolvida.' } };  // 410 Gone: a ocorrência existe, mas já foi resolvida (é definitivo; não se pode reforçar)
    }

    if ((atual.cidadaos || []).includes(cidadao)) {
      return {
        estado: 200,  // 200 OK: nada mudou ('ja-comunicada': este cidadão já tinha reforçado)
        resposta: { resultado: 'ja-comunicada', ocorrencia: dadosPublicos(atual) },
        headers: { Location: `/v1/ocorrencias/${atual.id}` }
      };
    }

    const versao = await obterProximaVersao();
    const agora = new Date().toISOString();

    // Atualização condicional e atómica: só altera se não estiver resolvida e se o
    // cidadão ainda não constar (protege contra dois reforços simultâneos).
    const resultadoUpdate = await Ocorrencia.updateOne(
      {
        id: req.params.id,
        estado: { $ne: 'resolvida' },
        cidadaos: { $ne: cidadao }
      },
      {
        $inc: { comunicacoes: 1 },
        $addToSet: { cidadaos: cidadao },
        $set: { versao, atualizadaEm: agora }
      }
    );

    const depois = await Ocorrencia.findOne({ id: req.params.id }).lean();
    if (!depois) {
      return { estado: 404, resposta: { erro: 'A ocorrência não foi encontrada.' } };  // 404 Not Found: não existe
    }
    if (depois.estado === 'resolvida') {
      return { estado: 410, resposta: { erro: 'Não é possível reforçar uma ocorrência resolvida.' } };  // 410 Gone: a ocorrência existe, mas já foi resolvida (é definitivo; não se pode reforçar)
    }

    // Nenhum documento alterado: outro pedido do mesmo cidadão chegou primeiro.
    if (resultadoUpdate.modifiedCount === 0) {
      return {
        estado: 200,  // 200 OK: nada mudou ('ja-comunicada': outro pedido do mesmo cidadão chegou primeiro)
        resposta: { resultado: 'ja-comunicada', ocorrencia: dadosPublicos(depois) },
        headers: { Location: `/v1/ocorrencias/${depois.id}` }
      };
    }

    // Reforço registado: 201, como no contrato (o contador subiu uma unidade).
    return {
      estado: 201,  // 201 Created: reforço registado (o contador subiu); igual ao contrato
      resposta: { resultado: 'reforcada', ocorrencia: dadosPublicos(depois) },
      headers: { Location: `/v1/ocorrencias/${depois.id}` }
    };
  });
});

// GET /v1/ocorrencias/:id/fotografia — devolve o JPEG (usado nas candidatas).
app.get('/v1/ocorrencias/:id/fotografia', async (req, res) => {
  const ocorrencia = await Ocorrencia.findOne({ id: req.params.id }).lean();
  if (!ocorrencia || !ocorrencia.temFotografia) {
    return responderErro(res, 404, 'A fotografia não foi encontrada.');  // 404: a ocorrência não existe ou não tem fotografia
  }

  const foto = await Fotografia.findOne({ ocorrenciaId: req.params.id }).lean();
  if (!foto || !foto.dados) {
    return responderErro(res, 404, 'O ficheiro da fotografia não foi encontrado.');  // 404: a ocorrência diz ter fotografia, mas o ficheiro não está na base de dados
  }

  res.set('Content-Type', foto.contentType || 'image/jpeg');
  res.set('Cache-Control', 'no-store');
  return res.send(Buffer.from(foto.dados.buffer || foto.dados));
});

// GET /v1/ocorrencias/alteracoes?desde=<cursor> — pull.
// Devolve as ocorrências deste cidadão com versao > cursor e o novo cursor.
// Com sessão, o cidadão é a conta (github:<id>), por isso recebe as ocorrências
// que comunicou ou reforçou em qualquer dispositivo (etapa 4.6).
app.get('/v1/ocorrencias/alteracoes', async (req, res) => {
  const cidadao = obterCidadao(req, res);
  if (!cidadao) return;

  const desde = req.query.desde;
  if (typeof desde !== 'string' || !/^\d+$/.test(desde)) {
    return responderErro(res, 400, 'O cursor desde tem de ser um inteiro igual ou superior a zero.');  // 400 Bad Request: pedido mal feito (dados inválidos); repetir igual não adianta
  }

  const cursorPedido = Number(desde);
  if (!Number.isSafeInteger(cursorPedido)) {
    return responderErro(res, 400, 'O cursor indicado não é válido.');  // 400 Bad Request: pedido mal feito (dados inválidos); repetir igual não adianta
  }

  const [alteracoesDocs, cursorAtual] = await Promise.all([
    Ocorrencia.find({
      cidadaos: cidadao,
      versao: { $gt: cursorPedido }
    })
      .sort({ versao: 1 })
      .lean(),
    obterVersaoAtual()
  ]);

  res.set('Cache-Control', 'no-store');
  return res.json({
    alteracoes: alteracoesDocs.map(dadosPublicos),
    cursor: cursorAtual
  });
});

// PATCH /v1/admin/ocorrencias/:id — o município muda o estado (X-Admin-Token).
// Cada mudança recebe uma nova versão, para chegar aos cidadãos pelo pull.
app.patch('/v1/admin/ocorrencias/:id', async (req, res) => {
  const token = req.get('X-Admin-Token');
  if (!ADMIN_TOKEN || typeof token !== 'string' || token !== ADMIN_TOKEN) {
    return responderErro(res, 403, 'Token de administrador inválido ou em falta.');  // 403 Forbidden: sabe-se quem é, mas não tem permissão (só o município)
  }

  const { estado } = req.body || {};
  if (!ESTADOS_VALIDOS.includes(estado)) {
    return responderErro(res, 400, 'O estado deve ser aberta, em-resolucao ou resolvida.');  // 400 Bad Request: pedido mal feito (dados inválidos); repetir igual não adianta
  }

  const ocorrencia = await Ocorrencia.findOne({ id: req.params.id });
  if (!ocorrencia) {
    return responderErro(res, 404, 'A ocorrência não foi encontrada.');  // 404 Not Found: não existe
  }

  if (ocorrencia.estado !== estado) {
    ocorrencia.estado = estado;
    ocorrencia.versao = await obterProximaVersao();
    ocorrencia.atualizadaEm = new Date().toISOString();
    await ocorrencia.save();
  }

  res.set('Cache-Control', 'no-store');
  return res.json(dadosPublicos(ocorrencia));
});

// =====================================================
// 8. FICHEIROS ESTÁTICOS E ARRANQUE
// =====================================================

// Ficheiros da PWA (index.html, app.js, sw.js, ...) servidos da pasta public.
app.use(express.static(path.join(__dirname, 'public')));

// Tratamento de erros (fica no fim, depois de todas as rotas).
// Sem isto, o Express responde com uma página HTML que mostra detalhes internos do
// servidor. Assim, todos os erros saem em JSON { erro }, como no contrato.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.type === 'entity.parse.failed') {
    return responderErro(res, 400, 'O corpo do pedido não é JSON válido.');  // 400: JSON mal formado (por exemplo, falta uma vírgula ou um valor)
  }
  if (err.type === 'entity.too.large') {
    return responderErro(res, 400, 'O corpo do pedido é demasiado grande.');  // 400: corpo acima de 500 KB (a fotografia não pode passar de 300 KB)
  }
  console.error('Erro inesperado:', err);
  return responderErro(res, 500, 'Erro interno do servidor.');  // 500: erro inesperado (por exemplo, MongoDB em baixo); os detalhes só aparecem no terminal
});

// Arranque: liga ao MongoDB (MONGODB_URI) e só depois começa a aceitar pedidos.
async function iniciar() {
  if (!MONGODB_URI) {
    console.error('Erro: a variável de ambiente MONGODB_URI não está definida.');
    process.exit(1);
  }

  try {
    await mongoose.connect(MONGODB_URI);
  } catch (err) {
    console.error('Erro ao ligar ao MongoDB:', err.message);
    process.exit(1);
  }

  // Sem as variáveis de OAuth o servidor funciona na mesma, só com X-Cidadao.
  if (!auth.autenticacaoConfigurada()) {
    console.warn('Aviso: OAuth não configurado (OAUTH_* e SESSAO_SEGREDO); só a identificação anónima funciona.');
  }

  app.listen(PORTO, () => {
    console.log(`Servidor Reporta disponível em http://localhost:${PORTO}`);
  });
}

// Só arranca quando executado diretamente (permite importar app em testes).
if (require.main === module) {
  iniciar();
}

module.exports = { app, procurarSemelhantes };