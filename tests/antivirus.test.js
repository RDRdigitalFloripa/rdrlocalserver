// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 RDR Digital - https://github.com/RDRdigitalFloripa/rdrlocalserver
'use strict';
/**
 * Antivírus no Diagnóstico: lê a Central de Segurança do Windows e explica onde pôr as exclusões.
 * O caso que motivou: com o Kaspersky ativo o Defender fica desligado, e a exclusão criada nele não adianta.
 * As leituras da Central de Segurança são simuladas (RDR_FAKE_AV); só um teste lê a máquina de verdade, e só confere o formato.
 */
const h = require('./lib/harness');

h.run(async () => {
  h.isolateHome();
  const av = require('../lib/antivirus');
  const FOLDER = 'C:\\ProgramData\\RDRLocal\\bin';

  h.title('productState: ligado e em dia');
  h.ok(av.isOn(0x041000) === true, 'Kaspersky 0x041000 está ligado');
  h.ok(av.isOn(0x061100) === true, 'Defender 0x061100 está ligado');
  h.ok(av.isOn(0x060100) === false, 'Defender 0x060100 (outro antivírus assumiu) está desligado');
  h.ok(av.isOn(0x042000) === false, '0x042000 não conta como ligado');
  h.ok(av.isOn(0x040000) === false, '0x040000 está desligado');
  h.ok(av.isFresh(0x041000) === true && av.isFresh(0x041010) === false, 'o último byte diz se as definições estão em dia');
  h.ok(av.isOn('266240') === true && av.isOn(undefined) === false && av.isOn('x') === false, 'aceita número em texto e ignora lixo');
  h.ok(av.isDefender('Windows Defender') && av.isDefender('Microsoft Defender Antivirus') && !av.isDefender('Kaspersky') && !av.isDefender('Defenderx Pro'), 'reconhece o Defender pelo nome');

  h.title('parse');
  const kas = [{ displayName: 'Kaspersky', productState: 0x042000 }, { displayName: 'Kaspersky', productState: 0x041000 }, { displayName: 'Kaspersky', productState: 0x041000 }, { displayName: 'Windows Defender', productState: 0x060100 }];
  let l = av.parse(JSON.stringify(kas));
  h.ok(l.length === 2, 'junta os itens repetidos do mesmo antivírus pelo nome', JSON.stringify(l));
  h.ok(l.find((a) => a.name === 'Kaspersky').on === true && l.find((a) => a.name === 'Windows Defender').on === false, 'vale o que estiver ligado: Kaspersky sim, Defender não', JSON.stringify(l));
  h.ok(av.parse(JSON.stringify({ displayName: 'Windows Defender', productState: 0x061100 })).length === 1, 'um produto só vem como objeto, não como lista');
  h.ok(Array.isArray(av.parse('[]')) && av.parse('[]').length === 0 && av.parse('null').length === 0, 'lista vazia e null: nenhum antivírus');
  h.ok(av.parse('isso não é json') === null, 'texto que não é JSON: não sabe (null)');
  h.ok(av.parse(JSON.stringify([null, 5, 'x', { displayName: '', productState: 0x041000 }, { displayName: 'Sem estado' }, { displayName: 'Ok', productState: 0x041000 }])).map((a) => a.name).join() === 'Ok', 'ignora linhas sem nome ou sem estado');
  const sujo = av.parse(JSON.stringify([{ displayName: `Meu\u0000 AV\n${'x'.repeat(200)}`, productState: 0x041000 }]));
  h.ok(sujo[0].name.length <= 60 && !/[\u0000-\u001f]/.test(sujo[0].name), 'o nome vem limpo: sem caracteres de controle e com no máximo 60', sujo[0].name);
  h.ok(av.parse(JSON.stringify([{ displayName: 'Velho', productState: 0x041010 }]))[0].fresh === false, 'marca definições desatualizadas');

  h.title('describe: Kaspersky ligado, Defender desligado (o caso real)');
  let d = av.describe(av.parse(JSON.stringify(kas)), { blocked: ['Tailwind CSS'], folder: FOLDER });
  h.ok(d.status === 'warn', 'com componente bloqueado: aviso', d.status);
  h.ok(/Bloqueado agora: Tailwind CSS/.test(d.detail) && /Antivírus ativo: Kaspersky/.test(d.detail), 'diz o que está bloqueado e qual antivírus está ativo', d.detail);
  h.ok(/Defender fica desligado/.test(d.detail) && /não valem/.test(d.detail), 'explica que as exclusões do Defender não valem', d.detail);
  h.ok(d.detail.includes(FOLDER) && /exclusões do Kaspersky/.test(d.detail) && /quarentena/.test(d.detail), 'manda excluir a pasta no Kaspersky e restaurar da quarentena', d.detail);
  d = av.describe(av.parse(JSON.stringify(kas)), { blocked: [], folder: FOLDER });
  h.ok(d.status === 'ok' && !/Bloqueado agora/.test(d.detail) && d.detail.includes(FOLDER), 'sem bloqueio: só informa, sem aviso', d.status);

  h.title('describe: só o Defender, os dois ligados, nenhum');
  const def = av.parse(JSON.stringify([{ displayName: 'Windows Defender', productState: 0x061100 }]));
  d = av.describe(def, { blocked: [], folder: FOLDER });
  h.ok(d.status === 'ok' && /Microsoft Defender ativo/.test(d.detail) && /Segurança do Windows/.test(d.detail) && d.detail.includes(FOLDER), 'Defender: aponta a Segurança do Windows e a pasta', d.detail);
  d = av.describe(def, { blocked: ['Tailwind CSS', 'Cloudflared'], folder: FOLDER });
  h.ok(d.status === 'warn' && /Tailwind CSS, Cloudflared/.test(d.detail), 'lista todos os bloqueados', d.detail);
  const both = av.parse(JSON.stringify([{ displayName: 'Windows Defender', productState: 0x061100 }, { displayName: 'Avast', productState: 0x041000 }]));
  d = av.describe(both, { blocked: [], folder: FOLDER });
  h.ok(/Avast \(e o Microsoft Defender\)/.test(d.detail) && !/fica desligado/.test(d.detail), 'Defender e outro ligados: cita os dois e não diz que o Defender está desligado', d.detail);
  d = av.describe([], { blocked: [], folder: FOLDER });
  h.ok(d.status === 'ok' && /Nenhum antivírus ativo/.test(d.detail), 'nenhum antivírus ativo: ok, nada a liberar', d.detail);
  d = av.describe([], { blocked: ['Tailwind CSS'], folder: FOLDER });
  h.ok(d.status === 'warn' && /SmartScreen/.test(d.detail) && /Smart App Control/.test(d.detail), 'bloqueado sem antivírus: aponta SmartScreen e Smart App Control', d.detail);
  d = av.describe(av.parse(JSON.stringify(kas)), {});
  h.ok(/a pasta do RDR Local/.test(d.detail), 'sem a pasta informada, usa um texto genérico', d.detail);

  h.title('detect');
  process.env.RDR_FAKE_AV = JSON.stringify(kas);
  l = await av.detect();
  h.ok(l && l.length === 2 && l[0].name === 'Kaspersky', 'RDR_FAKE_AV (só para testes) substitui a leitura do Windows', JSON.stringify(l));
  delete process.env.RDR_FAKE_AV;
  if (h.IS_WIN) {
    const real = await av.detect({ force: true });
    h.ok(real === null || (Array.isArray(real) && real.every((a) => typeof a.name === 'string' && typeof a.on === 'boolean')), 'leitura de verdade: lista bem formada (ou null onde não há Central de Segurança)', JSON.stringify(real));
    if (real) h.ok((await av.detect()) === real, 'segunda leitura vem do cache (mesmo objeto), sem lançar outro PowerShell');
  } else {
    h.ok((await av.detect()) === null, 'fora do Windows: não sabe (null)');
  }

  // ---------- painel de verdade ----------
  if (!h.IS_WIN) { h.skip('Diagnóstico no painel real: conferido no Windows'); return; }
  h.title('Diagnóstico do painel com o Kaspersky simulado');
  const srv = await h.startServer({ env: { RDR_FAKE_AV: JSON.stringify(kas) } });
  const r = await srv.call('GET', '/api/doctor');
  const item = (r.j.checks || []).find((c) => c.id === 'av');
  h.ok(r.status === 200 && item, 'o Diagnóstico traz o item "Antivírus"', r.raw.slice(0, 200));
  h.ok(item && item.group === 'Ambiente' && item.label === 'Antivírus' && item.status === 'ok', 'no grupo Ambiente; ok quando nada está bloqueado', JSON.stringify(item));
  h.ok(item && /Antivírus ativo: Kaspersky/.test(item.detail) && item.detail.includes(require('path').join(srv.home, 'bin')), 'cita o Kaspersky e a pasta bin do RDR Local deste painel', item && item.detail);
  srv.stop();

  h.title('Diagnóstico com o Tailwind realmente bloqueado (marcador na pasta bin)');
  const path = require('path');
  const blk = await h.startServer({
    env: { RDR_FAKE_AV: JSON.stringify(kas) },
    setup: (home) => h.write(path.join(home, 'bin', 'tailwindcss', 'tailwindcss.exe.bloqueado'), JSON.stringify({ tag: 'v4.3.5', sha256: 'x', at: new Date().toISOString() })),
  });
  const r3 = await blk.call('GET', '/api/doctor');
  const i3 = (r3.j.checks || []).find((c) => c.id === 'av');
  h.ok(i3 && i3.status === 'warn' && /Bloqueado agora: Tailwind CSS\./.test(i3.detail), 'componente bloqueado: o item do antivírus vira aviso e cita o Tailwind CSS', JSON.stringify(i3));
  h.ok(i3 && /exclusões do Kaspersky/.test(i3.detail), 'e manda excluir a pasta no antivírus que está ativo', i3 && i3.detail);
  h.ok(r3.j.summary.warn >= 1 && (r3.j.checks || []).some((c) => c.id === 'comp-tailwindcss' && /bloqueado pelo Windows ou pelo antivírus/.test(c.label)), 'o resumo conta o aviso e a linha do componente também diz "bloqueado"', JSON.stringify(r3.j.summary));
  blk.stop();

  h.title('Diagnóstico sem antivírus detectável');
  const semFake = await h.startServer({ env: { RDR_FAKE_AV: '[]' } });
  const r2 = await semFake.call('GET', '/api/doctor');
  const i2 = (r2.j.checks || []).find((c) => c.id === 'av');
  h.ok(i2 && i2.status === 'ok' && /Nenhum antivírus ativo/.test(i2.detail), 'lista vazia: "Nenhum antivírus ativo", sem aviso', JSON.stringify(i2));
  semFake.stop();
});
