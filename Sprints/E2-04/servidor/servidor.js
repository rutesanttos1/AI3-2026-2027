'use strict';

const express = require('express');
const path = require('node:path');
const crypto = require('node:crypto');
const mongoose = require('mongoose');

const { distanciaEmMetros } = require('./geo');
const auth = require('./auth');

const app = express();
const PORTO = Number(process.env.PORTO || 3000);
const MONGODB_URI = process.env.MONGODB_URI;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';

app.use(express.json({ limit: '500kb' }));

// =====================================================
// 1. CONFIGURAÇÕES
// =====================================================

const CATEGORIAS = [
  { id: 'buraco', nome: 'Buraco', raioMetros: 15 },
  { id: 'semaforo', nome: 'Semáforo', raioMetros: 40 },
  { id: 'iluminacao', nome: 'Iluminação', raioMetros: 20 },
  { id: 'sinalizacao', nome: 'Sinalização', raioMetros: 20 },
  { id: 'outro', nome: 'Outro', raioMetros: 10 }
];

const ESTADOS_VALIDOS = ['aberta', 'em-resolucao', 'resolvida'];

// =====================================================
// 2. MODELOS MONGOOSE
// =====================================================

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

ocorrenciaSchema.index({ categoria: 1, estado: 1 });

const fotografiaSchema = new mongoose.Schema(
  {
    ocorrenciaId: { type: String, required: true, unique: true, index: true },
    dados: { type: Buffer, required: true },
    contentType: { type: String, default: 'image/jpeg' }
  },
  { versionKey: false }
);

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

chaveIdempotenciaSchema.index({ cidadao: 1, chave: 1 }, { unique: true });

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

async function obterProximaVersao() {
  const doc = await Contador.findOneAndUpdate(
    { _id: 'versao_ocorrencias' },
    { $inc: { valor: 1 } },
    { upsert: true, new: true }
  );
  return doc.valor;
}

async function obterVersaoAtual() {
  const doc = await Contador.findById('versao_ocorrencias').lean();
  return doc ? doc.valor : 0;
}

function dadosPublicos(doc) {
  const obj = doc && typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
  delete obj._id;
  delete obj.cidadaos;
  return obj;
}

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

function responderErro(res, estado, mensagem) {
  res.set('Cache-Control', 'no-store');
  return res.status(estado).json({ erro: mensagem });
}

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
function obterCidadao(req, res) {
  const sessao = auth.lerSessao(req);
  if (sessao.estado === 'valida') {
    return sessao.conta;
  }
  if (sessao.estado === 'invalida') {
    responderErro(res, 401, 'A sessão é inválida ou expirou. É necessário entrar de novo.');
    return null;
  }

  const cidadao = req.get('X-Cidadao');
  if (!uuidValido(cidadao)) {
    responderErro(res, 401, 'Identificação do cidadão inválida ou em falta.');
    return null;
  }
  return cidadao;
}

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

function hashCorpo(body) {
  const normalizado = JSON.stringify(normalizarJSON(body || {}));
  return crypto.createHash('sha256').update(normalizado).digest('hex');
}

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

async function gravarFotografia(ocorrenciaId, bufferJPEG) {
  await Fotografia.findOneAndUpdate(
    { ocorrenciaId },
    { ocorrenciaId, dados: bufferJPEG, contentType: 'image/jpeg' },
    { upsert: true, new: true }
  );
}

// =====================================================
// 5. FUNÇÃO PURA: PROCURAR SEMELHANTES
// =====================================================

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

let simulacoes503 = Math.max(
  0,
  Number.parseInt(process.env.SIMULAR_503 || '0', 10) || 0
);
const chavesComPerdaSimulada = new Set();

async function executarPOST(req, res, operacao) {
  if (simulacoes503 > 0) {
    simulacoes503--;
    res.set('Retry-After', '2');
    return responderErro(res, 503, 'O servidor está temporariamente indisponível.');
  }

  const cidadao = obterCidadao(req, res);
  if (!cidadao) return;

  const chave = req.get('Idempotency-Key');
  if (chave !== undefined && !uuidValido(chave)) {
    return responderErro(res, 400, 'A Idempotency-Key tem de ser um UUID válido.');
  }

  const corpoHash = hashCorpo(req.body);

  if (chave) {
    const existente = await ChaveIdempotencia.findOne({ cidadao, chave }).lean();
    if (existente) {
      if (existente.corpoHash !== corpoHash) {
        return responderErro(res, 409, 'Esta chave já foi utilizada com outro corpo.');
      }
      res.set('Cache-Control', 'no-store');
      res.set('Idempotent-Replayed', 'true');
      for (const [k, v] of Object.entries(existente.headers || {})) {
        res.set(k, v);
      }
      return res.status(existente.estadoHttp).json(existente.resposta);
    }
  }

  const resultado = await operacao(cidadao);

  if (chave && resultado.estado >= 200 && resultado.estado < 300) {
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
      if (err && err.code === 11000) {
        const repetida = await ChaveIdempotencia.findOne({ cidadao, chave }).lean();
        if (repetida && repetida.corpoHash !== corpoHash) {
          return responderErro(res, 409, 'Esta chave já foi utilizada com outro corpo.');
        }
        res.set('Cache-Control', 'no-store');
        res.set('Idempotent-Replayed', 'true');
        for (const [k, v] of Object.entries(repetida?.headers || {})) {
          res.set(k, v);
        }
        return res.status(repetida?.estadoHttp || resultado.estado).json(repetida?.resposta || resultado.resposta);
      }
      throw err;
    }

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
  return res.status(resultado.estado).json(resultado.resposta);
}

