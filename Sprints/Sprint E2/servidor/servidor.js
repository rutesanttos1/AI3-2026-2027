const express = require("express");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const { distanciaEmMetros } = require("./geo");

const app = express();
const PORTO = process.env.PORTO || 3000;

app.use(express.json({ limit: "500kb" }));

// =====================================================
// 1. CONFIGURAÇÕES
// =====================================================

const CATEGORIAS = [
  { id: "buraco", nome: "Buraco", raioMetros: 15 },
  { id: "semaforo", nome: "Semáforo", raioMetros: 40 },
  { id: "iluminacao", nome: "Iluminação", raioMetros: 20 },
  { id: "sinalizacao", nome: "Sinalização", raioMetros: 20 },
  { id: "outro", nome: "Outro", raioMetros: 10 }
];

const FICHEIRO_DADOS = path.join(__dirname, "ocorrencias.json");
const PASTA_FOTOGRAFIAS = path.join(__dirname, "fotografias");

if (!fs.existsSync(PASTA_FOTOGRAFIAS)) {
  fs.mkdirSync(PASTA_FOTOGRAFIAS, { recursive: true });
}

const ESTADOS_VALIDOS = [
  "aberta",
  "em-resolucao",
  "resolvida"
];

const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "";

let ocorrencias = new Map();

if (fs.existsSync(FICHEIRO_DADOS)) {
  const dados = JSON.parse(
    fs.readFileSync(FICHEIRO_DADOS, "utf8")
  );

  ocorrencias = new Map(
    dados.map((o) => [o.id, o])
  );
}

// =====================================================
// 2. VERSÕES E PERSISTÊNCIA
// =====================================================

let contadorVersao = Math.max(
  0,
  ...Array.from(ocorrencias.values()).map(
    (o) => o.versao || 0
  )
);

function novaVersao(ocorrencia) {
  contadorVersao++;
  ocorrencia.versao = contadorVersao;
  ocorrencia.atualizadaEm = new Date().toISOString();
}

function guardarOcorrencias() {
  fs.writeFileSync(
    FICHEIRO_DADOS,
    JSON.stringify(
      Array.from(ocorrencias.values()),
      null,
      2
    ),
    "utf8"
  );
}

function dadosPublicos(ocorrencia) {
  const { cidadaos, ...dados } = ocorrencia;
  return dados;
}

// =====================================================
// 3. FUNÇÕES AUXILIARES
// =====================================================

function responderErro(res, estado, codigo, mensagem) {
  res.set("Cache-Control", "no-store");

  return res.status(estado).json({
    erro: mensagem
  });
}

function uuidValido(valor) {
  return typeof valor === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(valor);
}

function obterCidadao(req, res) {
  const cidadao = req.get("X-Cidadao");

  if (!uuidValido(cidadao)) {
    responderErro(
      res,
      401,
      "CIDADAO_INVALIDO",
      "Identificação do cidadão inválida ou em falta."
    );

    return null;
  }

  return cidadao;
}

function localizacaoValida(localizacao) {
  return localizacao &&
    typeof localizacao === "object" &&
    !Array.isArray(localizacao) &&
    Number.isFinite(localizacao.lat) &&
    Number.isFinite(localizacao.lng) &&
    Number.isFinite(localizacao.precisao) &&
    localizacao.lat >= -90 &&
    localizacao.lat <= 90 &&
    localizacao.lng >= -180 &&
    localizacao.lng <= 180 &&
    localizacao.precisao >= 0;
}

// Serialização com propriedades ordenadas para comparar corpos
function normalizarJSON(valor) {
  if (Array.isArray(valor)) {
    return valor.map(normalizarJSON);
  }

  if (valor && typeof valor === "object") {
    return Object.keys(valor)
      .sort()
      .reduce((resultado, chave) => {
        resultado[chave] = normalizarJSON(valor[chave]);
        return resultado;
      }, {});
  }

  return valor;
}

function corpoNormalizado(body) {
  return JSON.stringify(normalizarJSON(body || {}));
}

// =====================================================
// 4. FOTOGRAFIAS
// =====================================================

