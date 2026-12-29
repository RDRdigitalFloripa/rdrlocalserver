// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 RDR Digital - https://github.com/RDRdigitalFloripa/rdrlocalserver
'use strict';
/**
 * Falha ao iniciar um programa ("spawn EPERM") e o Tailwind CSS bloqueado pelo Windows.
 * O Node lança EPERM de forma SÍNCRONA (não pelo evento "error"), então as funções de core.js precisavam tratar a exceção.
 * Tudo aqui é simulado: o child_process é trocado ANTES de carregar o core, nenhum programa de verdade roda e nada baixa.
 */
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const cp = require('child_process');
const h = require('./lib/harness');

const state = { mode: 'ok', calls: [], spawnCalls: [] };
const eperm = () => Object.assign(new Error('spawn EPERM'), { code: 'EPERM', errno: -4048, syscall: 'spawn' });
const isBlockedTarget = (cmd) => state.mode === 'blocked' && /(tailwindcss|bloqueado)(\.exe)?$/i.test(String(cmd));

cp.execFile = (cmd, args, opts, cb) => {
  state.calls.push({ cmd, args, opts });
  if (isBlockedTarget(cmd)) throw eperm(); // igual ao Node: EPERM sai como exceção, não como erro de callback
  if (state.mode === 'exit1') { const e = Object.assign(new Error('Command failed'), { code: 1 }); process.nextTick(() => cb(e, Buffer.from(''), Buffer.from('erro do programa'))); return new EventEmitter(); }
  process.nextTick(() => cb(null, Buffer.from(state.out || '≈ tailwindcss v4.1.4\n'), Buffer.from('')));
  return new EventEmitter();
};
cp.spawn = (cmd, args, opts) => {
  state.spawnCalls.push({ cmd, args, opts });
  if (isBlockedTarget(cmd) || /bloqueado/i.test(String(cmd))) throw eperm();
  const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = 4242; c.kill = () => {};
  process.nextTick(() => { c.stdout.emit('data', Buffer.from('linha 1\n')); c.emit('exit', 0); });
  return c;
};

