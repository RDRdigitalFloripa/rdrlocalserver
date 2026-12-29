// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 RDR Digital - https://github.com/RDRdigitalFloripa/rdrlocalserver
'use strict';
/**
 * Qual tarefa o painel de tarefas mostra. Regra pura (sem tela), usada pela página e pelos testes.
 * A página consulta o painel a cada 2 s; uma tarefa curta ("Instalar tudo" com quase tudo pronto) pode começar e terminar
 * entre duas consultas e nunca aparecer "em andamento". Por isso, quando surge uma tarefa que a tela ainda não tinha visto,
 * ela passa a ser a mostrada, mesmo que o usuário tenha fechado o painel da anterior.
 *
 * st = { shown, newest, dismissed: Set }  ->  { job, hidden, shown, newest, dismissed }
 * (devolve uma cópia do Set; quem chama grava o resultado de volta)
 */
(function (root) {
  function pickJob(jobs, st) {
    const dismissed = new Set(st.dismissed || []);
    let shown = st.shown == null ? null : st.shown;
    const newest = jobs.length ? jobs[jobs.length - 1].id : null;
    if (newest !== null && newest !== st.newest) { shown = newest; dismissed.delete(newest); } // tarefa nova: mostrar
    const running = jobs.find((j) => j.status === 'running');
    const job = running || (shown !== null && jobs.find((j) => j.id === shown)) || [...jobs].reverse().find((j) => !dismissed.has(j.id)) || null;
    const hidden = !job || (dismissed.has(job.id) && !running);
    return { job, hidden, shown: job ? job.id : shown, newest: newest === null ? st.newest : newest, dismissed };
  }
  const api = { pickJob };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.rdrJobView = api;
}(typeof self !== 'undefined' ? self : this));
