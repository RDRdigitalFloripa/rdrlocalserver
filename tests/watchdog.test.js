// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 RDR Digital - https://github.com/RDRdigitalFloripa/rdrlocalserver
'use strict';
/**
 * Notificações em excesso de "O painel tinha parado e foi religado" (E1).
 * Evidência (tray.log): centenas de "painel fora do ar, religando" e poucos "painel iniciado". O vigia testava a porta UMA vez
 * (limite de 0,5 s) e mostrava o balão mesmo quando o Start-Server não religava nada porque o painel já tinha voltado; sem
 * carência depois de religar (o painel leva mais de 6 s para subir) e com a porta 7070 fixa.
 * As regras do vigia ficam em installer/watchdog.ps1 (puras, sem tela nem rede) e são testadas aqui com o PowerShell de verdade.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { EventEmitter } = require('events');
const h = require('./lib/harness');

const read = (f) => fs.readFileSync(path.join(h.ROOT, f), 'utf8');

/** Roda um script do PowerShell 5.1 e devolve o JSON que ele imprimir. */
function ps(script) {
  const f = path.join(h.tmp('ps'), 'cenarios.ps1'); fs.writeFileSync(f, script, 'utf8');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  if (r.status !== 0) throw new Error('PowerShell falhou: ' + (r.stderr || r.stdout).slice(0, 600));
  return JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
}
const list = (x) => [].concat(x === null || x === undefined ? [] : x); // o PowerShell tira o colchete de lista com 1 item

