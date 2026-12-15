# Importação Agenda 2027 — contrato proposto de persistência

Status: proposta técnica, sem endpoint de confirmação, migração ou autorização de gravação. A prévia permanece somente leitura de dados de negócio.

## Identidade e confirmação

- O servidor normaliza e valida novamente as células, resolve referências e permissões atuais, expande séries e recalcula conflitos. Nunca confia em IDs, payloads ou públicos fornecidos pelo cliente.
- A prévia futura emitirá um identificador de lote e digest SHA-256 de representação canônica versionada das células e do plano resolvido, vinculados ao ator autenticado, escopo autorizado e validade curta. O servidor deverá guardar ou autenticar esse vínculo; um hash fornecido pelo cliente não é autorização.
- A confirmação exige ação explícita e o mesmo digest. Mudança de permissões, referências, plano ou conflitos invalida a prévia; solicitar nova análise. Público incompleto ou conflito não resolvido impede confirmação até existir política aprovada.
- Código linha é chave de origem, não ID de evento. Definir namespace estável de importação por organização/ano, com unicidade de código por namespace; não usar nome ou horário como identidade. Repetição com mesmo conteúdo retorna resultado anterior; código existente com conteúdo diferente gera conflito, nunca sobrescreve.

## Atomicidade e concorrência

- Verificar no ambiente D1 isolado a semântica de batch atômico, constraints e guardas de concorrência. Não assumir que transação interativa de Drizzle funciona no Worker/D1.
- Planejar lote limitado de operações, incluindo registro de idempotência, eventos/séries e ocorrências, convocações exclusivamente RASCUNHO e auditoria mínima. Todas as operações de negócio do lote devem confirmar juntas ou nenhuma confirmar.
- Revalidação fora do batch não elimina corrida: o batch deve incluir guardas efetivas de versão/estado e unicidade que causem rollback em caso de divergência. Sem prova dessa propriedade, confirmação permanece bloqueada.
- Não dividir confirmação em vários batches independentes sob promessa de atomicidade global. Caso exceda limites D1, rejeitar antes de escrever e pedir lotes menores explicitamente confirmados.
- Não publicar convocação, enviar notificações, alterar evento existente ou criar equivalência automaticamente. Reutilizar regras de criação e elegibilidade aprovadas; divergência deve bloquear.
- Em timeout após envio, consultar recibo de idempotência antes de tentar novamente. Concorrência com mesma chave deve produzir um único resultado confirmado. Recuperação de lote incompleto não pode depender de exclusão destrutiva de dados existentes.

## Auditoria e rollback

Registrar ator, instante UTC, versão do contrato, digest, chave do lote, contagens e IDs criados em acesso restrito; não registrar células completas, contatos ou tokens. Em falha de batch, verificar ausência de resíduos e manter somente diagnóstico sanitizado fora da transação. Reversão posterior de lote confirmado é procedimento separado, com autorização explícita, verificação de dependências e auditoria; não confundir com rollback atômico de falha.

## Limites de análise da prévia

- A projeção de público é realizada por linha; ocorrências da mesma série reutilizam o conjunto indexado somente durante a chamada do detector. Um conjunto vazio é distinto de público desconhecido. Nenhum cache atravessa requisições.
- Além dos limites de ocorrências, pares e achados, a análise limita a indexação a 200 mil entradas de público (100 mil importadas e 100 mil existentes) e a 5 milhões de sondagens individuais de pertinência. A interseção percorre o menor conjunto, sem cópia transitória, e ignora alternativas institucionais antes de sondar público.
- Ao exceder o orçamento, rejeitar a prévia completa com código controlado e orientar a divisão da planilha; não retornar resultados parciais como se fossem completos. São tetos conservadores de trabalho, não garantias dos recursos disponíveis em produção.
- O laboratório sintético executado no runtime D1 local comprova 3.650 ocorrências, 10 indexações, 100 mil entradas indexadas e interrupção controlada de um cenário denso disjunto. Não representa medição dos limites de CPU/memória do Worker de produção.

## Gates para implementação

1. Revisar serviços atuais de criação, schema D1 e limites documentados; decidir estratégia de guarda atômica com prova no banco isolado.
2. Definir contrato versionado e índices/constraints de idempotência em proposta de migração, sem aplicar remotamente.
3. Testar com dados fictícios: replay idêntico, mesmo código com conteúdo distinto, dois pedidos simultâneos, alteração de permissão/cadastro, mudança de conflito, falha na última operação, timeout pós-commit, limites e ausência de efeitos externos.
4. Validar isolamento territorial, LGPD, ausência de publicação e rollback integral em testes. Revisar CI/Codex/CodeRabbit e obter autorização específica antes de ativar confirmação ou aplicar migração.

Até conclusão dos gates: confirmacaoDisponivel=false; não criar rota de confirmação funcional.
