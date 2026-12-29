// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 RDR Digital - https://github.com/RDRdigitalFloripa/rdrlocalserver
'use strict';
/**
 * Diagnóstico de processos: com RDR_DEBUG_SPAWN=1, cada programa que o painel lança (powershell, cmd, pg_ctl, netstat…)
 * ganha uma linha no panel.log com a origem (quem pediu) e o contador do programa. Só registra: não muda o comportamento.
 * Precisa ser instalado ANTES de qualquer módulo que faça `const { spawn } = require('child_process')`.
 *
 *   [21:05:12] [spawn #14] execFile powershell.exe -NoProfile -NonInteractive … ← core.js:147 < doctor.js:90 < server.js:123
 */
const path = require('path');

const METHODS = ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork'];
const ROOT = path.resolve(__dirname, '..');

/** Primeiras linhas da pilha que são do projeto (arquivo:linha), da chamada mais próxima para a mais distante. */
function origin(stack, max = 4) {
  const out = [];
  for (const l of String(stack || '').split('\n').slice(1)) {
    const m = /\(?((?:[A-Za-z]:)?[^():]+):(\d+):\d+\)?\s*$/.exec(l.trim());
    if (!m) continue;
    const file = m[1].replace(/^file:\/\//, '');
    if (file.startsWith('node:') || /node_modules/.test(file) || /spawnlog\.js$/.test(file)) continue;
    if (!path.resolve(file).startsWith(ROOT)) continue;
    const tag = `${path.basename(file)}:${m[2]}`;
    if (out[out.length - 1] !== tag) out.push(tag);
    if (out.length >= max) break;
  }
  return out;
}

/** exec/execSync recebem uma linha de comando: separa o programa (pode estar entre aspas, com espaços no caminho) do resto. */
function splitLine(line) {
  const t = String(line || '').trim();
  const q = /^"([^"]*)"\s*(.*)$/.exec(t);
  if (q) return { prog: q[1], rest: q[2] };
  const i = t.search(/\s/);
  return i < 0 ? { prog: t, rest: '' } : { prog: t.slice(0, i), rest: t.slice(i).trim() };
}

/** "powershell.exe" a partir de qualquer forma de chamada (caminho completo, aspas, comando com argumentos). */
function programName(fn, cmd) {
  const c = (fn === 'exec' || fn === 'execSync') ? splitLine(cmd).prog : String(cmd || '');
  return path.basename(c.replace(/\\/g, '/')).replace(/^"|"$/g, '');
}

function argText(fn, cmd, args) {
  let t = (fn === 'exec' || fn === 'execSync') ? splitLine(cmd).rest
    : (Array.isArray(args) ? args.map(String).join(' ') : '');
  t = t.replace(/\s+/g, ' ').trim();
  return t.length > 90 ? t.slice(0, 90) + '…' : t;
}

/**
 * Liga o registro. Devolve o controle ({ stats, restore }) ou null se não estiver ligado.
 * `cp`, `env` e `log` são injetáveis para os testes; em uso real: child_process, process.env e core.log (carregado só na hora de gravar).
 */
function install(opts = {}) {
  const env = opts.env || process.env;
  if (env.RDR_DEBUG_SPAWN !== '1') return null;
  const cp = opts.cp || require('child_process');
  if (cp.__rdrSpawnLog) return cp.__rdrSpawnLog;
  const log = opts.log || ((m) => require('./core').log(m));
  const stats = new Map(); // programa → quantos lançamentos
  const originals = {};
  let n = 0;
  for (const fn of METHODS) {
    const orig = cp[fn];
    if (typeof orig !== 'function') continue;
    originals[fn] = orig;
    const wrapped = function (cmd, ...rest) {
      try {
        const name = programName(fn, cmd);
        const args = Array.isArray(rest[0]) ? rest[0] : [];
        stats.set(name, (stats.get(name) || 0) + 1);
        n += 1;
        const from = origin(new Error().stack);
        log(`[spawn #${n}] ${fn} ${name}${argText(fn, cmd, args) ? ' ' + argText(fn, cmd, args) : ''} ← ${from.join(' < ') || '(origem fora do projeto)'}`);
      } catch (_) { /* o registro nunca atrapalha o lançamento */ }
      return orig.call(this, cmd, ...rest);
    };
    for (const s of Object.getOwnPropertySymbols(orig)) wrapped[s] = orig[s]; // mantém util.promisify.custom
    cp[fn] = wrapped;
  }
  const ctl = {
    stats: () => Object.fromEntries(stats),
    count: () => n,
    restore() { for (const fn of Object.keys(originals)) cp[fn] = originals[fn]; delete cp.__rdrSpawnLog; },
  };
  Object.defineProperty(cp, '__rdrSpawnLog', { value: ctl, configurable: true, enumerable: false });
  try { log('Registro de lançamentos de processos ligado (RDR_DEBUG_SPAWN=1).'); } catch (_) { /* ok */ }
  return ctl;
}

module.exports = { install, origin, programName, argText };
