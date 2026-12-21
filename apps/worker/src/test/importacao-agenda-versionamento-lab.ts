// Exclusivo de testes SQLite. Não constitui migração nem é importado pela API.
export const TABELAS_VERSIONAMENTO_LAB = [
  'acessos_conta','contas_acesso','sessoes','ciencias_responsabilidade','ciencias_privacidade',
  'perfis_acesso','regionais','administracoes','setores','casas','grupos_trabalho',
  'locais','espacos_local','pontos_atendimento','tipos_reuniao','casas_pontos_excecoes',
  'membros','funcoes','vinculos_funcionais','participacoes_grupos_trabalho',
  'eventos','series_recorrencia','convocacoes','convocacao_funcoes','convocacao_destinatarios',
  'convocacao_destinatario_evidencias','eventos_destinos_externos','eventos_participantes_externos',
] as const

export const OPERACOES_VERSIONAMENTO_LAB = ['INSERT','UPDATE','DELETE'] as const

// Lista fixa, sem nomes SQL fornecidos externamente. Falha se faltar tabela.
// Incremento na mesma transação da alteração, inclusive quando houver rollback.
export function instalarVersionamentoLaboratorio(sqlite: {exec: (sql:string)=>unknown}) {
  const comandos = TABELAS_VERSIONAMENTO_LAB.flatMap(tabela =>
    OPERACOES_VERSIONAMENTO_LAB.map(op =>
      'CREATE TRIGGER lab_versao_'+tabela+'_'+op+' AFTER '+op+' ON '+tabela+
      ' BEGIN SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM lab_importacao_estado WHERE id=1 AND versao < 9007199254740991) THEN RAISE(ABORT,\'Estado de versão indisponível\') END; UPDATE lab_importacao_estado SET versao=versao+1 WHERE id=1; END;'
    ))
  sqlite.exec(comandos.join('\n'))
}
