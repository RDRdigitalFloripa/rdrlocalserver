// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 RDR Digital - https://github.com/RDRdigitalFloripa/rdrlocalserver
'use strict';
/**
 * E2 (PowerShell/processos abrindo sem parar): o painel parado não pode lançar processo em laço.
 * Medido com RDR_DEBUG_SPAWN=1 num painel isolado: "pg_ctl status" a cada 4 s (sempre), "netstat -e" a cada 2 s (com a tela aberta)
 * e um PowerShell a CADA leitura de um segredo que o Windows não decifra.
 *   A) status do PostgreSQL sem processo (postmaster.pid + porta);  B) segredos: falha lembrada, tempo-limite, aquecimento num só PowerShell;
 *   C) painel de verdade ocioso: nenhum pg_ctl/netstat/powershell;  D) a tela só pede métricas quando está à vista.
 * Em A e B o child_process é trocado ANTES de carregar as libs: nenhum PowerShell de verdade roda.
 */
const fs = require('fs');
const net = require('net');
const path = require('path');
const { EventEmitter } = require('events');
const cp = require('child_process');
const h = require('./lib/harness');

const base = (c) => path.basename(String(c)).toLowerCase().replace(/\.exe$/, '');
const calls = [];
const state = { psMode: 'ok', warmReply: null, warmErr: false };
const record = (fn, cmd, args, opts) => calls.push({ fn, cmd: base(cmd), args: args || [], opts: opts || {} });
const count = (name, fn) => calls.filter((c) => c.cmd === name && (!fn || c.fn === fn)).length;
cp.spawnSync = (cmd, args, opts) => {
  record('spawnSync', cmd, args, opts);
  if (state.psMode === 'fail') return { status: 1, stdout: '', stderr: 'não decifra' };
  return { status: 0, stdout: 'valor-decifrado\n', stderr: '' };
};
cp.execFile = (cmd, args, opts, cb) => {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  record('execFile', cmd, args, opts);
  const child = new EventEmitter(); child.pid = 4242;
  let input = '';
  child.stdin = { on() {}, end(t) { input = String(t || ''); calls[calls.length - 1].input = input; } };
  process.nextTick(() => {
    if (base(cmd) === 'powershell' && opts && opts.encoding === 'utf8') { // aquecimento dos segredos
      if (state.warmErr) return cb(new Error('powershell travou'), '', '');
      return cb(null, state.warmReply === null ? '{}' : JSON.stringify(state.warmReply), '');
    }
    cb(null, Buffer.from(''), Buffer.from(''));
  });
  return child;
};
cp.spawn = (cmd, args, opts) => { record('spawn', cmd, args, opts); const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = 4243; c.kill = () => {}; c.unref = () => {}; return c; };
cp.execFileSync = (cmd, args, opts) => { record('execFileSync', cmd, args, opts); return Buffer.from(''); };

const listen = () => new Promise((res) => { const s = net.createServer((c) => c.end()); s.listen(0, '127.0.0.1', () => res(s)); });