h.run(async () => {
  const home = h.isolateHome();
  const core = require('../lib/core');
  const netCalls = [];
  core.getJson = async (u) => { netCalls.push(u); throw new Error('sem rede (simulado)'); }; // antes de carregar components: nada baixa de verdade
  const comps = require('../lib/components');
  const reset = (mode = 'ok') => { state.mode = mode; state.calls = []; state.spawnCalls = []; };
  const thr = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };

  h.title('1) core.run: EPERM vira falha normal, não exceção');
  reset('blocked');
  const bad = path.join(home, 'bloqueado.exe');
  const r = await core.run(bad, ['--help']);
  h.ok(r.ok === false && r.code === 'EPERM' && /EPERM/.test(r.out) && /Windows/.test(r.out) && /bloqueado\.exe/.test(r.out), 'devolve { ok:false, code:"EPERM" } com texto que cita o Windows e o programa', JSON.stringify(r));
  reset('exit1');
  const r2 = await core.run(path.join(home, 'qualquer.exe'), []);
  h.ok(r2.ok === false && r2.code === 1 && /erro do programa/.test(r2.out), 'falha comum do programa continua como antes (código 1 e a saída)', JSON.stringify(r2));
  reset('ok');
  const r3 = await core.run(path.join(home, 'qualquer.exe'), ['-v']);
  h.ok(r3.ok === true && r3.code === 0, 'sucesso continua igual');

  h.title('2) core.runStreamed: rejeita com mensagem clara');
  reset('blocked');
  const lines = []; const e1 = await thr(() => core.runStreamed(bad, [], (l) => lines.push(l)));
  h.ok(e1 && e1.code === 'EPERM' && /Windows/.test(e1.message) && /bloqueado\.exe/.test(e1.message) && !/^spawn EPERM$/.test(e1.message), 'rejeita com code EPERM e mensagem que explica (não "spawn EPERM" pelado)', e1 && e1.message);
  reset('ok');
  const l2 = []; await core.runStreamed(path.join(home, 'ok.exe'), [], (l) => l2.push(l));
  h.ok(l2.includes('linha 1'), 'execução normal continua repassando a saída ao log');

  h.title('3) core.spawnLogged: erro claro e sem vazar o arquivo de log aberto');
  reset('blocked');
  const e2 = await thr(() => core.spawnLogged('teste-eperm', bad, []));
  h.ok(e2 && e2.code === 'EPERM' && /Windows/.test(e2.message), 'lança erro claro com code EPERM', e2 && e2.message);
  const logf = path.join(core.P.logs, 'teste-eperm.log');
  h.ok(fs.existsSync(logf) && !(await thr(() => fs.rmSync(logf))), 'o arquivo de log foi fechado (dá para apagar; antes o descritor ficava aberto)');
  reset('ok');
  const ch = core.spawnLogged('teste-ok', path.join(home, 'ok.exe'), []);
  h.ok(ch && ch.pid === 4242, 'spawn normal devolve o processo como antes');

  h.title('4) shell com argumentos: vira uma linha só (sem o aviso DEP0190 do Node)');
  reset('ok');
  await core.runStreamed('npm', ['run', 'build'], () => {}, { shell: true });
  let c = state.spawnCalls[0];
  h.ok(c.cmd === 'npm run build' && c.args.length === 0 && c.opts.shell === true, 'runStreamed(shell) chama spawn("npm run build", [])', JSON.stringify([c.cmd, c.args]));
  reset('ok'); await core.run('npm.cmd', ['-v'], { shell: true });
  c = state.calls[0];
  h.ok(c.cmd === 'npm.cmd -v' && c.args.length === 0, 'run(shell) chama execFile("npm.cmd -v", [])', JSON.stringify([c.cmd, c.args]));
  reset('ok'); core.spawnLogged('teste-shell', 'npm', ['run', 'meu script'], { shell: true });
  c = state.spawnCalls[0];
  h.ok(c.cmd === 'npm run "meu script"' && c.args.length === 0, 'argumento com espaço sai entre aspas', c.cmd);
  reset('ok'); await core.runStreamed('npm', ['install'], () => {}, {});
  h.ok(state.spawnCalls[0].cmd === 'npm' && state.spawnCalls[0].args[0] === 'install', 'sem shell nada muda (comando e argumentos separados)');
  for (const bad2 of ['a&b', 'a|b', 'a>b', 'a<b', 'a^b', 'a"b', '%PATH%', 'a\nb']) {
    reset('ok'); const e = await thr(() => core.runStreamed('npm', ['run', bad2], () => {}, { shell: true }));
    h.ok(e && /inseguro/i.test(e.message) && state.spawnCalls.length === 0, `argumento perigoso recusado antes de rodar: ${JSON.stringify(bad2)}`, e && e.message);
  }

  h.title('5) Tailwind: o Windows bloqueia o .exe baixado');
  const exe = comps.bins.tailwind(); const marker = exe + '.bloqueado';
  fs.mkdirSync(path.dirname(exe), { recursive: true }); fs.writeFileSync(exe, 'conteudo-do-compilador');
  const sha = require('crypto').createHash('sha256').update('conteudo-do-compilador').digest('hex');
  const msgs = []; const jl = (m) => msgs.push(m);
  reset('blocked'); process.env.RDR_TW_RETRY_MS = '5';
  const eb = await thr(() => comps.tailwindVerify(jl, { tag: 'v4.1.4', sha256: sha }));
  h.ok(eb && eb.blocked === true && /Windows bloqueou/.test(eb.message) && eb.message.includes(path.dirname(exe)) && /Instalar de novo/.test(eb.message) && /sem novo download/.test(eb.message) && /Vite/.test(eb.message), 'mensagem explica o bloqueio, cita a pasta, diz como liberar e que não baixa de novo', eb && eb.message);
  h.ok(!/^spawn EPERM/.test(eb.message), 'não é o "spawn EPERM" pelado de antes');
  h.ok(state.calls.length === 3, 'tentou 3 vezes (o antivírus costuma liberar depois de analisar o arquivo novo)', String(state.calls.length));
  h.ok(fs.existsSync(exe), 'o .exe baixado e conferido NÃO é apagado quando o bloqueio é EPERM');
  const mk = JSON.parse(fs.readFileSync(marker, 'utf8'));
  h.ok(mk.tag === 'v4.1.4' && mk.sha256 === sha, 'fica um marcador com a versão e o SHA-256 conferido');
  h.ok(comps.isInstalled.tailwindcss() === false, 'enquanto bloqueado, NÃO aparece como instalado');
  const li = comps.listComponents().find((x) => x.id === 'tailwindcss');
  h.ok(li.installed === false && li.blocked === true && /bloqueado pelo Windows/.test(li.name), 'a lista de Componentes mostra "bloqueado pelo Windows" e oferece instalar de novo', JSON.stringify(li));

  h.title('6) Tailwind: depois de liberar, "Instalar" testa de novo sem baixar nada');
  reset('ok'); const m2 = []; const v = await comps.tailwindRetest((x) => m2.push(x));
  h.ok(v === '4.1.4' && !fs.existsSync(marker) && comps.isInstalled.tailwindcss() === true && comps.version('tailwindcss') === '4.1.4', 'passa: marcador some, aparece instalado e a versão fica registrada (4.1.4)', JSON.stringify({ v }));
  h.ok(m2.some((x) => /sem baixar/.test(x)), 'o log diz que não baixou de novo', m2.join(' | '));
  h.ok(comps.listComponents().find((x) => x.id === 'tailwindcss').blocked === false, 'a lista deixa de marcar como bloqueado');

  h.title('7) Tailwind: arquivo mudou enquanto estava bloqueado');
  reset('blocked');
  fs.writeFileSync(exe, 'conteudo-do-compilador'); await thr(() => comps.tailwindVerify(jl, { tag: 'v4.1.4', sha256: sha }));
  fs.writeFileSync(exe, 'OUTRO CONTEUDO'); // alguém trocou o arquivo
  reset('ok');
  const em = await thr(() => comps.tailwindRetest(jl));
  h.ok(em && /mudou/.test(em.message) && !fs.existsSync(exe) && !fs.existsSync(marker), 'SHA-256 diferente do conferido: recusa, apaga o arquivo e o marcador (nada não conferido roda)', em && em.message);

  h.title('8) Tailwind: falha que NÃO é bloqueio continua apagando o arquivo');
  fs.writeFileSync(exe, 'x'); reset('exit1');
  const ef = await thr(() => comps.tailwindVerify(jl, { tag: 'v4.1.4', sha256: sha }));
  h.ok(ef && !ef.blocked && /não executa/.test(ef.message) && !fs.existsSync(exe) && !fs.existsSync(marker), 'programa que roda e falha: apaga o arquivo, sem marcador e sem repetir', ef && ef.message);
  h.ok(state.calls.length === 1, 'não repete a tentativa quando o erro não é de permissão', String(state.calls.length));

  h.title('9) Tailwind: o antivírus apagou o .exe bloqueado (quarentena)');
  reset('ok'); fs.rmSync(exe, { force: true });
  fs.writeFileSync(marker, JSON.stringify({ tag: 'v4.1.4', sha256: sha, at: new Date().toISOString() }));
  const m9 = []; netCalls.length = 0;
  const e9 = await thr(() => comps.installTailwind((x) => m9.push(x)));
  h.ok(m9.some((x) => /sumiu da pasta/.test(x) && /exclusões/.test(x) && x.includes(path.dirname(exe))), 'avisa que o arquivo sumiu e manda pôr a pasta nas exclusões antes de baixar de novo', m9.join(' | '));
  h.ok(netCalls.length === 1 && /tailwindlabs\/tailwindcss\/releases/.test(netCalls[0]) && e9 && /sem rede/.test(e9.message), 'sem o arquivo, baixa de novo (consulta a release) em vez de testar um .exe que não existe', JSON.stringify({ netCalls, err: e9 && e9.message }));
  fs.writeFileSync(exe, 'conteudo-do-compilador'); reset('blocked'); netCalls.length = 0;
  const m9b = [];
  const e9b = await thr(() => comps.installTailwind((x) => m9b.push(x)));
  h.ok(e9b && e9b.blocked === true && netCalls.length === 0 && !m9b.some((x) => /sumiu/.test(x)), 'com o arquivo ainda lá: reaproveita (não consulta a rede nem diz que sumiu)', JSON.stringify({ netCalls, msgs: m9b }));
  h.ok(e9b && /Kaspersky/.test(e9b.message) && /antivírus/.test(e9b.message) && /quarentena/.test(e9b.message) && /sem novo download/.test(e9b.message), 'a mensagem cita antivírus de terceiros e a quarentena, não só o Defender', e9b && e9b.message);
});
