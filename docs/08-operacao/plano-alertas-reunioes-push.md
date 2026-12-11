# Alertas de reuniões — especificação técnica e plano de testes

Escopo aprovado em 11/12/2026: somente Web Push no aplicativo, na publicação da convocação, 24 horas e 2 horas antes do início. Sem WhatsApp.

## Diagnóstico
- Reutilizar notificacoes-service, web-push, notificacoes-repository e controle de inscrição existente.
- A rota POST /convocacoes/:id/publicar resolve destinatários, mas não chama o serviço de push.
- O repositório atual de notificações filtra membros ativos, mas precisa revalidar elegibilidade operacional (inclusive PA) antes de cada envio.
- Wrangler consultado não tem cron configurado. Não foi possível localizar drizzle/meta/_journal.json; identificar a convenção real de migrações antes de numerar SQL.

## Implementação proposta
1. Registrar trabalho durável após publicação bem-sucedida, sem enviar na transação HTTP. Garantir atomicidade ou reconciliação de publicações interrompidas; não emitir para rascunhos.
2. Agendador Worker com cron inicialmente apenas Beta, intervalo proposto de cinco minutos, horário UTC; apresentação America/Sao_Paulo. Usar relógio injetável, lotes limitados e paginação estável.
3. Revalidar evento e convocação ativos/publicados, destinatário legítimo, membro ativo, elegibilidade territorial/PA e inscrição ativa imediatamente antes de enviar. Reutilizar regras da agenda operacional; não ampliar permissões.
4. Para novos destinatários elegíveis, emitir aviso inicial e somente lembretes ainda futuros. Não fazer disparo retroativo massivo ao ativar feature; definir marco de ativação. Reagendamento invalida lembretes pendentes da versão anterior e recalcula os futuros; cancelamento/inativação impede novos envios. Não criar quarto tipo de alerta.
5. Payload genérico sem dados pessoais ou tokens, com link interno autenticado para Minha Agenda. Não registrar endpoint, chaves ou conteúdo sensível em logs.

## Contrato da migração D1 (proposta, não executável)
Tabela de entregas com identificadores de evento, convocação, membro, inscrição, tipo (PUBLICACAO, LEMBRETE_24H, LEMBRETE_2H), revisão efetiva do horário, vencimento UTC, estado, tentativas, próximo retry, lease, timestamps e categoria de erro. Chave única por evento/membro/inscrição/tipo/revisão aplicável (publicação com chave estável); verificar múltiplas convocações do mesmo evento e política de exclusão/retenção. Índice por estado e próximo processamento. Reivindicação atômica por lease, expiração e recuperação. Distinguir aceitação pelo provedor de entrega ao dispositivo; envio externo e gravação não são atômicos, portanto não prometer exactly-once; usar tag estável de notificação e tratar resultado incerto explicitamente. 404/410 desativa inscrição; falhas transitórias com backoff limitado pelo início do evento. Migração aditiva, validar nomenclatura, journal/runner e schema antes de criar SQL definitivo.

## Matriz de testes
- Publicação autorizada gera um alerta por dispositivo elegível; rascunho e publicação falha não geram.
- Relógio simulado: 24h e 2h; fronteiras, atraso de cron, evento já iniciado, publicação tardia.
- Múltiplas funções/convocações, dispositivos e execuções concorrentes: deduplicação e isolamento.
- Novo convocado; remoção, membro inativo, PA divergente e exceção territorial legítima; inscrição revogada.
- Série e exceção individual, reagendamento e cancelamento antes/depois de claim.
- 404/410, 429, 5xx, timeout ambíguo, recuperação de lease e retomada.
- Ausência de VAPID, logs sem segredos, feature desativada, limites de lotes; testes Web Push mockados.
- Homologação Beta com contas sintéticas e dispositivos autorizados, incluindo navegador fechado quando suportado; verificar clique e autenticação.

## Gates
Implementar em branch isolada; CI, Preflight, Codex e CodeRabbit. Nenhum merge, deploy, aplicação remota de SQL ou envio real sem autorização específica. PR #491 permanece independente; verificar compatibilidade antes de integrar. Sem alterações em main.
