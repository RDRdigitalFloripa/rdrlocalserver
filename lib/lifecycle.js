// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 RDR Digital - https://github.com/RDRdigitalFloripa/rdrlocalserver
'use strict';
/**
 * Saída do painel: registra a causa de toda saída (sinal, pedido do /api/quit, erro não tratado, código) para o panel.log
 * explicar por que o painel parou, e encerra de forma limpa (para os serviços) em vez de deixar bancos órfãos.
 * `proc`, `log`, `cleanup` e `exit` são injetáveis para testar sem derrubar o processo de verdade.
 */
const describe = (e) => (e && e.stack) || String(e);

function install({ proc = process, log, cleanup = async () => {}, exit = (c) => process.exit(c), timeoutMs = 25000 } = {}) {
  let closing = false;
  /** Encerra uma vez só: registra o motivo, para os serviços (até `timeoutMs`) e sai com `code`. */
  const stop = async (reason, code = 0) => {
    if (closing) return;
    closing = true;
    log(`Encerrando: ${reason}`);
    let timer;
    const guard = new Promise((res) => { timer = setTimeout(res, timeoutMs); if (timer.unref) timer.unref(); });
    try { await Promise.race([Promise.resolve().then(cleanup), guard]); } catch (e) { log('Falha ao parar os serviços: ' + ((e && e.message) || e)); }
    clearTimeout(timer);
    exit(code);
  };
  // Estado desconhecido depois de um erro não tratado: registra e sai limpo (o vigia da bandeja religa o painel).
  proc.on('uncaughtException', (e) => { log('Erro não tratado: ' + describe(e)); stop('erro não tratado', 1); });
  // Promessa rejeitada e esquecida (um temporizador, uma consulta): só registra. Derrubar o painel e os bancos por isso seria pior.
  proc.on('unhandledRejection', (r) => log('Promessa rejeitada sem tratamento: ' + describe(r)));
  proc.on('SIGINT', () => stop('SIGINT', 0));
  proc.on('SIGTERM', () => stop('SIGTERM', 0));
  // O pid distingue o painel de verdade de uma segunda cópia que sai logo (porta ocupada).
  proc.on('exit', (code) => log(`Painel encerrado (código ${code}, pid ${proc.pid || process.pid}).`));
  return { stop };
}

module.exports = { install };
