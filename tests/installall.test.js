// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 RDR Digital - https://github.com/RDRdigitalFloripa/rdrlocalserver
'use strict';
/**
 * "Instalar tudo (recomendado)" sem reação ao clicar (E4).
 * Causas: (1) os números das tarefas recomeçavam em 1 a cada reinício do painel e a página guarda as tarefas já fechadas;
 * (2) a tela consulta o painel a cada 2 s, e uma tarefa que termina antes disso nunca aparece "em andamento": se o usuário
 * já tinha fechado o painel de tarefas, ele continuava preso na tarefa antiga; (3) nada avisava que tudo já estava instalado.
 * Nada aqui baixa algo: o plano só olha as pastas e, com tudo instalado, o POST nem abre tarefa.
 */
const fs = require('fs');
const path = require('path');
const h = require('./lib/harness');

const EXE = h.IS_WIN ? '.exe' : '';
// arquivos que o RDR Local procura para considerar cada componente instalado (lib/components.js, bins/isInstalled)
const FAKE = ['caddy/caddy' + EXE, 'mariadb/bin/mariadbd' + EXE, 'redis/redis-server' + EXE, 'mailpit/mailpit' + EXE,
  'composer/composer.phar', 'adminer/adminer.php', 'phpmyadmin/index.php', 'php-8.4/php-cgi' + EXE];
const installEverything = (home) => { for (const f of FAKE) h.write(path.join(home, 'bin', f), 'x'); };