function guardarFotografia(dataUrl, idOcorrencia) {
  if (
    dataUrl === undefined ||
    dataUrl === null ||
    dataUrl === ""
  ) {
    return false;
  }

  if (typeof dataUrl !== "string") {
    throw new Error("FOTOGRAFIA_INVALIDA");
  }

  const correspondencia = dataUrl.match(
    /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/
  );

  if (!correspondencia) {
    throw new Error("FOTOGRAFIA_INVALIDA");
  }

  const imagem = Buffer.from(correspondencia[1], "base64");

  if (
    imagem.length < 3 ||
    imagem.length > 300 * 1024 ||
    imagem.toString("base64") !== correspondencia[1] ||
    imagem[0] !== 0xFF ||
    imagem[1] !== 0xD8 ||
    imagem[2] !== 0xFF
  ) {
    throw new Error("FOTOGRAFIA_INVALIDA");
  }

  const caminho = path.join(
    PASTA_FOTOGRAFIAS,
    `${idOcorrencia}.jpg`
  );

  fs.writeFileSync(caminho, imagem);

  return true;
}

// =====================================================
// 5. DETEÇÃO DE OCORRÊNCIAS SEMELHANTES
// =====================================================

function procurarSemelhantes(
  categoria,
  localizacao,
  excluir = []
) {
  const categoriaInfo = CATEGORIAS.find(
    (item) => item.id === categoria
  );

  if (!categoriaInfo) return [];

  return Array.from(ocorrencias.values())
    .filter((ocorrencia) => {
      if (excluir.includes(ocorrencia.id)) return false;
      if (ocorrencia.categoria !== categoria) return false;
      if (ocorrencia.estado === "resolvida") return false;
      if (!ocorrencia.localizacao) return false;

      const distancia = distanciaEmMetros(
        localizacao,
        ocorrencia.localizacao
      );

      return distancia <= categoriaInfo.raioMetros;
    })
    .map((ocorrencia) => ({
      ...ocorrencia,
      distanciaMetros: distanciaEmMetros(
        localizacao,
        ocorrencia.localizacao
      )
    }))
    .sort(
      (a, b) => a.distanciaMetros - b.distanciaMetros
    );
}

// =====================================================
// 6. IDEMPOTÊNCIA E SIMULAÇÃO DE FALHAS
// =====================================================

// Chaves guardadas durante 24 horas
const chavesIdempotencia = new Map();
const chavesComPerdaSimulada = new Set();

let simulacoes503 = Math.max(
  0,
  Number.parseInt(process.env.SIMULAR_503 || "0", 10) || 0
);

function limparChavesExpiradas() {
  const agora = Date.now();

  for (const [chave, dados] of chavesIdempotencia) {
    if (dados.expiraEm <= agora) {
      chavesIdempotencia.delete(chave);
    }
  }
}

function executarPOST(req, res, operacao) {
  // Simular erros 503 sem produzir efeitos
  if (simulacoes503 > 0) {
    simulacoes503--;

    res.set("Retry-After", "2");

    return responderErro(
      res,
      503,
      "SERVIDOR_INDISPONIVEL",
      "O servidor está temporariamente indisponível."
    );
  }

  const cidadao = obterCidadao(req, res);

  if (!cidadao) return;

  const chave = req.get("Idempotency-Key");

  if (chave !== undefined && !uuidValido(chave)) {
    return responderErro(
      res,
      400,
      "CHAVE_INVALIDA",
      "A Idempotency-Key tem de ser um UUID válido."
    );
  }

  limparChavesExpiradas();

  const chaveInterna = chave
    ? `${cidadao}:${chave}`
    : null;

  const corpo = corpoNormalizado(req.body);

  // Verificar se a chave já foi utilizada
  if (chaveInterna && chavesIdempotencia.has(chaveInterna)) {
    const anterior = chavesIdempotencia.get(chaveInterna);

    if (anterior.corpo !== corpo) {
      return responderErro(
        res,
        409,
        "CHAVE_REUTILIZADA",
        "Esta chave já foi utilizada com outro corpo."
      );
    }

    res.set("Idempotent-Replayed", "true");

    for (const [nome, valor] of Object.entries(anterior.headers)) {
      res.set(nome, valor);
    }

    return res.status(anterior.estado).json(anterior.resposta);
  }

  // Executar operação
  const resultado = operacao(cidadao);

  // Guardar apenas respostas bem-sucedidas
  if (
    chaveInterna &&
    resultado.estado >= 200 &&
    resultado.estado < 300
  ) {
    const dadosGuardados = {
      corpo,
      estado: resultado.estado,
      resposta: resultado.resposta,
      headers: resultado.headers || {},
      expiraEm: Date.now() + 24 * 60 * 60 * 1000
    };

    chavesIdempotencia.set(
      chaveInterna,
      dadosGuardados
    );

    // Simular perda da primeira resposta com sucesso
    if (
      process.env.SIMULAR_PERDA_RESPOSTA === "1" &&
      !chavesComPerdaSimulada.has(chaveInterna)
    ) {
      chavesComPerdaSimulada.add(chaveInterna);
      req.socket.destroy();
      return;
    }
  }

  for (const [nome, valor] of Object.entries(resultado.headers || {})) {
    res.set(nome, valor);
  }

  return res.status(resultado.estado).json(resultado.resposta);
}

