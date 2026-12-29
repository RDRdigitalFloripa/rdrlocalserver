# Túneis e Webhooks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Entregar módulo de Túneis e Webhooks integrado ao RDR Local v1.14.0, mantendo sites existentes e protegendo exposição pública por autorização explícita.

**Architecture:** Adicionar `lib/tunnels.js` como camada de domínio e adaptador Cloudflare; integrar API em `server.js`, UI vanilla em `public/index.html`/`public/app.js`/`public/style.css`, e catálogo Cloudflared em `components.js`. Configuração não secreta usa `cfg.tunnels`; credenciais ficam em `secrets.js`. Quick Tunnel atual permanece compatível.

**Tech Stack:** Node.js >=18, módulos CommonJS sem dependência npm, HTTP nativo, processos filhos existentes, testes Node em `tests/`.

**Spec:** `docs/superpowers/specs/2026-12-28-tuneis-webhooks-design.md`

## Global Constraints

- Sem dependências npm novas.
- Reutilizar `cfg.sites`; não criar cadastro redundante de projetos.
- Usar executáveis absolutos `comps.bins.cloudflared()` e caminhos resolvidos pelo núcleo.
- Credenciais nunca em `config.json`, API, logs ou histórico; usar DPAPI por `secrets.js`.
- Endpoints não ficam públicos sem habilitação explícita e autenticação configurada.
- Não alterar fluxo atual de Quick Tunnel sem preservar compatibilidade.
- Compatibilidade com Windows e caminhos de projeto em unidades distintas.
- Temas seguem `data-theme` e tokens CSS existentes.

## Review Focus

- Identificador de site/endereço adulterado: rejeitar sem acessar projeto não vinculado (testar em Task 1).
- URL de destino apontando para host externo ou IP privado arbitrário: recusar para prevenir SSRF/proxy aberto (Task 2).
- Método HTTP fora da lista/autorização ausente ou incorreta: negar antes de encaminhar e não revelar existência do endpoint (Task 3).
- Corpo excessivo, timeout e cabeçalhos hop-by-hop: limitar/normalizar, não travar painel nem encaminhar credencial (Task 3).
- Reinício/desligamento, remoção de site e queda do filho: encerrar processo e limpar estado, sem afetar outros processos (Task 4).

---

### Task 1: Domain state and endpoint authorization

**Files:**
- Create: `lib/tunnels.js`
- Modify: `lib/core.js`
- Test: `tests/tunnels.test.js`
- Modify: `tests/run.js`

**Interfaces:**
- Consumes: `core.cfg`, `core.save`, `core.log`, `core.P`, `sites` e `secrets` existentes.
- Produces: `list()`, `get(id)`, `create(input)`, `update(id, input)`, `remove(id)`, `authorizeRequest(id, method, token)`.

- [x] Testar validação de associação a `cfg.sites`, formato de identificador, métodos permitidos, autorização padrão desligada e persistência em config. (`tests/tunnels.test.js`, 85 verificações)
- [x] Rodar `node tests/tunnels.test.js` e confirmar falha nos testes novos (falhou: módulo inexistente).
- [x] Implementar validação de endpoint restrito ao site cadastrado; não aceitar URL de destino arbitrária do usuário. (`lib/tunnels.js`: só caminho local validado; sem `..`, `//`, `?`, `#`, barra invertida, `%2e%2e` nem controle)
- [x] Adicionar defaults `cfg.tunnels` com migração não destrutiva para config antiga. (`lib/core.js`)
- [x] Guardar token por endpoint via `secrets.setProtected/getProtected`, retornando apenas `tokenConfigured: boolean`. (guarda só o SHA-256 do token, protegido pelo DPAPI; `rotateToken` devolve o token uma única vez)
- [x] Rodar o teste novo e confirmar testes de domínio verdes: **85 ok, 0 falhas**.
- [x] Rodar a suíte rápida inteira (`node tests/run.js`) para confirmar que a mudança em `lib/core.js` não quebrou nada: **513 ok, 0 falhas, 2 puladas**.

> Notas da Task 1: `tests/run.js` não precisou mudar (ele descobre `tests/*.test.js` sozinho). Foram acrescentados à interface `rotateToken(id)` e `removeBySite(siteId)` (esta será ligada à remoção de site na Task 4). A negação de `authorizeRequest` é sempre exatamente `{ ok: false }`.