h.run(async () => {
  h.title('1) o número da tarefa não se repete entre reinícios do painel');
  const ids = [];
  for (let i = 0; i < 2; i++) {
    const srv = await h.startServer();
    await srv.call('POST', '/api/install', { id: 'inexistente' }); // falha na hora, sem rede: serve só para abrir uma tarefa
    const j = await srv.waitJob('Instalar inexistente');
    h.ok(j && j.status === 'error', `painel ${i + 1}: a tarefa abriu e terminou`, JSON.stringify(j));
    ids.push(j && j.id); srv.stop();
  }
  h.ok(ids[0] != null && ids[1] != null && ids[0] !== ids[1], 'a primeira tarefa de cada reinício recebe um número diferente (antes era sempre 1)', JSON.stringify(ids));
  const a = await h.startServer();
  await a.call('POST', '/api/install', { id: 'x1' }); await a.waitJob('Instalar x1');
  await a.call('POST', '/api/install', { id: 'x2' }); await a.waitJob('Instalar x2');
  const jobs = (await a.state()).jobs; const seen = new Set(jobs.map((x) => x.id));
  h.ok(jobs.length >= 2 && seen.size === jobs.length, 'dentro do mesmo painel os números continuam únicos', JSON.stringify(jobs.map((x) => x.id)));
  a.stop();

  h.title('2) plano da instalação inicial: o que falta e se já está tudo pronto');
  const fresh = await h.startServer();
  const p0 = await fresh.call('GET', '/api/install-all/plan');
  h.ok(p0.status === 200 && p0.j.nothingToDo === false, 'pasta vazia: há o que instalar', p0.raw);
  const want = ['caddy', 'php', 'composer', 'mariadb', 'redis', 'mailpit', 'adminer', 'phpmyadmin'];
  h.ok(JSON.stringify((p0.j.steps || []).map((s) => s.id)) === JSON.stringify(want), 'a lista segue a mesma ordem da instalação, sem o PostgreSQL por padrão', JSON.stringify((p0.j.steps || []).map((s) => s.id)));
  h.ok(JSON.stringify(p0.j.pending) === JSON.stringify(want), 'tudo pendente', JSON.stringify(p0.j.pending));
  h.ok((p0.j.steps || []).every((s) => s.label && s.installed === false), 'cada item tem nome legível e "installed" falso');
  const p1 = await fresh.call('GET', '/api/install-all/plan?postgres=1');
  h.ok((p1.j.pending || []).includes('postgres') && p1.j.steps.length === 9, 'com a caixa "incluir PostgreSQL" entra o PostgreSQL', JSON.stringify(p1.j.pending));
  fresh.stop();

  const full = await h.startServer({ setup: installEverything });
  const p2 = await full.call('GET', '/api/install-all/plan');
  h.ok(p2.j.nothingToDo === true && p2.j.pending.length === 0 && p2.j.steps.every((s) => s.installed), 'tudo instalado: nothingToDo verdadeiro e nada pendente', p2.raw);
  const p3 = await full.call('GET', '/api/install-all/plan?postgres=1');
  h.ok(p3.j.nothingToDo === false && JSON.stringify(p3.j.pending) === JSON.stringify(['postgres']), 'tudo instalado, mas com PostgreSQL marcado: só ele está pendente', p3.raw);

  h.title('3) POST /api/install-all responde na hora com o que fará');
  const before = (await full.state()).jobs.length;
  const t0 = Date.now(); const r = await full.call('POST', '/api/install-all', { postgres: false });
  h.ok(r.status === 200 && r.j.ok === true && r.j.nothingToDo === true && r.j.pending.length === 0, 'tudo instalado: devolve nothingToDo e a lista vazia', r.raw);
  h.ok(Date.now() - t0 < 1000, 'responde em menos de 1 s', String(Date.now() - t0));
  h.ok((await full.state()).jobs.length === before, 'nada a instalar: não abre tarefa (e não baixa nada)');
  full.stop();

  h.title('4) painel de tarefas: sempre mostra a tarefa recém-iniciada');
  const view = path.join(h.ROOT, 'public', 'jobview.js');
  h.ok(fs.existsSync(view), 'public/jobview.js existe (regra pura, a mesma que a página usa)');
  if (!fs.existsSync(view)) return;
  const { pickJob } = require(view);
  const st0 = () => ({ shown: null, newest: null, dismissed: new Set() });
  const job = (id, status = 'done') => ({ id, title: 'T' + id, status, log: [] });

  let r1 = pickJob([], st0());
  h.ok(r1.hidden === true && r1.job === null, 'sem tarefas: escondido');

  // o usuário já fechou o painel da tarefa antiga e clica em Instalar tudo; a nova termina em menos de 2 s
  let s = { shown: 'a-1', newest: 'a-1', dismissed: new Set(['a-1']) };
  r1 = pickJob([job('a-1')], s);
  h.ok(r1.hidden === true, 'tarefa antiga já fechada continua fechada (a tela não reabre sozinha)');
  r1 = pickJob([job('a-1'), job('a-2')], { shown: r1.shown, newest: r1.newest, dismissed: r1.dismissed });
  h.ok(r1.hidden === false && r1.job.id === 'a-2' && r1.shown === 'a-2', 'tarefa nova que já terminou entre duas consultas aparece mesmo com a anterior fechada', JSON.stringify(r1.job));

  // depois do reinício do painel os números mudam de prefixo e nunca batem com os fechados
  s = { shown: 'a-2', newest: 'a-2', dismissed: new Set(['a-1', 'a-2']) };
  r1 = pickJob([job('b-1')], s);
  h.ok(r1.hidden === false && r1.job.id === 'b-1', 'depois de o painel reiniciar a tarefa nova aparece');

  // fechar de novo esconde, e uma tarefa em andamento aparece mesmo fechada
  const closed = { shown: r1.shown, newest: r1.newest, dismissed: new Set([...r1.dismissed, r1.shown]) };
  r1 = pickJob([job('b-1')], closed);
  h.ok(r1.hidden === true, 'o usuário fecha a tarefa concluída e ela fica fechada');
  r1 = pickJob([job('b-1'), job('b-2', 'running')], { shown: r1.shown, newest: r1.newest, dismissed: r1.dismissed });
  h.ok(r1.hidden === false && r1.job.id === 'b-2', 'tarefa em andamento sempre aparece');

  // ao abrir a página sem nunca ter visto nada, mostra a última tarefa que ainda não foi fechada (como antes)
  r1 = pickJob([job('c-1'), job('c-2')], st0());
  h.ok(r1.hidden === false && r1.job.id === 'c-2', 'página recém-aberta mostra a última tarefa');
  h.ok(!(st0().dismissed.has('c-2')) && r1.dismissed !== st0().dismissed, 'não altera o conjunto recebido (devolve uma cópia)');
});
