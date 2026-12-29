// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 RDR Digital - https://github.com/RDRdigitalFloripa/rdrlocalserver
'use strict';
/**
 * Túneis e Webhooks, Task 1: estado de domínio e autorização de endpoint (lib/tunnels.js).
 * Endpoint só existe ligado a um site cadastrado, nasce desligado, o segredo nunca sai nem vai para o config.json,
 * e toda negação tem a mesma forma (não revela se o endpoint existe).
 */
const fs = require('fs');
const path = require('path');
const h = require('./lib/harness');

h.run(async () => {
  const home = h.isolateHome();
  const confDir = path.join(home, 'config'); fs.mkdirSync(confDir, { recursive: true });
  const siteDir = h.mkdir(home, 'sites', 'loja');

  h.title('1) migração não destrutiva da configuração antiga');
  // config.json de uma versão anterior: sem a chave "tunnels"
  fs.writeFileSync(path.join(confDir, 'config.json'), JSON.stringify({ v: 2, tld: 'test', sites: [{ id: 's1', name: 'Loja', domain: 'loja.test', path: siteDir, type: 'php', enabled: true }, { id: 's2', name: 'Parado', domain: 'parado.test', path: siteDir, type: 'php', enabled: false }] }));
  const core = require('../lib/core');
  const secrets = require('../lib/secrets');
  const tunnels = require('../lib/tunnels');
  h.ok(core.cfg.tunnels && Array.isArray(core.cfg.tunnels.endpoints) && core.cfg.tunnels.endpoints.length === 0, 'config antiga ganha cfg.tunnels.endpoints = []');
  h.ok(core.cfg.sites.length === 2 && core.cfg.sites[0].id === 's1' && core.cfg.tld === 'test', 'os sites e as outras chaves da config antiga continuam intactos');
  h.ok(tunnels.list().length === 0, 'list() começa vazio');

  h.title('2) o endpoint só existe para um site cadastrado e ativo');
  const bad = (input, re, msg) => { try { tunnels.create(input); h.ok(false, msg + ' (deveria recusar)'); } catch (e) { h.ok(re.test(e.message), msg, e.message); } };
  bad({ siteId: 'nao-existe', name: 'x' }, /site/i, 'site inexistente é recusado');
  bad({ siteId: '../s1', name: 'x' }, /site/i, 'identificador de site adulterado (../s1) é recusado');
  bad({ siteId: ['s1'], name: 'x' }, /site/i, 'siteId em formato de lista é recusado');
  bad({ siteId: null, name: 'x' }, /site/i, 'siteId nulo é recusado');
  bad({ siteId: 's2', name: 'x' }, /site/i, 'site desativado é recusado');
  bad({ siteId: 's1', name: '   ' }, /nome/i, 'nome vazio é recusado');
  bad({ siteId: 's1', name: 'x'.repeat(61) }, /nome/i, 'nome com mais de 60 caracteres é recusado');
  h.ok(tunnels.list().length === 0 && core.cfg.tunnels.endpoints.length === 0, 'nenhuma tentativa inválida deixou rastro na configuração');

  h.title('3) métodos HTTP permitidos');
  let ep = tunnels.create({ siteId: 's1', name: 'Pagamentos' });
  h.ok(JSON.stringify(ep.methods) === '["POST"]', 'sem informar, só POST');
  h.ok(/^[a-f0-9]{16}$/.test(ep.id), 'o identificador tem 16 caracteres hexadecimais', ep.id);
  h.ok(tunnels.create({ siteId: 's1', name: 'm', methods: ['post', 'POST', 'get'] }).methods.join() === 'POST,GET', 'minúsculas viram maiúsculas e repetidos somem');
  bad({ siteId: 's1', name: 'm', methods: ['TRACE'] }, /método/i, 'TRACE é recusado');
  bad({ siteId: 's1', name: 'm', methods: ['CONNECT'] }, /método/i, 'CONNECT é recusado');
  bad({ siteId: 's1', name: 'm', methods: ['HEAD'] }, /método/i, 'HEAD é recusado');
  bad({ siteId: 's1', name: 'm', methods: [] }, /método/i, 'lista de métodos vazia é recusada');
  bad({ siteId: 's1', name: 'm', methods: 'POST' }, /método/i, 'métodos fora de lista são recusados');

  h.title('4) caminho de destino: só um caminho local, sem sair do site');
  h.ok(ep.path === '/', 'caminho padrão é /');
  h.ok(tunnels.create({ siteId: 's1', name: 'c', path: '/webhooks/stripe-v2.1' }).path === '/webhooks/stripe-v2.1', 'caminho simples é aceito');
  for (const p of ['/a/../b', '/..', '../x', '//evil.test/x', 'http://evil.test/', 'https://127.0.0.1:80/', '/a\\b', '/a?x=1', '/a#b', 'sem-barra', '/%2e%2e/etc', '/%2E%2E%2Fx', '/a%00b', '/a\nb', '/' + 'x'.repeat(201)]) {
    bad({ siteId: 's1', name: 'p', path: p }, /caminho/i, `caminho recusado: ${JSON.stringify(p).slice(0, 40)}`);
  }
  bad({ siteId: 's1', name: 'p', path: 123 }, /caminho/i, 'caminho que não é texto é recusado');

  h.title('5) nasce desligado e sem segredo; a visão pública não vaza nada');
  h.ok(ep.exposed === false && ep.tokenConfigured === false, 'exposed=false e tokenConfigured=false por padrão');
  const TOKEN = 'tok_' + 'k9Zq2'.repeat(8);
  h.ok(tunnels.authorizeRequest(ep.id, 'POST', TOKEN).ok === false, 'sem token configurado e desligado: nega');
  bad({ siteId: 's1', name: 'e', exposed: true }, /token/i, 'não dá para expor sem token');
  bad({ siteId: 's1', name: 'e', token: 'curto' }, /token/i, 'token curto (menos de 24 caracteres) é recusado');
  bad({ siteId: 's1', name: 'e', token: 'x'.repeat(201) }, /token/i, 'token acima de 200 caracteres é recusado');
  bad({ siteId: 's1', name: 'e', token: 12345 }, /token/i, 'token que não é texto é recusado');

  h.title('6) token: guardado protegido, nunca no config.json nem na API');
  const e2 = tunnels.create({ siteId: 's1', name: 'Com token', token: TOKEN, methods: ['POST', 'PUT'] });
  h.ok(e2.tokenConfigured === true && e2.exposed === false, 'com token: tokenConfigured=true, mas continua desligado');
  const cfgText = fs.readFileSync(path.join(confDir, 'config.json'), 'utf8');
  const secText = fs.readFileSync(path.join(confDir, 'secrets.json'), 'utf8');
  h.ok(!cfgText.includes(TOKEN) && !secText.includes(TOKEN), 'o token em texto puro não está em config.json nem em secrets.json');
  h.ok(cfgText.includes(e2.id) && /"endpoints"/.test(cfgText), 'o endpoint (sem o segredo) foi gravado em config.json');
  const pub = JSON.stringify(tunnels.get(e2.id)) + JSON.stringify(tunnels.list());
  h.ok(!pub.includes(TOKEN) && !/hash|secret|segredo/i.test(JSON.stringify(tunnels.get(e2.id))), 'get() e list() não trazem token, hash nem segredo');
  h.ok(Object.keys(tunnels.get(e2.id)).sort().join() === 'createdAt,exposed,id,methods,name,path,siteId,tokenConfigured', 'a visão pública tem só os campos esperados', Object.keys(tunnels.get(e2.id)).join());

  h.title('7) autorização: negação uniforme');
  const on = tunnels.update(e2.id, { exposed: true });
  h.ok(on.exposed === true, 'com token, dá para expor (ação explícita)');
  h.ok(tunnels.authorizeRequest(e2.id, 'POST', TOKEN).ok === true, 'token certo + método permitido: autoriza');
  h.ok(tunnels.authorizeRequest(e2.id, 'put', TOKEN).ok === true, 'método em minúsculas também é normalizado');
  const deny = JSON.stringify({ ok: false });
  const cases = [
    ['token errado', e2.id, 'POST', TOKEN + 'x'], ['token vazio', e2.id, 'POST', ''], ['token ausente', e2.id, 'POST', undefined], ['token não-texto', e2.id, 'POST', { a: 1 }],
    ['método não permitido', e2.id, 'DELETE', TOKEN], ['método ausente', e2.id, undefined, TOKEN], ['id inexistente', 'aaaaaaaaaaaaaaaa', 'POST', TOKEN],
    ['id malformado', '../../config', 'POST', TOKEN], ['id em maiúsculas', e2.id.toUpperCase(), 'POST', TOKEN], ['id nulo', null, 'POST', TOKEN], ['id objeto', { toString: () => e2.id }, 'POST', TOKEN],
  ];
  for (const [nome, id, m, t] of cases) h.ok(JSON.stringify(tunnels.authorizeRequest(id, m, t)) === deny, `nega e devolve exatamente {ok:false}: ${nome}`);
  h.ok(Object.keys(tunnels.authorizeRequest(e2.id, 'POST', TOKEN)).sort().join() === 'endpoint,ok' && !JSON.stringify(tunnels.authorizeRequest(e2.id, 'POST', TOKEN).endpoint).includes(TOKEN), 'autorização devolve { ok, endpoint } e o endpoint não traz segredo');
  tunnels.update(e2.id, { exposed: false });
  h.ok(JSON.stringify(tunnels.authorizeRequest(e2.id, 'POST', TOKEN)) === deny, 'desligar o endpoint volta a negar mesmo com o token certo');
  tunnels.update(e2.id, { exposed: true });
  core.cfg.sites.find((s) => s.id === 's1').enabled = false;
  h.ok(JSON.stringify(tunnels.authorizeRequest(e2.id, 'POST', TOKEN)) === deny, 'site desativado depois: nega');
  core.cfg.sites.find((s) => s.id === 's1').enabled = true;
  const sv = core.cfg.sites.splice(0, 1)[0];
  h.ok(JSON.stringify(tunnels.authorizeRequest(e2.id, 'POST', TOKEN)) === deny, 'site removido da config: nega');
  core.cfg.sites.unshift(sv);

  h.title('8) update: o site não muda, o token roda e limpar o token desliga');
  try { tunnels.update(e2.id, { siteId: 's2' }); h.ok(false, 'trocar o site deveria ser recusado'); } catch (e) { h.ok(/site/i.test(e.message), 'não deixa trocar o site do endpoint', e.message); }
  const up = tunnels.update(e2.id, { name: 'Renomeado', methods: ['PATCH'], path: '/novo' });
  h.ok(up.name === 'Renomeado' && up.methods.join() === 'PATCH' && up.path === '/novo' && up.exposed === true, 'nome, métodos e caminho mudam e o resto fica');
  h.ok(JSON.stringify(tunnels.authorizeRequest(e2.id, 'POST', TOKEN)) === deny && tunnels.authorizeRequest(e2.id, 'PATCH', TOKEN).ok === true, 'métodos novos valem na hora');
  const r = tunnels.rotateToken(e2.id);
  h.ok(typeof r.token === 'string' && r.token.length >= 43 && /^[A-Za-z0-9_-]+$/.test(r.token) && r.endpoint.tokenConfigured === true, 'rotateToken gera token forte (>= 43 caracteres base64url) e o devolve só nesta chamada');
  h.ok(JSON.stringify(tunnels.authorizeRequest(e2.id, 'PATCH', TOKEN)) === deny && tunnels.authorizeRequest(e2.id, 'PATCH', r.token).ok === true, 'o token antigo deixa de valer e o novo vale');
  h.ok(!fs.readFileSync(path.join(confDir, 'secrets.json'), 'utf8').includes(r.token) && !fs.readFileSync(path.join(confDir, 'config.json'), 'utf8').includes(r.token), 'o token novo também não está em texto puro em disco');
  const cleared = tunnels.update(e2.id, { clearToken: true });
  h.ok(cleared.tokenConfigured === false && cleared.exposed === false, 'limpar o token também desliga o endpoint');
  h.ok(JSON.stringify(tunnels.authorizeRequest(e2.id, 'PATCH', r.token)) === deny, 'sem token configurado nega');
  try { tunnels.update('aaaaaaaaaaaaaaaa', { name: 'x' }); h.ok(false, 'update de id inexistente deveria falhar'); } catch (e) { h.ok(/endpoint/i.test(e.message), 'update de id inexistente falha', e.message); }
  try { tunnels.update('../x', { name: 'x' }); h.ok(false, 'update de id malformado deveria falhar'); } catch (e) { h.ok(/endpoint/i.test(e.message), 'update de id malformado falha', e.message); }
  h.ok(tunnels.get('../x') === null && tunnels.get('aaaaaaaaaaaaaaaa') === null && tunnels.get(undefined) === null, 'get() de id malformado ou inexistente devolve null');

  h.title('9) remover endpoint e remover por site');
  const e3 = tunnels.create({ siteId: 's1', name: 'Apagar', token: TOKEN });
  tunnels.create({ siteId: 's1', name: 'Apagar 2', token: TOKEN });
  const before = tunnels.list().length;
  h.ok(tunnels.remove(e3.id) === true && tunnels.get(e3.id) === null && tunnels.list().length === before - 1, 'remove() apaga o endpoint');
  h.ok(tunnels.remove(e3.id) === false && tunnels.remove('../x') === false, 'remover de novo, ou id malformado, devolve false sem erro');
  h.ok(secrets.get(`tunnel.ep.${e3.id}.token`) === '', 'o segredo do endpoint removido foi apagado');
  const s2ep = (() => { core.cfg.sites[1].enabled = true; return tunnels.create({ siteId: 's2', name: 'Do outro site', token: TOKEN }); })();
  const n = tunnels.removeBySite('s1');
  h.ok(n >= 3 && tunnels.list().every((x) => x.siteId !== 's1') && tunnels.get(s2ep.id) !== null, 'removeBySite apaga só os endpoints daquele site');
  h.ok(tunnels.list().every((x) => secrets.get(`tunnel.ep.${x.id}.token`) !== ''), 'os segredos dos endpoints que ficaram continuam');
  h.ok(tunnels.removeBySite('s1') === 0 && tunnels.removeBySite(undefined) === 0, 'removeBySite repetido ou inválido devolve 0');

  h.title('10) comparação em tempo constante e unicidade');
  const { safeEqual } = tunnels._internals;
  h.ok(safeEqual('abc', 'abc') === true && safeEqual('abc', 'abd') === false && safeEqual('abc', 'abcd') === false && safeEqual('', '') === true && safeEqual('a', undefined) === false, 'safeEqual compara texto, inclusive de tamanhos diferentes, sem lançar erro');
  const ids = new Set(); for (let i = 0; i < 40; i++) { const x = tunnels.create({ siteId: 's2', name: 'u' + i }); ids.add(x.id); }
  h.ok(ids.size === 40, '40 endpoints criados, 40 identificadores diferentes');
});