### Task 2: Cloudflare provider and tunnel lifecycle

**Files:**
- Modify: `lib/tunnels.js`
- Modify: `lib/components.js` apenas se catálogo de Cloudflared precisar expor operação faltante
- Test: `tests/tunnels.test.js`

**Interfaces:**
- Consumes: domínio da Task 1 e `comps.bins.cloudflared()`/`core.spawnLogged()`/`core.killTree()`.
- Produces: `providerStatus()`, `startQuick(siteId)`, `startNamed(siteId, config)`, `stop(siteId)`, `restart(siteId)`, `status(siteId)`, `test(siteId)`.

- [ ] Testar caminho absoluto do binário, argumentos via spawn sem shell, URL Quick extraída apenas do log da execução atual, e falha quando Cloudflared não instalado.
- [ ] Rodar teste focal e confirmar falha.
- [ ] Implementar ciclo de vida isolado por site; manter origin associado ao domínio/porta HTTPS existente e TLS local restrito à origem local.
- [ ] Implementar Named Tunnel com credencial protegida e validação de pré-requisitos, sem escrever segredo em args/log/config retornada.
- [ ] Garantir remoção/stop de site encerra apenas processo daquele túnel; integrar shutdown existente.
- [ ] Rodar `node tests/run.js`.

### Task 3: Local webhook receiver and controlled forwarding

**Files:**
- Create: `lib/webhooks.js`
- Modify: `server.js`
- Test: `tests/webhooks.test.js`
- Modify: `tests/run.js`

**Interfaces:**
- Consumes: `tunnels.authorizeRequest`, registros associados a site, `sites` e logs atuais.
- Produces: `createEndpoint(input)`, `updateEndpoint(id,input)`, `removeEndpoint(id)`, `handle(req,res)`, `history(endpointId, limit)`, `replay(receiptId)`.

- [ ] Testar endpoint desligado por padrão, autenticação ausente/incorreta, método proibido, host de destino externo, corpo acima do limite, timeout e cabeçalhos hop-by-hop.
- [ ] Confirmar falha inicial dos casos antes da implementação.
- [ ] Montar receiver em rota `/hooks/<id>` autenticada por cabeçalho dedicado; não colocar token em URL, logs ou retorno de listagem. Comparar token em tempo constante.
- [ ] Encaminhar somente para origem derivada do site vinculado; validar path sem traversal, limites de tamanho e timeout; remover hop-by-hop e credenciais de transporte.
- [ ] Guardar histórico limitado a metadados seguros (timestamp, método, status, duração, tamanho e erro sanitizado); corpo só quando usuário habilitar política de retenção explicitamente.
- [ ] Implementar reenvio com autorização e payload disponível; sem payload retido, devolver motivo claro sem tentativa parcial.
- [ ] Integrar rota sem relaxar validação Host/CSRF geral da API; expor somente rota de recebimento definida.
- [ ] Rodar `node tests/run.js` e revisar comportamento de negação uniforme.

### Task 4: API, diagnostics, logs and site context action

**Files:**
- Modify: `server.js`
- Modify: `lib/doctor.js`
- Modify: `lib/procs.js` apenas para delegar compatibilidade do túnel antigo
- Modify: `public/app.js`
- Test: `tests/tunnels.test.js`, `tests/webhooks.test.js`

**Interfaces:**
- Consumes: funções de `tunnels.js` e `webhooks.js` definidas nas Tasks 1–3.
- Produces: API JSON para CRUD, ações, status/histórico e testes; itens de diagnóstico de provedor, DNS/URL, TLS local e endpoint.

- [ ] Testar que estado de API não contém tokens, credenciais, payload privado nem paths de outros sites; checagens de diagnose distinguem instalado/parado/inacessível.
- [ ] Adicionar rotas API com validação de entrada e respostas no padrão do servidor; `POST` continua com `X-RDR: 1` exceto callback público deliberadamente isolado.
- [ ] Integrar tarefa/log com `core.startJob`/`logs` existente, sanitizando mensagens de Cloudflared e proxy.
- [ ] Incluir túnel no Diagnóstico sem correção automática de rede/DNS/SSL.
- [ ] Adicionar ação “Criar túnel” na linha de cada site, usando site ID existente.
- [ ] Remover/desativar endpoints e túneis vinculados ao remover site, sem remover credenciais de outros itens.
- [ ] Rodar testes automatizados.

