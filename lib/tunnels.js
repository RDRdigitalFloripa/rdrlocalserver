// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 RDR Digital - https://github.com/RDRdigitalFloripa/rdrlocalserver
'use strict';
/**
 * Túneis e Webhooks: estado de domínio e autorização dos endpoints (Task 1 de docs/superpowers/plans/2026-12-28-tuneis-webhooks.md).
 *
 * Regras que este módulo garante:
 *  - todo endpoint pertence a um site JÁ cadastrado e ativo (cfg.sites); o destino é sempre o site vinculado + um caminho local
 *    validado, nunca uma URL vinda do usuário nem da requisição (sem proxy aberto, sem SSRF);
 *  - o endpoint nasce DESLIGADO (`exposed: false`) e só liga com token configurado;
 *  - o token nunca é gravado em texto puro: guarda-se só o SHA-256 dele, ainda protegido pelo DPAPI via secrets.js, e nada disso
 *    sai pela API (a visão pública tem só `tokenConfigured`);
 *  - toda negação tem a mesma forma ({ ok: false }) e não diz se o endpoint existe.
 */
const crypto = require('crypto');
const core = require('./core');
const secrets = require('./secrets');

const ID_RE = /^[a-f0-9]{16}$/;
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const NAME_MAX = 60; const PATH_MAX = 200; const TOKEN_MIN = 24; const TOKEN_MAX = 200;

const secretKey = (id) => `tunnel.ep.${id}.token`;
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest();
const sha256Hex = (s) => sha256(s).toString('hex');
const isId = (id) => typeof id === 'string' && ID_RE.test(id);
const endpoints = () => core.cfg.tunnels.endpoints;
const find = (id) => (isId(id) ? endpoints().find((e) => e.id === id) || null : null);
const siteOf = (siteId) => (typeof siteId === 'string' && siteId ? core.cfg.sites.find((s) => s.id === siteId) || null : null);
const activeSite = (siteId) => { const s = siteOf(siteId); return s && s.enabled !== false ? s : null; };
const tokenConfigured = (id) => secrets.get(secretKey(id)) !== '';

/** Comparação em tempo constante: compara os SHA-256 dos dois textos (mesmo tamanho sempre). */
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

function view(e) {
  return { id: e.id, siteId: e.siteId, name: e.name, path: e.path, methods: [...e.methods], exposed: e.exposed === true, tokenConfigured: tokenConfigured(e.id), createdAt: e.createdAt };
}

// ---------- validações (todas recusam antes de gravar qualquer coisa) ----------
function validName(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s || s.length > NAME_MAX || /[\u0000-\u001f\u007f]/.test(s)) throw new Error(`Informe um nome de 1 a ${NAME_MAX} caracteres.`);
  return s;
}
function validMethods(v) {
  const list = Array.isArray(v) ? [...new Set(v.map((m) => (typeof m === 'string' ? m.trim().toUpperCase() : '')))] : [];
  if (!list.length || list.some((m) => !METHODS.includes(m))) throw new Error(`Métodos permitidos: ${METHODS.join(', ')} (escolha ao menos um).`);
  return list;
}
/** Só um caminho local do site: começa com "/", sem "//", sem "..", sem barra invertida, sem "?" nem "#", sem caracteres de controle. */
function validPath(v) {
  const bad = () => new Error('Caminho inválido: use só um caminho local do site, como /webhooks/pagamentos (sem endereço, "..", "?" nem "#").');
  if (typeof v !== 'string' || !v || v.length > PATH_MAX || !v.startsWith('/') || v.startsWith('//') || !/^\/[A-Za-z0-9._~\-/%]*$/.test(v)) throw bad();
  let dec; try { dec = decodeURIComponent(v); } catch (_) { throw bad(); }
  if (/[\u0000-\u001f\u007f\\]/.test(dec) || dec.startsWith('//') || dec.split('/').some((seg) => seg === '..')) throw bad();
  return v;
}
function validToken(v) {
  if (typeof v !== 'string' || v.length < TOKEN_MIN || v.length > TOKEN_MAX || !/^[\x21-\x7e]+$/.test(v)) throw new Error(`O token deve ter de ${TOKEN_MIN} a ${TOKEN_MAX} caracteres (letras, números e símbolos, sem espaços).`);
  return v;
}

function setToken(id, token) { secrets.setProtected(secretKey(id), token ? sha256Hex(token) : ''); }

