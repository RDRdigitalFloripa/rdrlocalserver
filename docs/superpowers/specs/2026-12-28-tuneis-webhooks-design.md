# Túneis e Webhooks — Design

## Intenção

Adicionar ao RDR Local Server um módulo integrado para administrar exposição pública temporária ou persistente de sites locais e receber webhooks de forma controlada. Preservar arquitetura Node sem dependências npm, cadastro de sites e serviços existentes. A motivação é oferecer fluxo dedicado, visibilidade e controles melhores sem reconstruir o produto.

## Objetivos

- Criar seção “Túneis e Webhooks” abaixo de “Publicar”, com abas Túneis, Webhooks, Monitoramento e Provedores.
- Reutilizar sites já cadastrados e manter caminho absoluto para executáveis gerenciados.
- Manter túnel temporário atual e adicionar suporte explícito a Named Tunnel Cloudflare.
- Criar endpoints locais associados a sites existentes, com exposição desativada até autorização explícita.
- Mostrar estado, atividade e logs; testar conectividade e diagnóstico sem interferir em sites ou serviços atuais.
- Armazenar credenciais via `lib/secrets.js` (DPAPI no Windows), nunca em `config.json`, API, logs ou histórico.
- Preservar temas claro/escuro e componentes visuais existentes.

## Fora de escopo

- Novo cadastro de projetos/sites.
- Trocar supervisor atual de processos ou retirar Quick Tunnel existente.
- Suporte funcional a Ngrok nesta entrega; apenas interface interna que não prenda o módulo ao Cloudflare.
- Expor por padrão qualquer endpoint, interface administrativa, banco, terminal ou serviço que não tenha sido autorizado.

## Abordagens consideradas

1. Expandir `lib/procs.js`: menor mudança inicial, mas acopla configuração do provedor, proxy e recebimentos ao supervisor genérico de processos.
2. Criar `lib/tunnels.js` e integrar com `sites.js`, `components.js`, `secrets.js`, rotas de `server.js` e UI atual: módulo isolado, estado próprio, reutiliza modelos e gerenciadores existentes; custa mais arquivos, mas permite futuros provedores sem espalhar lógica Cloudflare.

## Abordagem escolhida

Módulo dedicado `lib/tunnels.js`, com interface de provedor Cloudflare e operações de túnel separadas de endpoints de webhook. O usuário escolheu a sugestão de módulo dedicado. O módulo reusa o `cfg.sites`, `comps.bins.cloudflared()`, tarefas/logs existentes e `secrets.setProtected/getProtected`; não cria outra fonte de sites.

## Desenho funcional

- **Túneis:** tabela vinculada por `site.id`; criar Quick Tunnel e configurar Named Tunnel; iniciar/parar/reiniciar, renovar URL temporária, copiar URL e testar endpoint. Status vem do processo real e de sondas com timeout, não de indicador inventado.
- **Webhooks:** cadastro de endpoint pertencente ao site existente, método permitido e modo de autenticação. Rota local recebe apenas endpoints explicitamente habilitados para exposição; valida método e autenticação antes de encaminhar ao destino local autorizado. Histórico registra metadados seguros, resultado e latência; corpos e credenciais não são registrados por padrão. Reenvio requer ação explícita e usa dados armazenados somente se política de retenção permitir.
- **Monitoramento:** contadores derivados de eventos registrados, histórico limitado e atualização por polling alinhado ao padrão atual; sem alegar entrega/latência quando não medidos.
- **Provedores:** Cloudflare implementado primeiro; contrato interno permite provedor futuro. Cloudflared segue catálogo/instalação/atualização em `components.js`.
- **Configuração:** opções não secretas em configuração existente; tokens e credenciais em `secrets.json` protegido. Remoção/alteração deve evitar mostrar segredo salvo.
- **Diagnóstico:** adicionar verificações de executável e versão, conectividade ao provedor, túnel/processo, DNS/URL, certificado local e endpoint, retornando orientação sem alterar estado automaticamente.
- **Ação contextual:** botão na linha de site cria configuração de túnel vinculada ao site já cadastrado.

## Segurança e limites

O painel atual só escuta em loopback e não tem autenticação; portanto o proxy deve validar origem de túnel por mecanismo verificável do Cloudflare ou segredo forte configurado, limitar métodos e destino a site/porta vinculados, rejeitar host/path não autorizados e não atuar como proxy aberto. Não aceitar destino arbitrário vindo da requisição. Aplicar limites de tamanho/tempo, remover cabeçalhos hop-by-hop, evitar SSRF e não encaminhar para IPs externos. Falha de autenticação não deve revelar se endpoint existe. Nenhum segredo em query string, linha de comando persistida, resposta de API, logs ou telemetria.

Named Tunnel depende de credenciais/certificado de conta Cloudflare e domínio DNS configurado; Quick Tunnel não exige credencial e fornece URL efêmera. Quando esses pré-requisitos não existirem, UI deve explicar bloqueio sem simular sucesso. Certificado local continua sob Caddy/CA existente; o túnel usa a configuração de origem adequada sem desativar verificação TLS globalmente. Qualquer exceção de TLS deve ficar restrita à conexão local e ser coberta por teste.

## Restrições e compatibilidade

- Node.js >=18, sem novas dependências npm por padrão.
- Suportar Windows e caminhos configurados fora da unidade de instalação; nunca presumir `C:\Program Files` ou `projectsRoot` como raiz universal.
- Persistência e APIs continuam no padrão JSON atual; estado de processos não é confundido com configuração persistida.
- Menu, CSS e componentes seguem design system existente e `data-theme` claro/escuro.
- Não alterar comportamento dos túneis atuais até fluxo novo estar coberto por testes e integração explícita.

## Questões ainda não confirmadas

A solicitação cita “documento anterior do módulo”, mas nenhum documento específico foi localizado no repositório. Este design cobre requisitos presentes na solicitação atual; critérios adicionais anteriores permanecem não confirmados e podem exigir revisão antes de implementação. Retenção exata do histórico, limite de requisições, formato de reenvio e método de autenticação do proxy precisam ser fixados pelo implementador a partir dos padrões e testes atuais, sem reduzir as garantias de segurança acima.