function resultado(estado, resposta, headers = {}) {
  const cabecalhos = {
    "Cache-Control": "no-store",
    ...headers
  };

  if (estado >= 400) {
    return {
      estado,
      resposta: {
        erro: resposta?.mensagem || resposta?.erro || "Pedido inválido."
      },
      headers: cabecalhos
    };
  }

  return {
    estado,
    resposta,
    headers: cabecalhos
  };
}

// =====================================================
// 7. GET /v1/categorias
// =====================================================

app.get("/v1/categorias", (req, res) => {
  res.set("Cache-Control", "no-store");
  return res.json(CATEGORIAS);
});

// =====================================================
// 8. GET /v1/ocorrencias/semelhantes
// =====================================================

app.get("/v1/ocorrencias/semelhantes", (req, res) => {
  const { categoria, lat, lng } = req.query;

  const categoriaExiste = CATEGORIAS.some(
    (item) => item.id === categoria
  );

  if (!categoriaExiste) {
    return responderErro(
      res,
      400,
      "CATEGORIA_INVALIDA",
      "A categoria indicada não é válida."
    );
  }

  if (
    typeof lat !== "string" ||
    typeof lng !== "string" ||
    lat.trim() === "" ||
    lng.trim() === ""
  ) {
    return responderErro(
      res,
      400,
      "LOCALIZACAO_INVALIDA",
      "A latitude ou longitude não é válida."
    );
  }

  const localizacao = {
    lat: Number(lat),
    lng: Number(lng)
  };

  if (
    !Number.isFinite(localizacao.lat) ||
    !Number.isFinite(localizacao.lng) ||
    localizacao.lat < -90 ||
    localizacao.lat > 90 ||
    localizacao.lng < -180 ||
    localizacao.lng > 180
  ) {
    return responderErro(
      res,
      400,
      "LOCALIZACAO_INVALIDA",
      "A latitude ou longitude não é válida."
    );
  }

  const semelhantes = procurarSemelhantes(
    categoria,
    localizacao
  );

  const candidatas = semelhantes.slice(0, 5).map((o) => ({
    ocorrencia: dadosPublicos(o),
    distancia: o.distanciaMetros
  }));

  res.set("Cache-Control", "no-store");

  return res.json({ candidatas });
});

// =====================================================
// 9. GET /v1/ocorrencias?bbox=
// Formato: minLng,minLat,maxLng,maxLat
// =====================================================

app.get("/v1/ocorrencias", (req, res) => {
  const bbox = req.query.bbox;

  if (typeof bbox !== "string") {
    return responderErro(
      res,
      400,
      "BBOX_INVALIDA",
      "É necessário indicar bbox=minLng,minLat,maxLng,maxLat."
    );
  }

  const valores = bbox.split(",").map(Number);

  if (
    valores.length !== 4 ||
    !valores.every(Number.isFinite)
  ) {
    return responderErro(
      res,
      400,
      "BBOX_INVALIDA",
      "Os limites da área indicada não são válidos."
    );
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
    return responderErro(
      res,
      400,
      "BBOX_INVALIDA",
      "Os limites da área indicada são inválidos."
    );
  }

  const encontradas = Array.from(ocorrencias.values())
    .filter((o) => {
      if (o.estado === "resolvida") return false;
      if (!o.localizacao) return false;

      return (
        o.localizacao.lng >= minLng &&
        o.localizacao.lng <= maxLng &&
        o.localizacao.lat >= minLat &&
        o.localizacao.lat <= maxLat
      );
    })
    .map(dadosPublicos);

  res.set("Cache-Control", "no-store");

  return res.json(encontradas);
});

// =====================================================
// 10. POST /v1/ocorrencias
// =====================================================

