'use strict';

/*
 * Reporta — autenticação OAuth 2.0 (Authorization Code com PKCE), etapa 4.6
 *
 * O servidor atua como intermediário (backend for frontend):
 *   1. GET /v1/auth/<fornecedor>/inicio   gera state e code_verifier, guarda-os num
 *      cookie temporário e redireciona para o fornecedor (302).
 *   2. GET /v1/auth/<fornecedor>/retorno  valida o state, troca o código pelo token
 *      (só no servidor), lê a identidade da conta e cria a sessão própria num cookie.
 *   3. GET /v1/sessao                     { autenticado, fornecedor?, nome? }
 *   4. DELETE /v1/sessao                  termina a sessão (204).
 *
 * O token do fornecedor nunca sai desta função: não vai para o JWT, nem para
 * respostas de /v1, nem para a página ou o service worker.
 *
 * Dependências: express e jsonwebtoken; fetch nativo do Node e módulo crypto.
 *
 * Em servidor.js: app.use('/v1', auth.router) e obterCidadao() usa lerSessao().
 */

const crypto = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');

// Fornecedor escolhido pelo grupo ('github' ou 'google').
const FORNECEDOR = 'github';

// Dados de cada fornecedor: onde pedir autorização, onde trocar o código pelo
// token, âmbito mínimo e como ler a identidade da conta com o token.
const FORNECEDORES = {
  github: {
    urlAutorizacao: 'https://github.com/login/oauth/authorize',
    urlToken: 'https://github.com/login/oauth/access_token',
    ambito: 'read:user', // âmbito mínimo: basta ler o id e o nome públicos
    async lerIdentidade(tokenAcesso) {
      const resposta = await fetch('https://api.github.com/user', {
        headers: {
          Authorization: `Bearer ${tokenAcesso}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'Reporta'
        }
      });
      if (!resposta.ok) throw new Error(`GitHub /user respondeu ${resposta.status}`);
      const conta = await resposta.json();
      return { id: String(conta.id), nome: conta.name || conta.login };
    }
  },
  google: {
    urlAutorizacao: 'https://accounts.google.com/o/oauth2/v2/auth',
    urlToken: 'https://oauth2.googleapis.com/token',
    ambito: 'openid profile',
    async lerIdentidade(tokenAcesso) {
      const resposta = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${tokenAcesso}` }
      });
      if (!resposta.ok) throw new Error(`Google userinfo respondeu ${resposta.status}`);
      const conta = await resposta.json();
      return { id: String(conta.sub), nome: conta.name || 'Cidadão' };
    }
  }
};

// Nomes, caminho e durações dos cookies:
//   sessao ..... sessão própria do Reporta (JWT), em todo o site (Path=/)
//   oauth_tmp .. state e code_verifier durante a entrada, só em /v1/auth, 10 min
const COOKIE_SESSAO = 'sessao';
const COOKIE_TEMPORARIO = 'oauth_tmp';
const CAMINHO_TEMPORARIO = '/v1/auth';
const DURACAO_TEMPORARIO_S = 10 * 60;
// Duração da sessão; pode ser encurtada só para o ensaio da sessão expirada.
const DURACAO_SESSAO_S = Number(process.env.SESSAO_DURACAO_S) || 8 * 60 * 60;

// Lê as variáveis OAUTH_* e SESSAO_SEGREDO do .env; null se faltar alguma.
function configuracao() {
  const { OAUTH_CLIENT_ID, OAUTH_CLIENT_SECRET, OAUTH_URL_RETORNO, SESSAO_SEGREDO } = process.env;
  if (!OAUTH_CLIENT_ID || !OAUTH_CLIENT_SECRET || !OAUTH_URL_RETORNO || !SESSAO_SEGREDO) {
    return null;
  }
  return {
    clientId: OAUTH_CLIENT_ID,
    clientSecret: OAUTH_CLIENT_SECRET,
    urlRetorno: OAUTH_URL_RETORNO,
    segredo: SESSAO_SEGREDO
  };
}

function autenticacaoConfigurada() {
  return configuracao() !== null;
}

// As respostas de autenticação nunca podem ficar em cache.
function semCache(res) {
  res.set('Cache-Control', 'no-store');
}