### Task 5: Four-tab UI and provider settings

**Files:**
- Modify: `public/index.html`
- Modify: `public/app.js`
- Modify: `public/style.css`
- Test: `tests/ui.test.js` (ou suíte de DOM existente, se já cobrir navegação)

**Interfaces:**
- Consumes: API das Tasks 1–4.
- Produces: navegação “Túneis e Webhooks”, abas Túneis/Webhooks/Monitoramento/Provedores, formulários e estados acessíveis.

- [ ] Testar presença de navegação e quatro abas, classes compatíveis com tema claro/escuro e estados vazios/erro.
- [ ] Implementar UI no padrão visual existente; polling de estado com intervalo moderado, suspenso quando aba não está ativa.
- [ ] Exibir ações start/stop/restart, Quick/Named, URL copiar, teste de conectividade e status real.
- [ ] Exibir CRUD de endpoints, autenticação e método permitido, teste de envio, histórico e reenvio controlado.
- [ ] Exibir métricas derivadas do histórico persistido e logs recentes sem corpo/segredo.
- [ ] Exibir instalação/atualização Cloudflared via fluxo existente de Componentes, e formulário seguro de credenciais Named Tunnel.
- [ ] Verificar manualmente tema claro/escuro e fluxo ponta a ponta em navegador.

### Task 6: Documentation, SemVer and full verification

**Files:**
- Modify: `docs/01-manual-do-usuario.md`
- Modify: `docs/04-sdd.md`
- Modify: `docs/06-solucao-de-problemas.md`
- Modify: `docs/07-seguranca-e-versao.md`
- Modify: `package.json`
- Modify: `public/index.html`
- Modify: `CHANGELOG.md`
- Test: suite `npm test`

**Interfaces:**
- Consumes: comportamento concluído nas Tasks 1–5.
- Produces: documentação do usuário e arquitetura; versão minor `1.15.0`.

- [ ] Confirmar versão base do checkout e incrementar SemVer minor para `1.15.0`, pois adiciona capacidades compatíveis sem remover API.
- [ ] Atualizar versão em `package.json`, rodapé do painel e `CHANGELOG.md` segundo consistência exigida pelo workflow de release.
- [ ] Atualizar docs de instalação/uso, segurança, diagnóstico e arquitetura, incluindo dependências de Named Tunnel e proteção de endpoints.
- [ ] Rodar `npm test` e `npm run test:full` quando rede estiver disponível; executar build de instalador se ambiente suportar.
- [ ] Iniciar app e verificar golden path: túnel Quick, endpoint autorizado, recebimento, log/histórico, stop e reinício.
- [ ] Executar revisão final de segurança focada em SSRF, path traversal, vazamento de credenciais, CSRF e isolamento por site.

---

## Tarefas extras de estabilidade (pedidas em 28/12/2026, registradas aqui)