app.post("/v1/ocorrencias", (req, res) => {
  return executarPOST(req, res, (cidadao) => {
    const {
      categoria,
      descricao,
      localizacao,
      fotografia,
      recusadas = []
    } = req.body || {};

    if (!CATEGORIAS.some((c) => c.id === categoria)) {
      return resultado(400, {
        codigo: "CATEGORIA_INVALIDA",
        mensagem: "A categoria indicada não é válida."
      });
    }

    if (
      typeof descricao !== "string" ||
      descricao.trim().length < 10 ||
      descricao.trim().length > 500
    ) {
      return resultado(400, {
        codigo: "DESCRICAO_INVALIDA",
        mensagem: "A descrição deve ter entre 10 e 500 caracteres."
      });
    }

    if (!localizacaoValida(localizacao)) {
      return resultado(400, {
        codigo: "LOCALIZACAO_INVALIDA",
        mensagem: "A localização indicada não é válida."
      });
    }

    if (
      !Array.isArray(recusadas) ||
      !recusadas.every((id) => typeof id === "string")
    ) {
      return resultado(400, {
        codigo: "RECUSADAS_INVALIDAS",
        mensagem: "A lista de ocorrências recusadas não é válida."
      });
    }

    // Procurar semelhante sem await antes da escrita
    const semelhantes = procurarSemelhantes(
      categoria,
      localizacao,
      recusadas
    );

    const semelhante = semelhantes[0];

    // Reforçar ocorrência existente
    if (semelhante) {
      const ocorrencia = ocorrencias.get(semelhante.id);

      ocorrencia.cidadaos ||= [];

      if (ocorrencia.cidadaos.includes(cidadao)) {
        return resultado(
          200,
          {
            resultado: "ja-comunicada",
            ocorrencia: dadosPublicos(ocorrencia)
          },
          {
            Location: `/v1/ocorrencias/${ocorrencia.id}`
          }
        );
      }

      try {
        if (fotografia) {
          guardarFotografia(fotografia, ocorrencia.id);
          ocorrencia.temFotografia = true;
        }
      } catch {
        return resultado(400, {
          codigo: "FOTOGRAFIA_INVALIDA",
          mensagem: "A fotografia deve ser JPEG e não pode ultrapassar 300 KB."
        });
      }

      ocorrencia.cidadaos.push(cidadao);
      ocorrencia.comunicacoes++;

      novaVersao(ocorrencia);
      guardarOcorrencias();

      return resultado(
        200,
        {
          resultado: "reforcada",
          ocorrencia: dadosPublicos(ocorrencia)
        },
        {
          Location: `/v1/ocorrencias/${ocorrencia.id}`
        }
      );
    }

    // Criar nova ocorrência
    const agora = new Date().toISOString();

    const novaOcorrencia = {
      id: crypto.randomUUID(),
      categoria,
      descricao: descricao.trim(),
      localizacao,
      temFotografia: false,
      estado: "aberta",
      comunicacoes: 1,
      criadaEm: agora,
      atualizadaEm: agora,
      versao: 0,
      cidadaos: [cidadao]
    };

    try {
      novaOcorrencia.temFotografia = guardarFotografia(
        fotografia,
        novaOcorrencia.id
      );
    } catch {
      return resultado(400, {
        codigo: "FOTOGRAFIA_INVALIDA",
        mensagem: "A fotografia deve ser JPEG e não pode ultrapassar 300 KB."
      });
    }

    novaVersao(novaOcorrencia);

    ocorrencias.set(novaOcorrencia.id, novaOcorrencia);
    guardarOcorrencias();

    return resultado(
      201,
      {
        resultado: "criada",
        ocorrencia: dadosPublicos(novaOcorrencia)
      },
      {
        Location: `/v1/ocorrencias/${novaOcorrencia.id}`
      }
    );
  });
});

// =====================================================
// 11. POST /v1/ocorrencias/:id/reforcos
// =====================================================

app.post("/v1/ocorrencias/:id/reforcos", (req, res) => {
  return executarPOST(req, res, (cidadao) => {
    const ocorrencia = ocorrencias.get(req.params.id);

    if (!ocorrencia) {
      return resultado(404, {
        codigo: "OCORRENCIA_NAO_ENCONTRADA",
        mensagem: "A ocorrência não foi encontrada."
      });
    }

    if (ocorrencia.estado === "resolvida") {
      return resultado(410, {
        codigo: "OCORRENCIA_RESOLVIDA",
        mensagem: "Não é possível reforçar uma ocorrência resolvida."
      });
    }

    const { comentario } = req.body || {};

    if (
      comentario !== undefined &&
      (
        typeof comentario !== "string" ||
        comentario.length > 500
      )
    ) {
      return resultado(400, {
        codigo: "COMENTARIO_INVALIDO",
        mensagem: "O comentário não é válido."
      });
    }

    ocorrencia.cidadaos ||= [];

    if (ocorrencia.cidadaos.includes(cidadao)) {
      return resultado(
        200,
        {
          resultado: "ja-comunicada",
          ocorrencia: dadosPublicos(ocorrencia)
        },
        {
          Location: `/v1/ocorrencias/${ocorrencia.id}`
        }
      );
    }

    ocorrencia.cidadaos.push(cidadao);
    ocorrencia.comunicacoes++;

    novaVersao(ocorrencia);
    guardarOcorrencias();

    return resultado(
      201,
      {
        resultado: "reforcada",
        ocorrencia: dadosPublicos(ocorrencia)
      },
      {
        Location: `/v1/ocorrencias/${ocorrencia.id}`
      }
    );
  });
});