// Sem cookie-parser (dependência não permitida): lê o cabeçalho Cookie à mão
// e devolve um objeto { nome: valor }.
function lerCookies(req) {
  const cookies = {};
  for (const parte of (req.headers.cookie || '').split(';')) {
    const i = parte.indexOf('=');
    if (i < 0) continue;
    const nome = parte.slice(0, i).trim();
    try {
      cookies[nome] = decodeURIComponent(parte.slice(i + 1).trim());
    } catch {
      cookies[nome] = parte.slice(i + 1).trim();
    }
  }
  return cookies;
}

// Atributos comuns a todos os cookies: HttpOnly (JavaScript não os lê),
// Secure (só HTTPS ou localhost) e SameSite=Lax (proteção contra CSRF).
function opcoesCookie(extra) {
  return { httpOnly: true, secure: true, sameSite: 'lax', ...extra };
}

// Apaga o cookie temporário oauth_tmp (tem de ter o mesmo Path com que foi criado).
function apagarTemporario(res) {
  res.clearCookie(COOKIE_TEMPORARIO, opcoesCookie({ path: CAMINHO_TEMPORARIO }));
}

/**
 * Lê a sessão do pedido.
 * Devolve { estado: 'ausente' } | { estado: 'invalida' } |
 *         { estado: 'valida', conta, fornecedor, nome }
 */
function lerSessao(req) {
  const valor = lerCookies(req)[COOKIE_SESSAO];
  if (!valor) return { estado: 'ausente' };
  const cfg = configuracao();
  if (!cfg) return { estado: 'invalida' };
  try {
    const dados = jwt.verify(valor, cfg.segredo, { algorithms: ['HS256'] });
    return { estado: 'valida', conta: dados.sub, fornecedor: dados.fornecedor, nome: dados.nome };
  } catch {
    return { estado: 'invalida' };
  }
}

const router = express.Router();

// 1. Início: gera state e code_verifier e redireciona para o fornecedor.
router.get('/auth/:fornecedor/inicio', (req, res) => {
  const fornecedor = FORNECEDORES[req.params.fornecedor];
  if (!fornecedor || req.params.fornecedor !== FORNECEDOR) {
    semCache(res);
    return res.status(404).json({ erro: 'Fornecedor desconhecido.' });  // 404: só existe o fornecedor configurado (github)
  }
  const cfg = configuracao();
  if (!cfg) {
    semCache(res);
    return res.status(503).json({ erro: 'A autenticação não está configurada neste servidor.' });  // 503: faltam as variáveis OAUTH_* ou SESSAO_SEGREDO no .env
  }

  // state: valor aleatório contra CSRF; code_verifier: segredo do PKCE;
  // code_challenge = BASE64URL(SHA-256(code_verifier)) é o que vai para o fornecedor.
  const state = crypto.randomBytes(32).toString('base64url');
  const codeVerifier = crypto.randomBytes(32).toString('base64url'); // 43 caracteres
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

  // state e code_verifier ficam num cookie HttpOnly, curto e assinado,
  // para não poderem ser lidos nem forjados pela página.
  const temporario = jwt.sign({ state, codeVerifier }, cfg.segredo, {
    algorithm: 'HS256',
    expiresIn: DURACAO_TEMPORARIO_S
  });
  res.cookie(COOKIE_TEMPORARIO, temporario, opcoesCookie({
    path: CAMINHO_TEMPORARIO,
    maxAge: DURACAO_TEMPORARIO_S * 1000
  }));

  // Monta o URL do fornecedor com todos os parâmetros pedidos no enunciado.
  const url = new URL(fornecedor.urlAutorizacao);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: cfg.clientId,
    redirect_uri: cfg.urlRetorno,
    scope: fornecedor.ambito,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256'
  }).toString();

  res.redirect(302, url.toString());  // 302 Found: redirecionamento -> o browser vai para a página de autorização do GitHub
});

