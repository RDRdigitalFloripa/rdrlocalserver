// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 RDR Digital - https://github.com/RDRdigitalFloripa/rdrlocalserver
'use strict';
/**
 * Registro de lançamentos de processos (RDR_DEBUG_SPAWN=1): só diagnóstico, não pode mudar o comportamento.
 * Parte em processo (child_process falso e o real) e parte com o painel de verdade em pasta temporária.
 */
const path = require('path');
const realCp = require('child_process');
const h = require('./lib/harness');
const spawnlog = require('../lib/spawnlog');

h.run(async () => {
  // ---------- funções puras ----------
  h.title('programName / argText');
  h.ok(spawnlog.programName('execFile', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe') === 'powershell.exe', 'programName: caminho completo do Windows');
  h.ok(spawnlog.programName('spawn', 'powershell') === 'powershell', 'programName: só o nome');
  h.ok(spawnlog.programName('exec', '"C:\\Program Files\\x\\pg_ctl.exe" status -D foo') === 'pg_ctl.exe', 'programName: exec com aspas e argumentos');
  h.ok(spawnlog.programName('execSync', 'netstat -e') === 'netstat', 'programName: execSync com argumentos');
  h.ok(spawnlog.argText('execFile', 'x', ['-NoProfile', '-Command', 'Get-Date']) === '-NoProfile -Command Get-Date', 'argText: junta os argumentos');
  h.ok(spawnlog.argText('execFile', 'x', ['a'.repeat(300)]).length <= 91, 'argText: corta argumentos longos');
  h.ok(spawnlog.argText('exec', 'netstat -e', []) === '-e', 'argText: exec usa o resto do comando');
  h.ok(spawnlog.argText('spawn', 'x', undefined) === '', 'argText: sem lista de argumentos');

  h.title('origin: só quadros do projeto');
  const root = path.resolve(__dirname, '..');
  const stack = [
    'Error',
    `    at Object.execFile (${path.join(root, 'lib', 'spawnlog.js')}:70:20)`,
    `    at run (${path.join(root, 'lib', 'core.js')}:147:7)`,
    `    at new Promise (<anonymous>)`,
    `    at check (${path.join(root, 'lib', 'doctor.js')}:90:25)`,
    `    at node:internal/timers:512:7`,
    `    at ${path.join(root, 'node_modules', 'x', 'i.js')}:3:3`,
    `    at handler (${path.join(root, 'server.js')}:123:5)`,
    '    at Elsewhere (C:\\outro\\lugar\\a.js:1:1)',
  ].join('\n');
  const o = spawnlog.origin(stack);
  h.ok(JSON.stringify(o) === JSON.stringify(['core.js:147', 'doctor.js:90', 'server.js:123']), 'origin: core.js < doctor.js < server.js, sem spawnlog, node: nem node_modules', JSON.stringify(o));
  h.ok(spawnlog.origin(stack, 2).length === 2, 'origin: respeita o limite de quadros');
  h.ok(spawnlog.origin('Error').length === 0 && spawnlog.origin(undefined).length === 0, 'origin: pilha vazia não quebra');

  // ---------- com child_process falso ----------
  h.title('install: desligado por padrão');
  const mk = () => {
    const calls = [];
    const cp = {};
    for (const fn of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) cp[fn] = function (...a) { calls.push({ fn, self: this, a }); return `ret-${fn}`; };
    return { cp, calls };
  };
  const off = mk(); const beforeSpawn = off.cp.spawn;
  const logsOff = [];
  h.ok(spawnlog.install({ env: {}, cp: off.cp, log: (m) => logsOff.push(m) }) === null, 'sem RDR_DEBUG_SPAWN: install devolve null');
  h.ok(off.cp.spawn === beforeSpawn && !logsOff.length, 'sem RDR_DEBUG_SPAWN: nada é trocado nem gravado');
  h.ok(spawnlog.install({ env: { RDR_DEBUG_SPAWN: '0' }, cp: off.cp, log: () => {} }) === null, 'RDR_DEBUG_SPAWN=0 também deixa desligado');

  h.title('install: ligado');
  const on = mk(); const logs = [];
  const ctl = spawnlog.install({ env: { RDR_DEBUG_SPAWN: '1' }, cp: on.cp, log: (m) => logs.push(m) });
  h.ok(ctl && typeof ctl.restore === 'function', 'ligado: devolve o controle');
  h.ok(/ligado/i.test(logs[0] || ''), 'ligado: avisa no log que o registro está ligado', logs[0]);
  const self = {};
  const r1 = on.cp.execFile.call(self, 'powershell.exe', ['-NoProfile', '-Command', 'Get-Date'], { windowsHide: true }, () => {});
  h.ok(r1 === 'ret-execFile', 'o valor devolvido pelo original passa intacto');
  h.ok(on.calls[0].self === self && on.calls[0].a[0] === 'powershell.exe' && on.calls[0].a[1].length === 3 && on.calls[0].a[2].windowsHide === true, 'this e argumentos chegam intactos ao original');
  h.ok(logs.some((l) => /\[spawn #1\] execFile powershell\.exe -NoProfile -Command Get-Date/.test(l)), 'linha: número, método, programa e argumentos', logs.join('\n'));
  h.ok(logs.some((l) => /spawnlog\.test\.js:\d+/.test(l)), 'linha: mostra a origem (arquivo:linha deste teste)', logs.join('\n'));
  on.cp.exec('netstat -e', () => {}); on.cp.spawn('cmd', ['/c', 'echo']); on.cp.execSync('hostname'); on.cp.spawnSync('powershell', ['-v']); on.cp.execFileSync('icacls', ['x']); on.cp.fork('a.js');
  h.ok(on.calls.length === 7 && on.calls.map((c) => c.fn).join() === 'execFile,exec,spawn,execSync,spawnSync,execFileSync,fork', 'os sete métodos continuam chamando o original, na ordem', on.calls.map((c) => c.fn).join());
  h.ok(ctl.count() === 7, 'contador: 7 lançamentos');
  const st = ctl.stats();
  h.ok(st['powershell.exe'] === 1 && st.powershell === 1 && st.netstat === 1 && st.cmd === 1, 'estatística por programa', JSON.stringify(st));
  h.ok(spawnlog.install({ env: { RDR_DEBUG_SPAWN: '1' }, cp: on.cp, log: () => {} }) === ctl, 'instalar de novo devolve o mesmo controle (não empilha)');
  on.cp.spawn('x'); h.ok(ctl.count() === 8 && logs.filter((l) => /\[spawn #8\]/.test(l)).length === 1, 'sem empilhar: cada lançamento gera uma só linha');

  h.title('o registro nunca atrapalha');
  const bad = mk();
  spawnlog.install({ env: { RDR_DEBUG_SPAWN: '1' }, cp: bad.cp, log: () => { throw new Error('disco cheio'); } });
  let thrown = null; let r2;
  try { r2 = bad.cp.spawn('x', []); } catch (e) { thrown = e; }
  h.ok(!thrown && r2 === 'ret-spawn' && bad.calls.length === 1, 'se gravar o log falhar, o programa ainda é lançado');
  const thr = mk(); thr.cp.spawn = function () { throw Object.assign(new Error('spawn EPERM'), { code: 'EPERM' }); };
  spawnlog.install({ env: { RDR_DEBUG_SPAWN: '1' }, cp: thr.cp, log: () => {} });
  let e2 = null; try { thr.cp.spawn('x'); } catch (e) { e2 = e; }
  h.ok(e2 && e2.code === 'EPERM', 'a exceção do original (spawn EPERM) sobe igual');
  const sym = Symbol('custom'); const withSym = mk(); withSym.cp.execFile[sym] = 'valor';
  spawnlog.install({ env: { RDR_DEBUG_SPAWN: '1' }, cp: withSym.cp, log: () => {} });
  h.ok(withSym.cp.execFile[sym] === 'valor', 'propriedades-símbolo do original (util.promisify.custom) são mantidas');

  h.title('restore');
  const rest = mk(); const orig = rest.cp.spawn;
  const c3 = spawnlog.install({ env: { RDR_DEBUG_SPAWN: '1' }, cp: rest.cp, log: () => {} });
  h.ok(rest.cp.spawn !== orig, 'ligado troca a função');
  c3.restore(); h.ok(rest.cp.spawn === orig && !rest.cp.__rdrSpawnLog, 'restore devolve a função original e permite ligar de novo');

  // ---------- com o child_process de verdade ----------
  h.title('child_process real');
  const lg = []; const real = spawnlog.install({ env: { RDR_DEBUG_SPAWN: '1' }, cp: realCp, log: (m) => lg.push(m) });
  const out = realCp.execFileSync(process.execPath, ['-p', '"ok-" + 40 + 2'], { encoding: 'utf8', windowsHide: true }).trim();
  real.restore();
  h.ok(out === 'ok-402', 'um programa de verdade roda normalmente com o registro ligado', out);
  h.ok(lg.some((l) => /execFileSync node(\.exe)? /.test(l) && /spawnlog\.test\.js:\d+/.test(l)), 'e a linha traz o programa e a origem', lg.join('\n'));

  // ---------- painel de verdade ----------
  if (!h.IS_WIN) { h.skip('painel real: o registro é conferido no Windows (schtasks)'); return; }
  h.title('painel real com RDR_DEBUG_SPAWN=1');
  const dbg = await h.startServer({ env: { RDR_DEBUG_SPAWN: '1' } });
  await dbg.call('GET', '/api/autostart'); // no Windows roda "schtasks /Query"
  await h.waitFor(() => /\[spawn #\d+\]/.test(dbg.stdout()), 5000);
  const o1 = dbg.stdout();
  h.ok(/Registro de lançamentos de processos ligado/.test(o1), 'o painel avisa que o registro está ligado');
  h.ok(/\[spawn #\d+\] execFile schtasks \/Query \/TN RDR Local ← .*core\.js:\d+ < .*autostart\.js:\d+/.test(o1), 'GET /api/autostart aparece como schtasks, vindo de core.js < autostart.js', (o1.match(/\[spawn[^\n]*/g) || []).join('\n'));
  dbg.stop();
  const quiet = await h.startServer();
  await quiet.call('GET', '/api/autostart');
  h.ok(!/\[spawn #/.test(quiet.stdout()) && !/Registro de lançamentos/.test(quiet.stdout()), 'sem a variável, o painel não grava nenhuma linha de lançamento');
});
