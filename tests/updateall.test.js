// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 RDR Digital - https://github.com/RDRdigitalFloripa/rdrlocalserver
'use strict';
/**
 * "Atualizar todos" na aba Atualizações. A atualização de cada componente (apply) já existe e baixa da internet; aqui só a
 * escolha do que entra e a execução em sequência (com um aplicador de mentira), mais as respostas da API que não baixam nada.
 */
const path = require('path');
const h = require('./lib/harness');

const REL = { version: '99.0.0', notes: 'release simulada pelo teste', url: 'https://github.com/RDRdigitalFloripa/rdrlocalserver/releases/tag/v99.0.0', exe: 'https://example.com/x.exe', sha: 'https://example.com/x.sha256', ready: true };
const item = (id, name, current, latest, updatable) => ({ id, name, current, latest, updatable });

h.run(async () => {
  h.isolateHome();
  const updates = require('../lib/updates');

  h.title('1) o que entra em "Atualizar todos"');
  const items = [item('caddy', 'Caddy', '2.0.0', '2.5.0', true), item('mailpit', 'Mailpit', '1.0.0', '1.0.0', false), item('php-8.4', 'PHP 8.4', '8.4.1', '8.4.3', true), item('composer', 'Composer', '2.7.0', '2.8.0', true)];
  const ids = (l) => l.map((x) => x.id);
  h.ok(typeof updates.pickToApply === 'function' && typeof updates.applyAll === 'function', 'updates exporta pickToApply e applyAll');
  h.ok(JSON.stringify(ids(updates.pickToApply(items))) === JSON.stringify(['caddy', 'php-8.4', 'composer']), 'sem lista: todos os que têm versão nova, na ordem da verificação');
  h.ok(JSON.stringify(ids(updates.pickToApply(items, ['composer', 'caddy']))) === JSON.stringify(['caddy', 'composer']), 'com lista: só o que o usuário viu e confirmou (na ordem da verificação)');
  h.ok(updates.pickToApply(items, ['mailpit', 'zzz', 'app']).length === 0, 'item em dia, desconhecido ou "app" nunca entra, mesmo se pedido');
  h.ok(updates.pickToApply(items, []).length === 0, 'lista vazia escolhida pelo usuário: nada');
  h.ok(updates.pickToApply(items, ['caddy', 'caddy']).length === 1, 'repetido entra uma vez só');
  h.ok(updates.pickToApply([], undefined).length === 0 && updates.pickToApply(null, undefined).length === 0, 'sem verificação feita: nada');
  const pick = updates.pickToApply(items, ['php-8.4']);
  h.ok(pick[0].name === 'PHP 8.4' && pick[0].current === '8.4.1' && pick[0].latest === '8.4.3', 'devolve nome e versões para a mensagem');

  h.title('2) execução em sequência');
  const lines = []; const jl = (m) => lines.push(m);
  let live = 0; let maxLive = 0; const order = [];
  const okApply = async (id) => { live++; maxLive = Math.max(maxLive, live); order.push(id); await h.sleep(5); live--; };
  await updates.applyAll(updates.pickToApply(items), jl, okApply);
  h.ok(JSON.stringify(order) === JSON.stringify(['caddy', 'php-8.4', 'composer']) && maxLive === 1, 'um de cada vez, na ordem (nunca dois ao mesmo tempo)', JSON.stringify({ order, maxLive }));
  h.ok(lines.some((l) => /1\/3/.test(l) && /Caddy/.test(l) && /2\.0\.0/.test(l) && /2\.5\.0/.test(l)) && lines.some((l) => /3\/3/.test(l) && /Composer/.test(l)), 'o log mostra o item, a posição e as versões', lines.join(' | '));
  h.ok(lines.some((l) => /3 de 3/.test(l) && /atualizados/i.test(l)), 'termina com o resumo', lines.join(' | '));

  order.length = 0; lines.length = 0;
  const failMiddle = async (id) => { order.push(id); if (id === 'php-8.4') throw new Error('sem espaço em disco'); };
  let err = null; try { await updates.applyAll(updates.pickToApply(items), jl, failMiddle); } catch (e) { err = e; }
  h.ok(JSON.stringify(order) === JSON.stringify(['caddy', 'php-8.4', 'composer']), 'uma falha não impede os seguintes', JSON.stringify(order));
  h.ok(err && /1 de 3/.test(err.message) && /PHP 8\.4/.test(err.message), 'no fim a tarefa falha dizendo quantos e quais não atualizaram', err && err.message);
  h.ok(lines.some((l) => /ERRO/.test(l) && /PHP 8\.4/.test(l) && /sem espaço em disco/.test(l)), 'o log traz o motivo da falha do item', lines.join(' | '));

  order.length = 0; lines.length = 0; err = null;
  try { await updates.applyAll(updates.pickToApply(items), jl, async () => { throw new Error('rede caiu'); }); } catch (e) { err = e; }
  h.ok(err && /3 de 3/.test(err.message), 'todas falham: 3 de 3', err && err.message);

  h.title('3) API: nada para atualizar não abre tarefa nem baixa nada');
  const srv = await h.startServer({ env: { RDR_FAKE_APP_RELEASE: JSON.stringify(REL) } });
  let r = await srv.call('GET', '/api/updates?fresh=1');
  h.ok(r.status === 200 && r.j.app.updatable === true && r.j.items.every((i) => !i.updatable), 'cenário: só o app tem versão nova; nenhum componente instalado', r.raw.slice(0, 300));
  const before = ((await srv.state()).jobs || []).length;
  r = await srv.call('POST', '/api/updates/apply-all', {});
  h.ok(r.status === 200 && r.j.ok === true && r.j.nothingToDo === true && Array.isArray(r.j.items) && r.j.items.length === 0, 'sem componente atualizável: nothingToDo (o app não entra)', r.raw);
  r = await srv.call('POST', '/api/updates/apply-all', { ids: ['app', 'caddy', 'zzz'] });
  h.ok(r.status === 200 && r.j.nothingToDo === true, 'ids que não são atualizáveis são ignorados', r.raw);
  h.ok(((await srv.state()).jobs || []).length === before, 'nenhuma tarefa aberta');
  r = await srv.call('POST', '/api/updates/apply-all', { ids: 'caddy' });
  h.ok(r.status === 400, 'ids que não é lista: 400', r.raw);
  srv.stop();
});