// 2. Retorno: valida o state, troca o código e cria a sessão.
router.get('/auth/:fornecedor/retorno', async (req, res) => {
  const fornecedor = FORNECEDORES[req.params.fornecedor];
  if (!fornecedor || req.params.fornecedor !== FORNECEDOR) {
    semCache(res);
    return res.status(404).json({ erro: 'Fornecedor desconhecido.' });  // 404: só existe o fornecedor configurado (github)
  }
  const cfg = configuracao();
  if (!cfg) {
    semCache(res);
    return res.status(503).json({ erro: 'A autenticação não está configurada neste servidor.' });  // 503: faltam as variáveis OAUTH_* ou SESSAO_SEGREDO no .env
  }

  // Ler e apagar o cookie temporário em qualquer caso.
  const temporario = lerCookies(req)[COOKIE_TEMPORARIO];
  apagarTemporario(res);

  // Recusa do utilizador no fornecedor (ex.: ?error=access_denied): sem erro 500.
  if (req.query.error) {
    return res.redirect(302, '/?entrada=recusada');  // 302: o utilizador recusou no GitHub -> volta à aplicação com aviso, sem erro 500
  }

  let guardado;
  try {
    guardado = jwt.verify(temporario || '', cfg.segredo, { algorithms: ['HS256'] });
  } catch {
    guardado = null;
  }
  // O state que voltou do fornecedor tem de ser igual ao guardado no cookie.
  const stateRecebido = typeof req.query.state === 'string' ? req.query.state : '';
  if (!guardado || !stateRecebido || stateRecebido !== guardado.state) {
    semCache(res);
    return res.status(400).json({ erro: 'O parâmetro state está em falta ou não é válido.' });  // 400: state em falta ou diferente do guardado (possível ataque CSRF) -> não cria sessão
  }
  if (typeof req.query.code !== 'string' || !req.query.code) {
    semCache(res);
    return res.status(400).json({ erro: 'O código de autorização está em falta.' });  // 400: o GitHub não devolveu o código de autorização
  }

  try {
    // Troca do código pelo token: só no servidor, com o code_verifier.
    // O fornecedor só aceita se SHA-256(code_verifier) = code_challenge do início.
    const respostaToken = await fetch(fornecedor.urlToken, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json'
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: req.query.code,
        redirect_uri: cfg.urlRetorno,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        code_verifier: guardado.codeVerifier
      })
    });
    const dadosToken = await respostaToken.json();
    if (!respostaToken.ok || !dadosToken.access_token) {
      throw new Error(`Troca do código falhou: ${dadosToken.error || respostaToken.status}`);
    }

    const conta = await fornecedor.lerIdentidade(dadosToken.access_token);
    // A partir daqui o token do fornecedor é descartado.

    // JWT da sessão: só a identidade <fornecedor>:<id>, o nome e a expiração;
    // nunca o token do fornecedor.
    const sessao = jwt.sign(
      { sub: `${req.params.fornecedor}:${conta.id}`, fornecedor: req.params.fornecedor, nome: conta.nome },
      cfg.segredo,
      { algorithm: 'HS256', expiresIn: DURACAO_SESSAO_S }
    );
    res.cookie(COOKIE_SESSAO, sessao, opcoesCookie({ path: '/', maxAge: DURACAO_SESSAO_S * 1000 }));
    return res.redirect(302, '/?entrada=ok');  // 302: entrada concluída -> volta à aplicação, já com o cookie de sessão
  } catch (erro) {
    console.error('OAuth:', erro.message);
    return res.redirect(302, '/?entrada=falhou');  // 302: falhou a troca com o GitHub -> volta à aplicação com aviso, sem erro 500
  }
});

// 3. Estado da sessão (uma sessão expirada aparece como não autenticada).
router.get('/sessao', (req, res) => {
  semCache(res);
  const sessao = lerSessao(req);
  if (sessao.estado !== 'valida') {
    return res.status(200).json({ autenticado: false });  // 200 OK: resposta normal, só que sem sessão
  }
  res.status(200).json({ autenticado: true, fornecedor: sessao.fornecedor, nome: sessao.nome });  // 200 OK: há sessão; devolve só o fornecedor e o nome (nunca o token)
});

// 4. Terminar a sessão. Não toca em pendentes nem no histórico local (vivem no cliente).
router.delete('/sessao', (req, res) => {
  semCache(res);
  res.clearCookie(COOKIE_SESSAO, opcoesCookie({ path: '/' }));
  res.status(204).end();  // 204 No Content: sessão terminada, não há nada para devolver
});

// Usado em servidor.js: router (rotas), lerSessao (obterCidadao) e
// autenticacaoConfigurada (aviso no arranque).
module.exports = { router, lerSessao, autenticacaoConfigurada, FORNECEDOR };