// =====================================================
// 12. GET /v1/ocorrencias/:id/fotografia
// =====================================================

app.get(
  "/v1/ocorrencias/:id/fotografia",
  (req, res) => {
    const ocorrencia = ocorrencias.get(req.params.id);

    if (!ocorrencia || !ocorrencia.temFotografia) {
      return responderErro(
        res,
        404,
        "FOTOGRAFIA_NAO_ENCONTRADA",
        "A fotografia não foi encontrada."
      );
    }

    const caminho = path.join(
      PASTA_FOTOGRAFIAS,
      `${ocorrencia.id}.jpg`
    );

    if (!fs.existsSync(caminho)) {
      return responderErro(
        res,
        404,
        "FOTOGRAFIA_NAO_ENCONTRADA",
        "O ficheiro da fotografia não foi encontrado."
      );
    }

    res.set("Content-Type", "image/jpeg");
    res.set("Cache-Control", "no-store");

    return res.sendFile(caminho);
  }
);

// =====================================================
// 13. GET /v1/ocorrencias/alteracoes?desde=
// =====================================================

app.get("/v1/ocorrencias/alteracoes", (req, res) => {
  const cidadao = obterCidadao(req, res);

  if (!cidadao) return;

  const desde = req.query.desde;

  if (
    typeof desde !== "string" ||
    !/^\d+$/.test(desde)
  ) {
    return responderErro(
      res,
      400,
      "CURSOR_INVALIDO",
      "O cursor desde tem de ser um inteiro igual ou superior a zero."
    );
  }

  const cursorPedido = Number(desde);

  if (!Number.isSafeInteger(cursorPedido)) {
    return responderErro(
      res,
      400,
      "CURSOR_INVALIDO",
      "O cursor indicado não é válido."
    );
  }

  const alteracoes = Array.from(ocorrencias.values())
    .filter((o) => {
      return (
        (o.cidadaos || []).includes(cidadao) &&
        o.versao > cursorPedido
      );
    })
    .sort((a, b) => a.versao - b.versao)
    .map(dadosPublicos);

  res.set("Cache-Control", "no-store");

  return res.json({
    alteracoes,
    cursor: contadorVersao
  });
});

// =====================================================
// 14. PATCH /v1/admin/ocorrencias/:id
// =====================================================

app.patch("/v1/admin/ocorrencias/:id", (req, res) => {
  const token = req.get("X-Admin-Token");

  if (
    !ADMIN_TOKEN ||
    typeof token !== "string" ||
    token !== ADMIN_TOKEN
  ) {
    return responderErro(
      res,
      403,
      "ACESSO_NEGADO",
      "Token de administrador inválido ou em falta."
    );
  }

  const ocorrencia = ocorrencias.get(req.params.id);

  if (!ocorrencia) {
    return responderErro(
      res,
      404,
      "OCORRENCIA_NAO_ENCONTRADA",
      "A ocorrência não foi encontrada."
    );
  }

  const { estado } = req.body || {};

  if (!ESTADOS_VALIDOS.includes(estado)) {
    return responderErro(
      res,
      400,
      "ESTADO_INVALIDO",
      "O estado deve ser aberta, em-resolucao ou resolvida."
    );
  }

  if (ocorrencia.estado !== estado) {
    ocorrencia.estado = estado;

    novaVersao(ocorrencia);
    guardarOcorrencias();
  }

 res.set("Cache-Control", "no-store");
return res.json(dadosPublicos(ocorrencia));
});

// =====================================================
// 15. FICHEIROS DA PWA
// =====================================================

app.use(express.static(path.join(__dirname, "public")));

// =====================================================
// 16. INICIAR SERVIDOR
// =====================================================

app.listen(PORTO, () => {
  console.log(
    `Servidor Reporta disponível em http://localhost:${PORTO}`
  );
});