Três problemas relatados na mesma sessão. Cada um traz a evidência encontrada nos logs e no código (lidos em `C:\ProgramData\RDRLocal\logs\` e no repositório), a hipótese a confirmar e o critério de aceite. Entram **antes** da Task 6, porque mudam arquivos que a Task 6 também documenta (`CHANGELOG.md`, versão). Devem sair em versão própria de correção (`1.14.1`) se forem entregues antes do módulo.

### Task E1: Notificações em excesso de "desligou e religou"

**Sintoma:** muitos avisos "O painel tinha parado e foi religado."

**Evidência:**
- O aviso vem do vigia da bandeja, `installer/tray.ps1` (`$timer.Interval = 6000`; balão `ShowBalloonTip(... 'O painel tinha parado e foi religado.' ...)` a **cada** religada, sem agrupar).
- `tray.log` em 28/12: **34** linhas "painel fora do ar, religando", **8** "painel iniciado" e **1** "vigia desistiu apos varias falhas" (às 20:17; 2 desistências desde 16/12). Dias anteriores também: 9 em 10/12, 7 em 21/12, 5 em 26/12.
- `panel.log` mostra os serviços parando e voltando em bloco ("Servidor Web encerrou (código null)" seguido de nova subida), ou seja, o painel realmente reinicia ou é derrubado.

**Hipóteses a confirmar (uma por vez, com evidência):**
1. O painel cai: `server.js` não tem `uncaughtException` nem `unhandledRejection`, então um erro não tratado derruba o processo; e `EADDRINUSE` termina com `process.exit(0)` sem registrar nada.
2. O vigia não dá carência: se o painel demora mais de 6 s para abrir a porta, a checagem seguinte religa de novo (várias religadas por episódio, um balão cada).
3. A porta **7070 está fixa** em `tray.ps1` e `stop.ps1`, mas `server.js` aceita `RDR_PORT`; com outra porta o vigia vê o painel sempre "fora do ar".
4. Uma cópia de desenvolvimento do painel disputando a porta 7070 com a instalada.

**Files:**
- Modify: `installer/tray.ps1`, `installer/stop.ps1`
- Modify: `server.js` (registro da causa de saída; handlers de erro)
- Modify: `lib/core.js` (arquivo com a porta em uso, gravado pelo painel)
- Test: `tests/panel.test.js` (saída registrada) e teste novo para a lógica do vigia, extraída para uma função pura testável

**Resultado da investigação (a partir do `tray.log` e do `panel.log` reais):**
- **Causa principal = hipótese 2, pior do que se supunha.** Em 205 linhas "painel fora do ar, religando" há bem menos "painel iniciado" (em 28/12: 34 contra 8; em 13/11: 12 contra 18). Quando o painel já voltou, o `Start-Server` retorna sem fazer nada, mas o balão "foi religado" aparecia do mesmo jeito. A checagem era uma única conexão com limite de 0,5 s: uma falha isolada (máquina ocupada, retomada do sono) virava aviso. Na maioria dos balões o painel **nem tinha parado**.
- Sem carência: o painel leva mais de 6 s para subir, então a checagem seguinte contava outra falha; assim o vigia desistiu às 20:17 de 28/12 mesmo com o painel subindo.
- Hipótese 1 (queda por erro): o `panel.log` não tem nenhuma pilha de erro não tratado; as saídas reais aparecem como encerramento normal (serviços parando) e sem registro de quem pediu. Quedas reais existem (8 em 28/12), mas a causa de cada uma só dá para saber com o novo registro de saída.
- Hipótese 3 (porta fixa): confirmada no código, corrigida. Hipótese 4 (cópia de desenvolvimento disputando a 7070): sem evidência no log; agora a segunda cópia registra "Já existe um painel na porta…" com o pid.
- Há também 18 linhas "Cannot find module '…\app\server.js'" no `panel.log`: o vigia religando enquanto a pasta do programa era trocada numa atualização. A carência e o limite de 3 religadas em 10 minutos cobrem isso.

- [x] Registrar em `panel.log` a causa de toda saída do painel (código, sinal, `/api/quit` com o User-Agent de quem pediu, erro não tratado, pid). `lib/lifecycle.js`. **Desvio do plano:** `uncaughtException` registra e encerra de forma limpa (para os serviços, até 25 s), mas `unhandledRejection` só **registra**: derrubar o painel e os bancos por uma promessa esquecida seria pior que o defeito.
- [x] Gravar a porta real em `config/panel.port` (o painel grava ao subir); `tray.ps1` e `stop.ps1` leem dele e só usam 7070 se o arquivo não existir ou for inválido.
- [x] Vigia (`installer/watchdog.ps1`, regras puras testadas): só conta queda depois de 2 checagens seguidas sem resposta (cada uma com 3 tentativas de 1 s); carência de 45 s depois de religar; um único aviso por episódio, só quando o painel volta depois de mais de 30 s fora (diz quanto tempo). Reinício pelo menu da bandeja dá carência e nunca gera aviso de queda. Atualização do próprio app já derruba o vigia antes (`stop.ps1`).
- [x] Limite de falhas: desiste depois de 3 religadas em 10 minutos, com um único aviso de erro que cita o `panel.log`.
- [x] **Aceite:** no máximo 1 notificação por episódio; nenhuma em reinício manual nem em falha isolada da checagem; `panel.log` diz por que o painel saiu; no máximo 3 religadas por episódio persistente. (Regras verificadas por simulação de horas no PowerShell 5.1; `tests/watchdog.test.js`, 31 ok. **Falta ver na máquina do usuário:** o `tray.ps1` só teve a sintaxe verificada, não foi executado, porque abriria o ícone e mexeria no painel instalado.)

### Task E2: PowerShell abrindo várias vezes

**Sintoma:** o computador fica abrindo o PowerShell repetidamente.

**Evidência e o que já se sabe:**
- O código lança `powershell.exe` em `lib/secrets.js` (DPAPI, `spawnSync`, bloqueia o laço de eventos a cada proteger/desproteger), `lib/dns.js`, `lib/doctor.js`, `lib/sites.js` (hosts), `lib/autostart.js` e `lib/devtools.js`, além do `installer/launcher.vbs` → `tray.ps1`.
- Quase todas as chamadas já usam `windowsHide: true`. Isso **não** garante ausência de janela no Windows 11 com o Windows Terminal como terminal padrão (a confirmar na máquina).
- Cada religada do painel (Task E1) repete a inicialização inteira, com vários PowerShell por religada: o problema pode ser consequência da E1.
- `lib/core.js` apaga `PSModulePath` para o PowerShell 5.1; qualquer chamada nova precisa manter isso.

**Primeiro diagnosticar, depois corrigir:**
- [x] Instrumentar (apenas log, sem mudar comportamento) cada lançamento de processo com origem em `panel.log`, ligado por `RDR_DEBUG_SPAWN=1` (`lib/spawnlog.js`, instalado no topo do `server.js`; cobre `spawn`, `spawnSync`, `execFile`, `execFileSync`, `exec`, `execSync` e `fork`; `tests/spawnlog.test.js`).
- [x] Reproduzir e medir (resultados abaixo).
- [x] Corrigir o que foi medido: `pg_ctl status` em laço (agora `postmaster.pid` + porta), `netstat` só com a tela à vista, segredo que não decifra (falha lembrada por 5 min, tempo-limite de 20 s no `spawnSync`) e `secrets.warm()` (todos os segredos num único PowerShell assíncrono). `tests/idle-spawn.test.js` (38 checks).
- [x] Documentar em `docs/06-solucao-de-problemas.md` (seção *Quem está abrindo o PowerShell*) e em `docs/04-sdd.md`.
- [ ] **Aceite no computador do usuário:** com o painel ligado e ocioso por 10 minutos, zero lançamentos de PowerShell no log. Medido aqui só por 4 minutos (painel real, versão antiga) e 40 s (painel isolado novo); a medição de 10 minutos com o instalador novo instalado fica para o usuário confirmar.

**Resultado da investigação (28/12/2026):**
- **Observação do painel real** (instalado, versão antiga, ocioso, 4 min, lendo `Win32_Process` a cada 0,6 s): o painel **não lançou nenhum** `powershell.exe`. Os lançamentos vistos eram do Claude Code (um `pwsh` por comando, dentro e fora do Cursor) e do próprio Cursor (consulta WMI). O `powershell.exe` 5.1 que roda desde as 18:41 do dia 23/12 é a bandeja (`tray.ps1`), um só processo.
- **Janela visível?** O Windows 11 está com o Windows Terminal como terminal padrão (`DelegationTerminal` vazio = o Windows decide). Teste feito: `execFile`, `spawn` (stdout para arquivo e `stdio:'ignore'`), `spawnSync` e `powershell.exe` lançados escondidos por um `node` sem janela (como o painel sobe pela bandeja) e o `launcher.vbs` (`wscript` → `powershell.exe -WindowStyle Hidden`, estilo 0): **nenhum abriu janela ou terminal**. O controle (estilo 1, visível) abriu uma janela `CASCADIA_HOSTING_WINDOW_CLASS`, então o teste detecta.
- **Painel isolado** (40 s, com `pg_ctl` falso e segredos que não decifram, simulando a tela): 37 lançamentos: `netstat -e` 21 (a cada 2 s), `pg_ctl status` 11 (a cada 4 s, **mesmo sem a tela aberta**), `git --version` 2, `powershell.exe` 2 (`secrets.js:48`, segredo que não decifra, `spawnSync` bloqueando o painel) e `fltmc` 1. Cerca de 22 mil `pg_ctl` por dia.
- **Depois das correções** (mesmo cenário, 40 s): 4 lançamentos com a tela em outra aba (1 PowerShell **assíncrono** na subida, `fltmc` e 2 `git --version` da tela do GitHub simulada) e 25 com a tela do painel à vista (os mesmos mais `netstat` a cada 2 s, só enquanto ela está à vista). Antes: 37, com `pg_ctl` o tempo todo.
- **Segredos reais do usuário** (só nomes de chave, sem valores): `githubToken` e `smtpPassword` decifram normalmente, então ficam em memória depois da primeira leitura. O laço de PowerShell por segredo ruim não é o caso desta máquina; foi corrigido por ser um defeito real.
- **Hipótese que fica sem prova:** o "PowerShell piscando" que o usuário vê pode vir de outro programa (Cursor/Claude Code). Se continuar depois do instalador novo, o registro `RDR_DEBUG_SPAWN=1` diz de quem é.

### Task E3: Tailwind CSS não instala ("spawn EPERM")

**Sintoma:** erro durante a instalação do componente Tailwind CSS.

**Evidência:**
- `panel.log` registra `✖ Instalar tailwindcss: spawn EPERM` três vezes (a mais recente em 28/12).
- A falha está em `installTailwind` (`lib/components.js`), na verificação `core.run(bins.tailwind(), ['--help'])` depois do download e do SHA-256.
- Causa técnica: o Node lança `spawn EPERM` **de forma síncrona** (EPERM não está entre os erros que ele entrega por evento), então `core.run` rejeita em vez de devolver `{ ok: false }`. A mensagem amigável ("o antivírus pode tê-lo bloqueado") nunca aparece, a versão não é registrada e o `.exe` fica na pasta sem poder executar.
- Causa provável (a confirmar): o Windows barrou a execução do `tailwindcss.exe` recém-baixado (Microsoft Defender analisando o arquivo, SmartScreen, Smart App Control ou Acesso controlado a pastas).
- Aviso paralelo no log: `DEP0190` (argumentos com `shell: true`) em algum `spawn`; deve ser localizado e corrigido por segurança.

**Files:**
- Modify: `lib/core.js` (`run`, `runStreamed`, `spawnLogged`: capturar exceção síncrona)
- Modify: `lib/components.js` (`installTailwind`)
- Test: `tests/lib` (execução injetável) e teste de `installTailwind` com execução simulada

- [x] Teste: simular `spawn EPERM` e exigir que `core.run` devolva `{ ok: false, code: 'EPERM' }` e que a instalação termine com a mensagem explicativa. (`tests/spawn.test.js`, 33 ok)
- [x] `core.run`, `runStreamed` e `spawnLogged` passam a tratar a exceção síncrona (`EPERM`, `EACCES`) como falha normal. (`lib/core.js`: `spawnError`; `spawnLogged` também fecha o arquivo de log.)
- [x] `installTailwind`: repetir a verificação 3 vezes com espera de 2 s (o antivírus costuma liberar o arquivo depois da análise) antes de desistir. (`tailwindVerify`)
- [x] Mensagem final com o que fazer: liberar a pasta do RDR Local no Segurança do Windows (exclusão do Defender; Smart App Control), e **Instalar de novo** sem baixar tudo outra vez. Não apagar o `.exe` quando o bloqueio for `EPERM`. (Marcador `tailwindcss.exe.bloqueado` com tag e SHA-256; `tailwindRetest` confere o SHA-256 antes de executar.)
- [ ] Alternativa sem o `.exe`: quando o compilador independente não executa, oferecer o `@tailwindcss/cli` via Node (já existente para os projetos com Vite). **Adiado:** a mensagem já aponta a opção Vite; decidir depois se vale um botão próprio.
- [x] Aviso DEP0190: corrigido de forma central em `lib/core.js` (`shellLine` monta uma linha única quando há `shell: true` com argumentos; argumento com `& | < > ^ " %` ou quebra de linha é recusado antes de rodar). Os chamadores (`projects.js`, `procs.js`, `doctor.js`, `apps.js`, `term.js`) não mudaram.
- [x] **Aceite:** com execução bloqueada, a tela mostra a mensagem explicativa (não `spawn EPERM`), o componente aparece como "bloqueado pelo Windows" e não como instalado; com o bloqueio liberado, **Instalar de novo** conclui sem novo download. (Verificado só com execução simulada; falta testar no Windows real do usuário.)

### Task E4: "Instalar tudo (recomendado)" não faz nada ao clicar

**Sintoma (pedido em 28/12/2026, com captura de tela):** em *Componentes e PHP*, o botão **Instalar tudo (recomendado)**, ao lado da caixa "incluir PostgreSQL", não mostra nenhuma reação ao clicar. O usuário o chamou de "atualizar todos".

**O que o código mostra:**
- O botão `#btnInstallAll` (`public/index.html:326`) tem handler (`public/app.js:755`) que chama `POST /api/install-all` (`server.js:151`), que abre a tarefa "Instalação inicial".
- Esse handler **não** faz `jobDismissed.clear()` nem mostra aviso, ao contrário dos outros botões de tarefa longa (linhas 612, 616, 626, 651, 669, 671, 695, 701, 783).
- Os números das tarefas (`jobSeq` em `lib/core.js`) **recomeçam em 1 a cada reinício do painel**, mas a página aberta guarda no navegador `jobDismissed`, o conjunto de tarefas já fechadas. Depois de uma religada (veja a Task E1), a nova "Instalação inicial" pode receber um número que a página já considera fechado, e o painel de tarefas fica escondido: parece que nada aconteceu.
- Quando tudo já está instalado, a tarefa termina em menos de um segundo, só com linhas "já instalado" no log, e a tela não avisa nada.
- Não existe botão "Atualizar todos": a lista de *Atualizações* só tem "Atualizar" item por item (`updApply`, `public/app.js:809`).

**Files:**
- Modify: `lib/core.js` (identificador de tarefa que não se repete entre reinícios)
- Modify: `public/app.js` (handler do botão, painel de tarefas, atualizações)
- Modify: `server.js` (resposta de `/api/install-all` diz o que vai fazer)
- Test: `tests/panel.test.js` (resposta da API) e teste do identificador de tarefa

- [x] Teste: `startJob` devolve identificadores que **não se repetem** entre reinícios e `GET /api/state` os expõe. (`lib/core.js`: id `<instante de início>-<n>`; `tests/installall.test.js`, 23 ok)
- [x] Teste: `POST /api/install-all` devolve a lista do que será instalado e `nothingToDo: true` quando tudo já está instalado. (Novo `GET /api/install-all/plan`, sem efeito colateral; com tudo pronto o POST nem abre tarefa. `lib/components.js`: `installAllPlan`.)
- [x] `btnInstallAll`: limpar `jobDismissed`, mostrar aviso "Instalando…" ou "Tudo já está instalado" e manter o botão desabilitado até a tarefa terminar. (`installAll()` em `public/app.js`; também usada pelo aviso "Primeiro uso".)
- [x] Painel de tarefas: sempre mostrar a tarefa recém-iniciada, mesmo se o número coincidir com um fechado antes. (Regra pura em `public/jobview.js`; a causa real era também a tarefa curta que termina entre duas consultas de 2 s com o painel antigo fechado.)
- [x] **Atualizar todos** na aba *Atualizações* (pedido confirmado pelo usuário em 28/12/2026): `POST /api/updates/apply-all` aplica, um de cada vez, os componentes com versão nova; o próprio RDR Local fica de fora (o instalador dele encerra o painel). A tela manda os `ids` que mostrou na confirmação e o servidor ignora o que não está mais atualizável. Uma falha não impede os seguintes; a tarefa termina com erro dizendo quais. Botão aparece com 2 ou mais componentes atualizáveis, com diálogo listando versões. `lib/updates.js`: `pickToApply`, `applyAll`; `tests/updateall.test.js` (20 ok). Conferido no navegador com painel isolado e versões de mentira (diálogo visto, não confirmado, para não baixar nada). MariaDB e PostgreSQL continuam fora, como antes.
- [x] **Aceite:** clicar em **Instalar tudo** sempre dá retorno visível em até 1 s (tarefa aberta, ou aviso "Tudo já está instalado"), também logo depois de o painel ter reiniciado. (Conferido no navegador com um painel isolado: aviso em menos de 1 s; tarefa nova reaparece com a anterior fechada. Caso "há o que instalar" não foi clicado na tela para não baixar nada; coberto pelo plano e pelo teste do painel.)
- Notas: o PHP só conta como instalado se for o recomendado (8.4); com outro PHP a tarefa abre e diz "já instalado" no log. Os workflows (`ci.yml`, `release.yml`) passam a checar a sintaxe de `public/jobview.js`.

### Ordem sugerida

E3 primeiro (correção pequena e de causa já identificada), depois E1 (causa das religadas e do spam de avisos), E4 (parte da causa é a mesma da E1), depois E2 (diagnosticar com o log da E1 já ativo), e então as Tasks 2 a 6 do módulo. A Task 1 já está concluída porque não toca nesses arquivos.
