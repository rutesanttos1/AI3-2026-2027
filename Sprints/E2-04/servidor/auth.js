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

const COOKIE_SESSAO = 'sessao';
const COOKIE_TEMPORARIO = 'oauth_tmp';
const CAMINHO_TEMPORARIO = '/v1/auth';
const DURACAO_TEMPORARIO_S = 10 * 60;
// Duração da sessão; pode ser encurtada só para o ensaio da sessão expirada.
const DURACAO_SESSAO_S = Number(process.env.SESSAO_DURACAO_S) || 8 * 60 * 60;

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

// Sem cookie-parser: lê o cabeçalho Cookie à mão.
function autenticacaoConfigurada() {
  return configuracao() !== null;
}

function semCache(res) {
  res.set('Cache-Control', 'no-store');
}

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

function opcoesCookie(extra) {
  return { httpOnly: true, secure: true, sameSite: 'lax', ...extra };
}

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
    return res.status(404).json({ erro: 'Fornecedor desconhecido.' });
  }
  const cfg = configuracao();
  if (!cfg) {
    semCache(res);
    return res.status(503).json({ erro: 'A autenticação não está configurada neste servidor.' });
  }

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

  res.redirect(302, url.toString());
});

// 2. Retorno: valida o state, troca o código e cria a sessão.
router.get('/auth/:fornecedor/retorno', async (req, res) => {
  const fornecedor = FORNECEDORES[req.params.fornecedor];
  if (!fornecedor || req.params.fornecedor !== FORNECEDOR) {
    semCache(res);
    return res.status(404).json({ erro: 'Fornecedor desconhecido.' });
  }
  const cfg = configuracao();
  if (!cfg) {
    semCache(res);
    return res.status(503).json({ erro: 'A autenticação não está configurada neste servidor.' });
  }

  // Ler e apagar o cookie temporário em qualquer caso.
  const temporario = lerCookies(req)[COOKIE_TEMPORARIO];
  apagarTemporario(res);

  // Recusa do utilizador no fornecedor (ex.: ?error=access_denied): sem erro 500.
  if (req.query.error) {
    return res.redirect(302, '/?entrada=recusada');
  }

  let guardado;
  try {
    guardado = jwt.verify(temporario || '', cfg.segredo, { algorithms: ['HS256'] });
  } catch {
    guardado = null;
  }
  const stateRecebido = typeof req.query.state === 'string' ? req.query.state : '';
  if (!guardado || !stateRecebido || stateRecebido !== guardado.state) {
    semCache(res);
    return res.status(400).json({ erro: 'O parâmetro state está em falta ou não é válido.' });
  }
  if (typeof req.query.code !== 'string' || !req.query.code) {
    semCache(res);
    return res.status(400).json({ erro: 'O código de autorização está em falta.' });
  }

  try {
    // Troca do código pelo token: só no servidor, com o code_verifier.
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

    const sessao = jwt.sign(
      { sub: `${req.params.fornecedor}:${conta.id}`, fornecedor: req.params.fornecedor, nome: conta.nome },
      cfg.segredo,
      { algorithm: 'HS256', expiresIn: DURACAO_SESSAO_S }
    );
    res.cookie(COOKIE_SESSAO, sessao, opcoesCookie({ path: '/', maxAge: DURACAO_SESSAO_S * 1000 }));
    return res.redirect(302, '/?entrada=ok');
  } catch (erro) {
    console.error('OAuth:', erro.message);
    return res.redirect(302, '/?entrada=falhou');
  }
});

// 3. Estado da sessão (uma sessão expirada aparece como não autenticada).
router.get('/sessao', (req, res) => {
  semCache(res);
  const sessao = lerSessao(req);
  if (sessao.estado !== 'valida') {
    return res.status(200).json({ autenticado: false });
  }
  res.status(200).json({ autenticado: true, fornecedor: sessao.fornecedor, nome: sessao.nome });
});

// 4. Terminar a sessão. Não toca em pendentes nem no histórico local (vivem no cliente).
router.delete('/sessao', (req, res) => {
  semCache(res);
  res.clearCookie(COOKIE_SESSAO, opcoesCookie({ path: '/' }));
  res.status(204).end();
});

module.exports = { router, lerSessao, autenticacaoConfigurada, FORNECEDOR };