h.run(async () => {
  const home = h.isolateHome();
  const core = require('../lib/core');
  const comps = require('../lib/components');
  const services = require('../lib/services');
  const { P } = core;

  // ---------- A) PostgreSQL sem processo ----------
  h.title('A) status do PostgreSQL sem lançar processo');
  const pgBin = comps.bins.pg('postgres'); fs.mkdirSync(path.dirname(pgBin), { recursive: true }); fs.writeFileSync(pgBin, 'x'); // "instalado"
  const pidFile = path.join(P.data, 'postgres', 'postmaster.pid'); fs.mkdirSync(path.dirname(pidFile), { recursive: true });
  const pidTxt = (pid, port) => `${pid}\n${path.dirname(pidFile)}\n1700000000\n${port}\n127.0.0.1\n  127.0.0.1\n 12345 678\nready   \n`;
  const before = calls.length;
  h.ok(h.IS_WIN === (process.platform === 'win32'), 'ambiente reconhecido');
  h.ok(await services.pgIsUp() === false, 'sem postmaster.pid: parado');
  const srv = await listen(); const port = srv.address().port;
  fs.writeFileSync(pidFile, pidTxt(process.pid, port));
  h.ok(await services.pgIsUp() === true, 'postmaster.pid com processo vivo e porta aceitando conexão: no ar');
  fs.writeFileSync(pidFile, pidTxt(process.pid, await h.freePort()));
  h.ok(await services.pgIsUp() === false, 'processo vivo mas a porta não responde (ainda subindo ou travado): parado');
  fs.writeFileSync(pidFile, pidTxt(2147483000, port));
  h.ok(await services.pgIsUp() === false, 'pid que não existe mais (arquivo velho de um desligamento brusco): parado');
  fs.writeFileSync(pidFile, 'lixo\n');
  h.ok(await services.pgIsUp() === false, 'arquivo sem pid válido: parado');
  fs.writeFileSync(pidFile, pidTxt(process.pid, port));
  await services.pgStatus();
  h.ok(services.isRunning('postgres') === true, 'pgStatus() atualiza o estado mostrado no painel (no ar)');
  fs.rmSync(pidFile);
  await services.pgStatus();
  h.ok(services.isRunning('postgres') === false, 'e volta a parado quando o postmaster.pid some');
  fs.writeFileSync(pidFile, pidTxt(process.pid, port));
  await h.sleep(4600); // passa pelo menos uma volta do laço de 4 s
  await services.pgStatus();
  const pgCalls = calls.slice(before).filter((c) => /pg_ctl|postgres|powershell|netstat/.test(c.cmd));
  h.ok(pgCalls.length === 0, 'nenhum pg_ctl/powershell/netstat foi lançado (nem pelo laço de 4 s)', JSON.stringify(pgCalls.map((c) => c.cmd)));
  srv.close();

  // ---------- B) segredos ----------
  h.title('B) segredos que não decifram não lançam PowerShell a cada leitura');
  if (!h.IS_WIN) { h.skip('B) a cifra DPAPI só existe no Windows'); return; }
  const SEC = path.join(P.root, 'config', 'secrets.json');
  const putSecrets = (o) => { fs.mkdirSync(path.dirname(SEC), { recursive: true }); fs.writeFileSync(SEC, JSON.stringify(o)); };
  const fresh = () => { delete require.cache[require.resolve('../lib/secrets')]; return require('../lib/secrets'); };
  const ps = () => count('powershell');

  putSecrets({ githubToken: 'dpapi:AAAA' }); state.psMode = 'fail';
  let sec = fresh(); let n0 = ps();
  const r3 = [sec.getProtected('githubToken'), sec.getProtected('githubToken'), sec.getProtected('githubToken')];
  h.ok(r3.every((x) => x === ''), 'segredo que não decifra devolve vazio');
  h.ok(ps() - n0 === 1, 'três leituras seguidas = um só PowerShell (a falha é lembrada)', `lançamentos=${ps() - n0}`);
  const last = calls.filter((c) => c.cmd === 'powershell' && c.fn === 'spawnSync').pop();
  h.ok(last.opts.timeout > 0 && last.opts.timeout <= 30000, 'o spawnSync tem tempo-limite (PowerShell travado não congela o painel para sempre)', JSON.stringify(last.opts.timeout));
  h.ok(last.opts.windowsHide === true, 'e continua escondido (windowsHide)');
  n0 = ps(); putSecrets({ githubToken: 'dpapi:BBBB' });
  sec.getProtected('githubToken'); h.ok(ps() - n0 === 1, 'valor guardado mudou: tenta de novo (uma vez)');
  const realNow = Date.now; n0 = ps();
  try { Date.now = () => realNow() + 6 * 60 * 1000; sec.getProtected('githubToken'); } finally { Date.now = realNow; }
  h.ok(ps() - n0 === 1, 'passados 5 minutos: tenta de novo (falha passageira não vira definitiva)');
  state.psMode = 'ok'; n0 = ps(); putSecrets({ githubToken: 'dpapi:CCCC' });
  h.ok(sec.getProtected('githubToken') === 'valor-decifrado', 'valor novo que decifra volta normalmente');
  sec.getProtected('githubToken'); sec.getProtected('githubToken');
  h.ok(ps() - n0 === 1, 'decifrou: fica na memória, as leituras seguintes não lançam nada');

  putSecrets({}); sec = fresh(); n0 = ps();
  sec.getProtected('naoExiste'); sec.getProtected('naoExiste');
  h.ok(ps() - n0 === 0, 'segredo que não existe nunca lança PowerShell');
  sec.setProtected('x', 'meu-segredo'); n0 = ps();
  h.ok(sec.getProtected('x') === 'meu-segredo' && ps() === n0, 'setProtected deixa o valor na memória (sem decifrar de novo)');

  h.title('B2) warm(): todos os segredos num único PowerShell, sem travar o painel');
  putSecrets({ githubToken: 'dpapi:AAA', smtpPassword: 'dpapi:BBB', 'sshkey:abc': 'dpapi:CCC', outro: 'plain:eHl6' });
  sec = fresh(); n0 = ps(); let e0 = count('powershell', 'execFile'); const s0 = count('powershell', 'spawnSync');
  state.warmReply = { githubToken: 'tok-1', smtpPassword: 'senha-2', 'sshkey:abc': 'chave-3' }; state.warmErr = false;
  const n = await sec.warm();
  h.ok(n === 3, 'warm() devolve quantos decifrou', String(n));
  h.ok(count('powershell', 'execFile') - e0 === 1, 'um único PowerShell (assíncrono) para os três segredos');
  const wc = calls.filter((c) => c.cmd === 'powershell' && c.fn === 'execFile').pop();
  const sent = JSON.parse(wc.input);
  h.ok(Object.keys(sent).sort().join() === 'githubToken,smtpPassword,sshkey:abc' && sent.githubToken === 'AAA' && !('outro' in sent), 'a entrada vai pela entrada padrão, só com os valores dpapi (sem o prefixo)', JSON.stringify(sent));
  h.ok(!wc.args.join(' ').includes('AAA'), 'e nunca pela linha de comando');
  h.ok(sec.getProtected('githubToken') === 'tok-1' && sec.getProtected('smtpPassword') === 'senha-2' && sec.getProtected('sshkey:abc') === 'chave-3', 'getProtected devolve o que o warm() decifrou');
  h.ok(count('powershell', 'spawnSync') === s0, 'e sem nenhum spawnSync (o painel não trava)');
  h.ok(await sec.warm() === 0 && count('powershell', 'execFile') - e0 === 1, 'warm() de novo não tem o que fazer: nenhum PowerShell');

  state.warmReply = { githubToken: 'tok-1' }; putSecrets({ githubToken: 'dpapi:AAA', smtpPassword: 'dpapi:BBB' }); sec = fresh();
  await sec.warm(); n0 = ps();
  h.ok(sec.getProtected('githubToken') === 'tok-1', 'o que decifrou está na memória');
  h.ok(sec.getProtected('smtpPassword') === '' && sec.getProtected('smtpPassword') === '' && ps() === n0, 'o que não decifrou fica lembrado como falha: nada de PowerShell por leitura');
  state.warmErr = true; putSecrets({ githubToken: 'dpapi:AAA' }); sec = fresh();
  h.ok(await sec.warm() === 0, 'PowerShell que falha: warm() devolve 0 sem estourar');
  state.warmErr = false; n0 = ps(); state.psMode = 'ok';
  h.ok(sec.getProtected('githubToken') === 'valor-decifrado' && ps() - n0 === 1, 'e a leitura normal ainda funciona como antes (cai no caminho síncrono)');
  putSecrets({}); sec = fresh(); e0 = count('powershell', 'execFile');
  h.ok(await sec.warm() === 0 && count('powershell', 'execFile') === e0, 'sem segredos guardados: warm() não lança nada');
  putSecrets({ a: 'plain:eHl6' }); sec = fresh();
  h.ok(await sec.warm() === 0 && count('powershell', 'execFile') === e0, 'só segredos "plain:": nada para decifrar');

  // ---------- C) painel de verdade ocioso ----------
  h.title('C) painel de verdade, ocioso: nenhum processo periódico');
  const rel = path.relative(home, comps.bins.pg('pg_ctl'));
  const srvr = await h.startServer({ env: { RDR_DEBUG_SPAWN: '1' }, setup: (hm) => { const f = path.join(hm, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); fs.writeFileSync(path.join(path.dirname(f), 'postgres.exe'), 'x'); } });
  const o0 = srvr.stdout().length;
  for (let i = 0; i < 5; i++) { await srvr.call('GET', '/api/state'); await h.sleep(1200); } // ~6 s: passa pelo laço de 4 s e simula a tela pedindo o estado
  const idle = srvr.stdout().slice(o0);
  const bad = (idle.match(/\[spawn #\d+\][^\n]*/g) || []).filter((l) => /pg_ctl|netstat|powershell/i.test(l));
  h.ok(bad.length === 0, 'ocioso com PostgreSQL "instalado": nenhum pg_ctl, netstat ou powershell em 6 s', bad.join('\n'));
  const all = srvr.stdout();
  h.ok(!/\[spawn #\d+\][^\n]*pg_ctl/i.test(all), 'nem na subida do painel');
  await srvr.call('GET', '/api/host-status'); await h.waitFor(() => /netstat/.test(srvr.stdout().slice(o0)), 4000);
  h.ok(/\[spawn #\d+\][^\n]*netstat/.test(srvr.stdout().slice(o0)), 'só quando a tela pede as métricas é que a rede é medida (netstat)');
  srvr.stop();

  // ---------- D) tela ----------
  h.title('D) a tela só pede métricas com o painel à vista');
  const js = fs.readFileSync(path.join(h.ROOT, 'public', 'app.js'), 'utf8');
  h.ok(/async function pollMetrics\(\)\s*\{\s*if \(page !== 'painel' \|\| document\.hidden\) return;/.test(js), 'pollMetrics sai sem pedir nada fora do painel ou com a aba escondida');
  h.ok(/if \(page === 'painel'\) \{ renderMetrics\(\); pollMetrics\(\);/.test(js), 'ao voltar para o painel as métricas são pedidas na hora');
  h.ok(/visibilitychange/.test(js), 'ao voltar para a aba também');
});
