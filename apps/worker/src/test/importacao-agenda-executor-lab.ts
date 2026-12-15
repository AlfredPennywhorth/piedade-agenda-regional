// Exclusivamente para testes locais. Não exportar via aplicação nem montar rota.
// Ainda não implementa autorização, recibo persistente ou guardas de produção.
import { executeAtomic } from '../db/batch'
import { eventos, seriesRecorrencia, convocacoes, convocacaoFuncoes } from '../db/schema'
import { criarAuditQuery, extrairEscopoDoEvento } from '../services/auditoria'
import { planejarPersistenciaAgenda2027, LIMITE_OPERACOES_PLANO } from '../services/importacao-agenda-plano'

type Registros = Parameters<typeof planejarPersistenciaAgenda2027>[0]
export async function executarImportacaoLaboratorio(db: any, registros: Registros, atorId: string) {
  // Replanejar internamente, sem aceitar plano editável do cliente.
  const plano = planejarPersistenciaAgenda2027(registros, atorId)
  const idsSeries = new Map(plano.series.map(s => [s.chave, crypto.randomUUID()]))
  const idsEventos = new Map(plano.eventos.map(e => [e.chave, crypto.randomUUID()]))
  const idsConvocacoes = new Map(plano.convocacoes.map(c => [c.eventoChave, crypto.randomUUID()]))
  await executeAtomic(db, qdb => {
    const queries: any[] = []
    for (const { chave, ...serie } of plano.series) {
      const id = idsSeries.get(chave)!
      queries.push(qdb.insert(seriesRecorrencia).values({ ...serie, id }))
      queries.push(criarAuditQuery(qdb, { acao: 'SERIE_RECORRENCIA_CRIADA', recursoTipo: 'SERIE_RECORRENCIA', recursoId: id, atorMembroId: atorId, ...extrairEscopoDoEvento(serie) }))
    }
    for (const { chave, serieChave, ...evento } of plano.eventos) {
      const id = idsEventos.get(chave)!
      const serieRecorrenciaId = serieChave === null ? null : idsSeries.get(serieChave)
      if (serieChave !== null && !serieRecorrenciaId) throw new Error('Série não encontrada no plano')
      queries.push(qdb.insert(eventos).values({ ...evento, id, serieRecorrenciaId, recorrenciaExcecao: false }))
      queries.push(criarAuditQuery(qdb, { acao: 'EVENTO_CRIADO', recursoTipo: 'EVENTO', recursoId: id, atorMembroId: atorId, ...extrairEscopoDoEvento(evento) }))
    }
    for (const c of plano.convocacoes) {
      const id = idsConvocacoes.get(c.eventoChave)!
      const eventoId = idsEventos.get(c.eventoChave)
      const evento = plano.eventos.find(e => e.chave === c.eventoChave)
      if (!eventoId || !evento || c.status !== 'RASCUNHO') throw new Error('Convocação inválida')
      queries.push(qdb.insert(convocacoes).values({ id, eventoId, status: 'RASCUNHO', observacoes: c.observacoes }))
      for (const funcaoId of c.funcaoIds) queries.push(qdb.insert(convocacaoFuncoes).values({ id: crypto.randomUUID(), convocacaoId: id, funcaoId }))
      queries.push(criarAuditQuery(qdb, { acao: 'CONVOCACAO_CRIADA', recursoTipo: 'CONVOCACAO', recursoId: id, atorMembroId: atorId, ...extrairEscopoDoEvento(evento) }))
    }
    if (queries.length > LIMITE_OPERACOES_PLANO) throw new Error('Limite de operações excedido')
    return queries
  })
  return { series: [...idsSeries.values()], eventos: [...idsEventos.values()], convocacoes: [...idsConvocacoes.values()] }
}
