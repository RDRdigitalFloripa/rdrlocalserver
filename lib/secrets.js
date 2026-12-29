// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 RDR Digital - https://github.com/RDRdigitalFloripa/rdrlocalserver
'use strict';
/**
 * Segredos (token do Telegram, URL de webhook…) ficam em config/secrets.json, FORA do config.json:
 * não entram na exportação de configuração, não aparecem na API e o arquivo é restrito ao usuário atual.
 * (Credenciais de nuvem ficam no rclone.conf, também restrito.)
 */
const fs = require('fs');
const path = require('path');
const { execFile, spawnSync } = require('child_process');
const { P, IS_WIN } = require('./core');

const FILE = path.join(P.root, 'config', 'secrets.json');

/** Restringe o arquivo ao usuário atual (Windows: icacls; Linux/macOS: chmod 600). Melhor esforço. */
function harden(file) {
  if (!IS_WIN) { try { fs.chmodSync(file, 0o600); } catch (_) { /* ok */ } return; }
  const user = process.env.USERNAME; if (!user) return;
  execFile('icacls', [file, '/inheritance:r', '/grant:r', `${user}:(F)`], { windowsHide: true }, () => {});
}
function read() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (_) { return {}; } }
function write(obj) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(obj, null, 2), { mode: 0o600 });
  harden(FILE);
}
const get = (k) => read()[k] || '';
function set(k, v) { const o = read(); if (v) o[k] = v; else delete o[k]; write(o); }


/**
 * Valores sensíveis (token do GitHub): no Windows são cifrados com DPAPI (só o seu usuário do Windows decifra, nesta máquina);
 * em Linux/macOS (modo desenvolvimento) ficam só ofuscados em base64 num arquivo 0600.
 * O texto vai pela entrada padrão do PowerShell, nunca pela linha de comando.
 */
// timeout: o spawnSync trava o painel inteiro enquanto o PowerShell não responde (antivírus analisando, máquina ocupada); sem limite, o ícone da bandeja achava que o painel tinha caído.
const ps = (script, input) => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { input, encoding: 'utf8', windowsHide: true, timeout: 20000 });
function protect(text) {
  if (!IS_WIN) return 'plain:' + Buffer.from(String(text)).toString('base64');
  const r = ps('[Console]::In.ReadToEnd().Trim() | ConvertTo-SecureString -AsPlainText -Force | ConvertFrom-SecureString', String(text));
  if (r.status !== 0 || !r.stdout.trim()) throw new Error('Não consegui proteger o segredo com o Windows (DPAPI).');
  return 'dpapi:' + r.stdout.trim();
}
function unprotect(v) {
  const s = String(v || '');
  if (s.startsWith('plain:')) return Buffer.from(s.slice(6), 'base64').toString('utf8');
  if (!s.startsWith('dpapi:') || !IS_WIN) return '';
  const r = ps('$s = [Console]::In.ReadToEnd().Trim() | ConvertTo-SecureString; [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))', s.slice(6));
  return r.status === 0 ? r.stdout.replace(/\r?\n$/, '') : '';
}
const memo = new Map();
/**
 * Segredo guardado que o Windows não decifra (outro usuário, outra máquina, PowerShell travado) NÃO pode lançar um PowerShell a cada
 * leitura: lembramos a falha por 5 minutos (e só para o MESMO valor guardado) antes de tentar de novo.
 */
const FAIL_TTL_MS = 5 * 60 * 1000;
const failed = new Map(); // chave -> { raw, t }
function getProtected(k) {
  if (memo.has(k)) return memo.get(k);
  const raw = get(k);
  const f = failed.get(k);
  if (f && f.raw === raw && Date.now() - f.t < FAIL_TTL_MS) return '';
  const v = unprotect(raw);
  if (v) { memo.set(k, v); failed.delete(k); } else if (raw) failed.set(k, { raw, t: Date.now() });
  return v;
}
function setProtected(k, v) { memo.delete(k); failed.delete(k); if (!v) { set(k, ''); return; } set(k, protect(v)); memo.set(k, v); }

/**
 * Decifra TODOS os segredos pendentes de uma vez, num único PowerShell e SEM travar o painel (execFile assíncrono),
 * e deixa o resultado na memória: as leituras seguintes (getProtected) já não lançam nada. Devolve quantos decifrou.
 */
function warm() {
  if (!IS_WIN) return Promise.resolve(0);
  const pend = Object.entries(read()).filter(([k, v]) => String(v).startsWith('dpapi:') && !memo.has(k));
  if (!pend.length) return Promise.resolve(0);
  const input = JSON.stringify(Object.fromEntries(pend.map(([k, v]) => [k, String(v).slice(6)])));
  const script = '$ErrorActionPreference = \'SilentlyContinue\'; $i = [Console]::In.ReadToEnd() | ConvertFrom-Json; $o = [ordered]@{}; '
    + 'foreach ($p in $i.PSObject.Properties) { try { $s = $p.Value | ConvertTo-SecureString -ErrorAction Stop; '
    + '$o[$p.Name] = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)) } catch {} }; $o | ConvertTo-Json -Compress';
  return new Promise((resolve) => {
    let child;
    try {
      child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 30000, encoding: 'utf8', maxBuffer: 1 << 20 }, (err, out) => {
        if (err) return resolve(0); // quem precisar do segredo tenta pelo caminho normal (getProtected)
        let o = {}; try { o = JSON.parse(String(out).trim() || '{}'); } catch (_) { return resolve(0); }
        let n = 0; const now = read();
        for (const [k] of pend) {
          if (o[k]) { memo.set(k, String(o[k])); failed.delete(k); n++; } else failed.set(k, { raw: now[k], t: Date.now() });
        }
        resolve(n);
      });
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    } catch (_) { resolve(0); }
  });
}

module.exports = { read, get, set, harden, getProtected, setProtected, warm, FILE };