h.run(async () => {
  h.title('1) arquivos do instalador');
  const tray = read('installer/tray.ps1'); const stop = read('installer/stop.ps1'); const build = read('installer/build.sh');
  h.ok(fs.existsSync(path.join(h.ROOT, 'installer', 'watchdog.ps1')), 'installer/watchdog.ps1 existe (regras do vigia)');
  h.ok(/watchdog\.ps1/.test(tray) && /Step-Watch/.test(tray), 'tray.ps1 usa as regras do watchdog.ps1');
  h.ok(/watchdog\.ps1/.test(build), 'build.sh copia o watchdog.ps1 para o instalador (sem isso o tray.ps1 instalado quebraria)');
  h.ok(/panel\.port/.test(tray) && /panel\.port/.test(stop), 'tray.ps1 e stop.ps1 leem a porta do arquivo panel.port');
  h.ok(!/\$port\s*=\s*7070/.test(tray) && !/127\.0\.0\.1:7070/.test(stop) && !/'127\.0\.0\.1',\s*7070/.test(stop), 'a porta 7070 não está mais fixa no código (só como padrão do Read-PanelPort)');

  if (process.platform !== 'win32') { h.skip('regras do vigia (PowerShell) rodam só no Windows'); } else {
    const ROOT = h.ROOT.replace(/'/g, "''");
    const HEAD = `$ErrorActionPreference = 'Stop'\n. '${ROOT}\\installer\\watchdog.ps1'\n$t0 = Get-Date '2026-01-01T10:00:00'\n`
      + `function Run($seq) {\n  $st = New-WatchState; $acts = @()\n  foreach ($p in $seq) { $r = Step-Watch $st ([bool]$p[1]) $t0.AddSeconds($p[0]); $st = $r.State\n    foreach ($a in $r.Actions) { $acts += [pscustomobject]@{ at = $p[0]; act = $a.Do; icon = $a.Icon; text = $a.Text } } }\n  return @{ acts = $acts; restarts = $st.Restarts.Count; gaveUp = $st.GaveUp }\n}\n`
      // cada item é um par (segundos, vivo); "return ,$array" impede o PowerShell de achatar a lista quando só há um item
      + `function Seq($from, $to, $alive) { $l = New-Object System.Collections.ArrayList; foreach ($i in ($from..$to)) { [void]$l.Add(@(($i * 6), $alive)) }; return ,$l.ToArray() }\n`
      + `function Dead($from, $to) { Seq $from $to $false }\nfunction Alive($from, $to) { Seq $from $to $true }\n`;
    const ACTS = (r) => list(r.acts);
    const count = (r, a) => ACTS(r).filter((x) => x.act === a).length;

    h.title('2) falha isolada da checagem NÃO religa nem avisa (a causa da maioria dos balões)');
    const o = ps(HEAD + `
$s1 = @(); foreach ($i in 0..19) { $s1 += ,@(($i * 6), (($i % 2) -eq 1)) }      # morto, vivo, morto, vivo...
$s1b = (Dead 0 0) + (Alive 1 10)                                                 # uma falha só e o painel responde
$s2 = (Alive (-3) (-1)) + (Dead 0 9) + (Alive 10 10)                             # cai de verdade e volta depois de 60 s
$s3 = (Dead 0 1) + (Alive 2 5)                                                   # cai, religa e volta em 12 s
$s4 = Dead 0 120                                                                 # nunca sobe (12 minutos)
$s5 = (Dead 0 9) + (Alive 10 32) + (Dead 33 42) + (Alive 43 43)                  # dois episódios separados
@{ s1 = (Run $s1); s1b = (Run $s1b); s2 = (Run $s2); s3 = (Run $s3); s4 = (Run $s4); s5 = (Run $s5) } | ConvertTo-Json -Depth 6 -Compress
`);
    h.ok(ACTS(o.s1).length === 0 && o.s1.restarts === 0, 'checagem que falha de vez em quando (morto/vivo/morto...): nenhuma religada, nenhum aviso', JSON.stringify(o.s1));
    h.ok(ACTS(o.s1b).length === 0, 'uma falha isolada seguida de resposta: nada acontece', JSON.stringify(o.s1b));

    h.title('3) queda de verdade: uma religada por vez, com carência, e um único aviso');
    h.ok(count(o.s2, 'restart') === 1 && ACTS(o.s2).find((x) => x.act === 'restart').at === 6, 'religa na 2ª checagem seguida que falha (12 s), não na primeira', JSON.stringify(ACTS(o.s2)));
    h.ok(count(o.s2, 'balloon') === 1 && ACTS(o.s2).find((x) => x.act === 'balloon').at === 60, 'um único aviso, só quando o painel volta (depois de mais de 30 s fora)', JSON.stringify(ACTS(o.s2)));
    h.ok(/religad/i.test(ACTS(o.s2).find((x) => x.act === 'balloon').text) && /60 s/.test(ACTS(o.s2).find((x) => x.act === 'balloon').text), 'o aviso diz quanto tempo o painel ficou fora', ACTS(o.s2).find((x) => x.act === 'balloon').text);
    h.ok(o.s2.restarts === 1, 'durante a carência de 45 s não religa de novo (antes religava a cada 6 s)', String(o.s2.restarts));
    h.ok(count(o.s3, 'restart') === 1 && count(o.s3, 'balloon') === 0, 'queda curta (voltou em menos de 30 s): religa e não incomoda com aviso', JSON.stringify(ACTS(o.s3)));
    h.ok(count(o.s5, 'restart') === 2 && count(o.s5, 'balloon') === 2, 'dois episódios separados: um aviso para cada, nunca mais de um por episódio', JSON.stringify(ACTS(o.s5)));

    h.title('4) painel que nunca sobe: desiste uma vez, com um único aviso de erro');
    h.ok(count(o.s4, 'restart') === 3 && count(o.s4, 'giveup') === 1 && o.s4.gaveUp === true, 'religa no máximo 3 vezes e desiste', JSON.stringify(ACTS(o.s4)));
    const gu = ACTS(o.s4).find((x) => x.act === 'giveup');
    h.ok(gu && gu.icon === 'Error' && /panel\.log/.test(gu.text), 'o aviso de desistência é de erro e cita o panel.log', gu && gu.text);
    h.ok(ACTS(o.s4).length === 4 && ACTS(o.s4).filter((x) => x.act === 'balloon').length === 0, 'depois de desistir não há mais nenhuma ação (4 no total, sem balão de "religado")', JSON.stringify(ACTS(o.s4).map((x) => x.act)));

    h.title('5) reinício pedido pelo usuário e porta do painel');
    const p = ps(HEAD + `
$st = New-WatchState; Set-WatchGrace $st $t0
$acts = @(); foreach ($sec in 6, 12, 18, 24, 30, 36, 42, 48, 54) { $r = Step-Watch $st $false $t0.AddSeconds($sec); foreach ($a in $r.Actions) { $acts += [pscustomobject]@{ at = $sec; act = $a.Do } } }
$d = Join-Path ([IO.Path]::GetTempPath()) ('rdr-port-' + [guid]::NewGuid()); New-Item -ItemType Directory -Path $d | Out-Null
function Port($txt) { $f = Join-Path $d 'p.port'; if ($null -eq $txt) { Remove-Item $f -ErrorAction SilentlyContinue } else { [IO.File]::WriteAllText($f, $txt) }; Read-PanelPort $f }
@{ acts = $acts; faltando = (Port $null); ok = (Port "7081"); crlf = (Port "7081\`r\`n"); letras = (Port "abc"); zero = (Port "0"); grande = (Port "70000"); vazio = (Port ""); frac = (Port "70.5") } | ConvertTo-Json -Compress
`);
    h.ok(list(p.acts).length === 1 && list(p.acts)[0].act === 'restart' && list(p.acts)[0].at === 54, 'depois de um reinício manual vale a carência: só religa se continuar fora do ar depois dela', JSON.stringify(p.acts));
    h.ok(p.faltando === 7070 && p.ok === 7081 && p.crlf === 7081, 'Read-PanelPort: lê a porta do arquivo; sem arquivo usa 7070', JSON.stringify(p));
    h.ok(p.letras === 7070 && p.zero === 7070 && p.grande === 7070 && p.vazio === 7070 && p.frac === 7070, 'Read-PanelPort: conteúdo inválido (texto, 0, acima de 65535, vazio, fracionado) volta para 7070', JSON.stringify(p));
  }

  h.title('6) o painel grava a porta real');
  const srv = await h.startServer();
  const pf = path.join(srv.home, 'config', 'panel.port');
  h.ok(fs.existsSync(pf) && fs.readFileSync(pf, 'utf8').trim() === String(srv.port), 'config/panel.port tem a porta em que o painel realmente está (e não a 7070 fixa)', fs.existsSync(pf) ? fs.readFileSync(pf, 'utf8') : 'arquivo não existe');
  srv.stop();

  h.title('7) o painel registra por que saiu');
  // pedido com um User-Agent identificável (é assim que o tray.ps1 e o stop.ps1 pedem)
  const srv2 = await h.startServer();
  await new Promise((res) => {
    const rq = require('http').request({ host: '127.0.0.1', port: srv2.port, path: '/api/quit', method: 'POST', headers: { 'X-RDR': '1', 'User-Agent': 'teste-vigia/9.9' } }, (r) => { r.resume(); r.on('end', res); });
    rq.on('error', res); rq.end();
  });
  const gone = await h.waitFor(() => srv2.child.exitCode !== null, 15000);
  h.ok(gone && srv2.child.exitCode === 0, 'o painel encerra com código 0 ao receber /api/quit', String(srv2.child.exitCode));
  const out = srv2.stdout();
  h.ok(/\/api\/quit/.test(out) && /teste-vigia\/9\.9/.test(out), 'o log diz que foi /api/quit e quem pediu (User-Agent)', out.slice(-400));
  h.ok(new RegExp(`encerrado \\(código 0, pid ${srv2.child.pid}\\)`, 'i').test(out), 'e registra o código de saída e o pid (para distinguir de uma segunda cópia que sai por porta ocupada)', out.slice(-400));

  h.title('8) tratamento de erros não capturados (lib/lifecycle.js)');
  const lifecycle = require('../lib/lifecycle');
  const mk = (over = {}) => {
    const proc = new EventEmitter(); const logs = []; const exits = []; let cleaned = 0;
    const lc = lifecycle.install({ proc, log: (m) => logs.push(m), cleanup: async () => { cleaned++; }, exit: (c) => exits.push(c), timeoutMs: 150, ...over });
    return { proc, logs, exits, lc, cleaned: () => cleaned };
  };
  let m = mk();
  m.proc.emit('uncaughtException', new Error('falha boba'));
  await h.sleep(60);
  h.ok(m.logs.some((l) => /Erro não tratado/.test(l) && /falha boba/.test(l)), 'erro não tratado: registra a mensagem e a pilha', m.logs.join(' | '));
  h.ok(m.cleaned() === 1 && m.exits.length === 1 && m.exits[0] === 1, 'e encerra de forma limpa (para os serviços) com código 1', JSON.stringify({ c: m.cleaned(), e: m.exits }));
  m.proc.emit('uncaughtException', new Error('segundo erro')); await h.sleep(60);
  h.ok(m.cleaned() === 1 && m.exits.length === 1 && m.logs.some((l) => /segundo erro/.test(l)), 'um segundo erro durante o encerramento é registrado, mas não repete a limpeza nem a saída');

  m = mk();
  m.proc.emit('unhandledRejection', new Error('rejeitada')); m.proc.emit('unhandledRejection', 'texto solto'); await h.sleep(60);
  h.ok(m.logs.some((l) => /rejeitada/.test(l)) && m.logs.some((l) => /texto solto/.test(l)) && m.exits.length === 0 && m.cleaned() === 0, 'promessa rejeitada sem tratamento: só registra (não derruba o painel e os bancos por causa disso)', JSON.stringify({ logs: m.logs, e: m.exits }));

  m = mk({ cleanup: () => new Promise(() => {}) }); // limpeza que nunca termina
  m.proc.emit('uncaughtException', new Error('trava')); await h.sleep(400);
  h.ok(m.exits.length === 1 && m.exits[0] === 1, 'se a limpeza travar, sai mesmo assim depois do prazo', JSON.stringify(m.exits));

  m = mk(); m.proc.emit('SIGTERM'); await h.sleep(60);
  h.ok(m.logs.some((l) => /SIGTERM/.test(l)) && m.exits[0] === 0 && m.cleaned() === 1, 'SIGTERM: registra o sinal e sai com código 0', JSON.stringify({ logs: m.logs, e: m.exits }));
  m = mk(); m.proc.emit('exit', 3);
  h.ok(m.logs.some((l) => /encerrado \(código 3, pid \d+\)/i.test(l)), 'o evento de saída registra o código', m.logs.join(' | '));
  m = mk(); m.lc.stop('/api/quit (UA x)', 0); await h.sleep(60);
  h.ok(m.logs.some((l) => /api\/quit \(UA x\)/.test(l)) && m.exits[0] === 0, 'stop(motivo) registra o motivo');
});