// =====================================================
// 7. ROTAS /v1
// =====================================================

// Autenticação OAuth 2.0 com PKCE e sessão (etapa 4.6)
app.use('/v1', auth.router);

app.get('/v1/categorias', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  return res.json(CATEGORIAS);
});

app.get('/v1/ocorrencias/semelhantes', async (req, res) => {
  const { categoria, lat, lng } = req.query;

  if (!CATEGORIAS.some((c) => c.id === categoria)) {
    return responderErro(res, 400, 'A categoria indicada não é válida.');
  }

  if (
    typeof lat !== 'string' ||
    typeof lng !== 'string' ||
    lat.trim() === '' ||
    lng.trim() === ''
  ) {
    return responderErro(res, 400, 'A latitude ou longitude não é válida.');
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
    return responderErro(res, 400, 'A latitude ou longitude não é válida.');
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

app.get('/v1/ocorrencias', async (req, res) => {
  const bbox = req.query.bbox;
  if (typeof bbox !== 'string') {
    return responderErro(res, 400, 'É necessário indicar bbox=minLng,minLat,maxLng,maxLat.');
  }

  const valores = bbox.split(',').map(Number);
  if (valores.length !== 4 || !valores.every(Number.isFinite)) {
    return responderErro(res, 400, 'Os limites da área indicada não são válidos.');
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
    return responderErro(res, 400, 'Os limites da área indicada são inválidos.');
  }

  const encontradas = await Ocorrencia.find({
    estado: { $ne: 'resolvida' },
    'localizacao.lng': { $gte: minLng, $lte: maxLng },
    'localizacao.lat': { $gte: minLat, $lte: maxLat }
  }).lean();

  res.set('Cache-Control', 'no-store');
  return res.json(encontradas.map(dadosPublicos));
});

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
      return { estado: 400, resposta: { erro: 'A categoria indicada não é válida.' } };
    }

    if (
      typeof descricao !== 'string' ||
      descricao.trim().length < 10 ||
      descricao.trim().length > 500
    ) {
      return { estado: 400, resposta: { erro: 'A descrição deve ter entre 10 e 500 caracteres.' } };
    }

    if (!localizacaoValida(localizacao)) {
      return { estado: 400, resposta: { erro: 'A localização indicada não é válida.' } };
    }

    if (!Array.isArray(recusadas) || !recusadas.every((id) => typeof id === 'string')) {
      return { estado: 400, resposta: { erro: 'A lista de ocorrências recusadas não é válida.' } };
    }

    let bufferFoto = null;
    try {
      bufferFoto = decodificarFotografiaJPEG(fotografia);
    } catch {
      return {
        estado: 400,
        resposta: { erro: 'A fotografia deve ser JPEG e não pode ultrapassar 300 KB.' }
      };
    }

    return serializarPorCategoria(categoria, async () => {
      const candidatasBase = await Ocorrencia.find({
        categoria,
        estado: { $ne: 'resolvida' }
      }).lean();

      const semelhantes = procurarSemelhantes(candidatasBase, categoria, localizacao, recusadas);
      const semelhante = semelhantes[0];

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
          { new: true }
        );

        if (atualizada) {
          if (bufferFoto) {
            await gravarFotografia(atualizada.id, bufferFoto);
          }
          return {
            estado: 200,
            resposta: { resultado: 'reforcada', ocorrencia: dadosPublicos(atualizada) },
            headers: { Location: `/v1/ocorrencias/${atualizada.id}` }
          };
        }

        const existente = await Ocorrencia.findOne({ id: semelhante.id }).lean();
        return {
          estado: 200,
          resposta: {
            resultado: existente && (existente.cidadaos || []).includes(cidadao)
              ? 'ja-comunicada'
              : 'reforcada',
            ocorrencia: dadosPublicos(existente || semelhante)
          },
          headers: { Location: `/v1/ocorrencias/${semelhante.id}` }
        };
      }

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
        estado: 201,
        resposta: { resultado: 'criada', ocorrencia: dadosPublicos(criada) },
        headers: { Location: `/v1/ocorrencias/${criada.id}` }
      };
    });
  });
});