// ---------- API do domínio ----------
const list = () => endpoints().map(view);
const get = (id) => { const e = find(id); return e ? view(e) : null; };

function create(input) {
  const i = input && typeof input === 'object' ? input : {};
  if (!activeSite(i.siteId)) throw new Error('Site não cadastrado ou desativado.');
  const name = validName(i.name);
  const methods = i.methods === undefined ? ['POST'] : validMethods(i.methods);
  const p = i.path === undefined ? '/' : validPath(i.path);
  const token = i.token === undefined || i.token === null || i.token === '' ? '' : validToken(i.token);
  if (i.exposed === true && !token) throw new Error('Defina um token antes de expor o endpoint.');
  const e = { id: crypto.randomBytes(8).toString('hex'), siteId: i.siteId, name, path: p, methods, exposed: i.exposed === true, createdAt: new Date().toISOString() };
  if (token) setToken(e.id, token);
  endpoints().push(e); core.save();
  return view(e);
}

function update(id, input) {
  const e = find(id); if (!e) throw new Error('Endpoint não encontrado.');
  const i = input && typeof input === 'object' ? input : {};
  if (i.siteId !== undefined && i.siteId !== e.siteId) throw new Error('O site de um endpoint não pode ser trocado: crie outro endpoint no site desejado.');
  const name = i.name === undefined ? e.name : validName(i.name);
  const methods = i.methods === undefined ? e.methods : validMethods(i.methods);
  const p = i.path === undefined ? e.path : validPath(i.path);
  const token = i.token === undefined || i.token === null || i.token === '' ? '' : validToken(i.token);
  const clear = i.clearToken === true;
  if (clear && token) throw new Error('Informe um token novo ou peça para limpar o token, não os dois.');
  const hasToken = clear ? false : (token ? true : tokenConfigured(e.id));
  let exposed = i.exposed === undefined ? e.exposed === true : i.exposed === true;
  if (clear) exposed = false;
  if (exposed && !hasToken) throw new Error('Defina um token antes de expor o endpoint.');
  if (i.exposed === true && !activeSite(e.siteId)) throw new Error('O site deste endpoint está desativado ou foi removido.');
  if (clear) setToken(e.id, ''); else if (token) setToken(e.id, token);
  Object.assign(e, { name, methods, path: p, exposed }); core.save();
  return view(e);
}

/** Gera um token forte novo, guarda só o hash protegido e devolve o token UMA vez (depois não há como ler de volta). */
function rotateToken(id) {
  const e = find(id); if (!e) throw new Error('Endpoint não encontrado.');
  const token = crypto.randomBytes(32).toString('base64url');
  setToken(e.id, token);
  return { token, endpoint: view(e) };
}

function remove(id) {
  const e = find(id); if (!e) return false;
  endpoints().splice(endpoints().indexOf(e), 1);
  setToken(e.id, ''); core.save();
  return true;
}

/** Apaga todos os endpoints de um site (usado ao remover o site). Devolve quantos foram apagados. */
function removeBySite(siteId) {
  if (typeof siteId !== 'string' || !siteId) return 0;
  const gone = endpoints().filter((e) => e.siteId === siteId);
  if (!gone.length) return 0;
  core.cfg.tunnels.endpoints = endpoints().filter((e) => e.siteId !== siteId);
  gone.forEach((e) => setToken(e.id, ''));
  core.save();
  return gone.length;
}

/**
 * Decide se uma requisição pode ser encaminhada. A resposta de negação é sempre exatamente { ok: false }, qualquer que seja o motivo
 * (id malformado ou inexistente, desligado, site inativo, método fora da lista, token ausente ou errado): quem chama responde
 * igual e o visitante não descobre se o endpoint existe.
 */
function authorizeRequest(id, method, token) {
  const e = find(id);
  const stored = e ? secrets.getProtected(secretKey(e.id)) : '';
  const given = typeof token === 'string' && token.length <= TOKEN_MAX ? sha256Hex(token) : '';
  const tokenOk = safeEqual(given, stored || sha256Hex('\u0000sem-token')) && stored !== '' && given !== '';
  const methodOk = !!e && typeof method === 'string' && e.methods.includes(method.toUpperCase());
  const allowed = !!e && e.exposed === true && !!activeSite(e.siteId) && methodOk && tokenOk;
  return allowed ? { ok: true, endpoint: view(e) } : { ok: false };
}

module.exports = { list, get, create, update, rotateToken, remove, removeBySite, authorizeRequest, _internals: { safeEqual, validPath, ID_RE } };
