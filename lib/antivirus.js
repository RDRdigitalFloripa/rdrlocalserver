// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 RDR Digital - https://github.com/RDRdigitalFloripa/rdrlocalserver
'use strict';
/**
 * Antivírus ativos no Windows, lidos da Central de Segurança (root/SecurityCenter2). Só leitura.
 * Serve ao Diagnóstico: quando há outro antivírus, o Microsoft Defender fica desligado e as exclusões que a pessoa
 * cria na Segurança do Windows não valem. Roda só quando o Diagnóstico pede (um PowerShell, com cache de 10 minutos).
 */
const core = require('./core');

const TTL = 10 * 60 * 1000;
let cache = null; // { at, list }
let pending = null;

/**
 * productState: três bytes. O do meio diz se está ligado (0x10) e o último se as definições estão em dia (0x00).
 * Ex.: 0x061100 Defender ligado, 0x060100 Defender desligado (outro antivírus assumiu), 0x041000 Kaspersky ligado.
 */
const isOn = (state) => ((Number(state) >> 8) & 0x10) !== 0;
const isFresh = (state) => (Number(state) & 0xff) === 0;
const isDefender = (name) => /\b(windows|microsoft) defender\b/i.test(name);
const clean = (s) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

/**
 * "Select-Object displayName,productState | ConvertTo-Json" devolve um objeto (1 produto) ou uma lista.
 * O Windows registra vários itens para o mesmo antivírus: junta pelo nome e vale o que estiver ligado.
 */
function parse(raw) {
  let data;
  try { data = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (_) { return null; }
  if (data == null) return [];
  const rows = Array.isArray(data) ? data : [data];
  const byName = new Map();
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const name = clean(r.displayName);
    if (!name || !Number.isFinite(Number(r.productState))) continue;
    const key = name.toLowerCase();
    const cur = byName.get(key) || { name, on: false, fresh: true, defender: isDefender(name) };
    if (isOn(r.productState)) { cur.on = true; if (!isFresh(r.productState)) cur.fresh = false; }
    byName.set(key, cur);
  }
  return [...byName.values()];
}

const SCRIPT = 'Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct -ErrorAction Stop | Select-Object displayName,productState | ConvertTo-Json -Compress';

/** Lista de { name, on, fresh, defender } ou null quando não dá para saber (fora do Windows, edição sem Central de Segurança, erro). */
async function detect({ force = false } = {}) {
  if (process.env.RDR_FAKE_AV) return parse(process.env.RDR_FAKE_AV); // só para testes
  if (!core.IS_WIN) return null;
  if (!force && cache && Date.now() - cache.at < TTL) return cache.list;
  if (pending) return pending;
  pending = (async () => {
    try {
      const r = await core.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { timeout: 15000 });
      if (!r.ok) return null;
      const list = parse(r.out);
      if (list) cache = { at: Date.now(), list };
      return list;
    } catch (_) { return null; } finally { pending = null; }
  })();
  return pending;
}

/** Texto do Diagnóstico. `blocked`: nomes dos componentes que o Windows está barrando agora. `folder`: onde o RDR Local guarda o que baixa. */
function describe(list, { blocked = [], folder = '' } = {}) {
  const active = list.filter((a) => a.on);
  const others = active.filter((a) => !a.defender);
  const defender = active.some((a) => a.defender);
  const isBlocked = blocked.length > 0;
  const status = isBlocked ? 'warn' : 'ok';
  const now = isBlocked ? `Bloqueado agora: ${blocked.join(', ')}. ` : '';
  const where = folder ? `a pasta ${folder}` : 'a pasta do RDR Local';

  if (others.length) {
    const names = others.map((a) => a.name).join(', ');
    const main = others[0].name;
    return {
      status,
      detail: `${now}Antivírus ativo: ${names}${defender ? ' (e o Microsoft Defender)' : ''}. `
        + (defender ? '' : 'Com outro antivírus ativo o Microsoft Defender fica desligado, então as exclusões da Segurança do Windows não valem. ')
        + `Se um programa baixado pelo RDR Local for bloqueado ou sumir (quarentena), adicione ${where} às exclusões do ${main}, restaure o arquivo da quarentena e instale de novo.`,
    };
  }
  if (defender) {
    return {
      status,
      detail: `${now}Microsoft Defender ativo. Se um programa baixado pelo RDR Local for bloqueado ou sumir, adicione ${where} em Segurança do Windows > Proteção contra vírus e ameaças > Exclusões e instale de novo.`,
    };
  }
  return {
    status,
    detail: isBlocked
      ? `${now}Nenhum antivírus ativo registrado no Windows; quem barra é o SmartScreen, o Smart App Control ou o Acesso controlado a pastas. Libere ${where} e instale de novo.`
      : 'Nenhum antivírus ativo registrado no Windows (nada a liberar).',
  };
}

module.exports = { detect, parse, describe, isOn, isFresh, isDefender, clean };