app.post('/v1/ocorrencias/:id/reforcos', async (req, res) => {
  return executarPOST(req, res, async (cidadao) => {
    const { comentario } = req.body || {};
    if (comentario !== undefined && (typeof comentario !== 'string' || comentario.length > 500)) {
      return { estado: 400, resposta: { erro: 'O comentário não é válido.' } };
    }

    const atual = await Ocorrencia.findOne({ id: req.params.id }).lean();
    if (!atual) {
      return { estado: 404, resposta: { erro: 'A ocorrência não foi encontrada.' } };
    }
    if (atual.estado === 'resolvida') {
      return { estado: 410, resposta: { erro: 'Não é possível reforçar uma ocorrência resolvida.' } };
    }

    if ((atual.cidadaos || []).includes(cidadao)) {
      return {
        estado: 200,
        resposta: { resultado: 'ja-comunicada', ocorrencia: dadosPublicos(atual) },
        headers: { Location: `/v1/ocorrencias/${atual.id}` }
      };
    }

    const versao = await obterProximaVersao();
    const agora = new Date().toISOString();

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
      return { estado: 404, resposta: { erro: 'A ocorrência não foi encontrada.' } };
    }
    if (depois.estado === 'resolvida') {
      return { estado: 410, resposta: { erro: 'Não é possível reforçar uma ocorrência resolvida.' } };
    }

    if (resultadoUpdate.modifiedCount === 0) {
      return {
        estado: 200,
        resposta: { resultado: 'ja-comunicada', ocorrencia: dadosPublicos(depois) },
        headers: { Location: `/v1/ocorrencias/${depois.id}` }
      };
    }

    return {
      estado: 200,
      resposta: { resultado: 'reforcada', ocorrencia: dadosPublicos(depois) },
      headers: { Location: `/v1/ocorrencias/${depois.id}` }
    };
  });
});

app.get('/v1/ocorrencias/:id/fotografia', async (req, res) => {
  const ocorrencia = await Ocorrencia.findOne({ id: req.params.id }).lean();
  if (!ocorrencia || !ocorrencia.temFotografia) {
    return responderErro(res, 404, 'A fotografia não foi encontrada.');
  }

  const foto = await Fotografia.findOne({ ocorrenciaId: req.params.id }).lean();
  if (!foto || !foto.dados) {
    return responderErro(res, 404, 'O ficheiro da fotografia não foi encontrado.');
  }

  res.set('Content-Type', foto.contentType || 'image/jpeg');
  res.set('Cache-Control', 'no-store');
  return res.send(Buffer.from(foto.dados.buffer || foto.dados));
});

app.get('/v1/ocorrencias/alteracoes', async (req, res) => {
  const cidadao = obterCidadao(req, res);
  if (!cidadao) return;

  const desde = req.query.desde;
  if (typeof desde !== 'string' || !/^\d+$/.test(desde)) {
    return responderErro(res, 400, 'O cursor desde tem de ser um inteiro igual ou superior a zero.');
  }

  const cursorPedido = Number(desde);
  if (!Number.isSafeInteger(cursorPedido)) {
    return responderErro(res, 400, 'O cursor indicado não é válido.');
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

app.patch('/v1/admin/ocorrencias/:id', async (req, res) => {
  const token = req.get('X-Admin-Token');
  if (!ADMIN_TOKEN || typeof token !== 'string' || token !== ADMIN_TOKEN) {
    return responderErro(res, 403, 'Token de administrador inválido ou em falta.');
  }

  const { estado } = req.body || {};
  if (!ESTADOS_VALIDOS.includes(estado)) {
    return responderErro(res, 400, 'O estado deve ser aberta, em-resolucao ou resolvida.');
  }

  const ocorrencia = await Ocorrencia.findOne({ id: req.params.id });
  if (!ocorrencia) {
    return responderErro(res, 404, 'A ocorrência não foi encontrada.');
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

app.use(express.static(path.join(__dirname, 'public')));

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

  if (!auth.autenticacaoConfigurada()) {
    console.warn('Aviso: OAuth não configurado (OAUTH_* e SESSAO_SEGREDO); só a identificação anónima funciona.');
  }

  app.listen(PORTO, () => {
    console.log(`Servidor Reporta disponível em http://localhost:${PORTO}`);
  });
}

if (require.main === module) {
  iniciar();
}

module.exports = { app, procurarSemelhantes };