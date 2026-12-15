// Exclusivamente para testes locais. Não exportar via aplicação nem montar rota.
// Recibos e guardas experimentais em tabelas exclusivas do laboratório.
// Não implementa autorização nem guardas de produção.
import { sql } from 'drizzle-orm'
import { executeAtomic } from '../db/batch'
import { eventos, seriesRecorrencia, convocacoes, convocacaoFuncoes } from '../db/schema'
import { criarAuditQuery, extrairEscopoDoEvento } from '../services/auditoria'
import { planejarPersistenciaAgenda2027, LIMITE_OPERACOES_PLANO } from '../services/importacao-agenda-plano'

import { digestIdentidadeImportacao } from '../services/importacao-agenda-identidade'

type Registros = Parameters<typeof planejarPersistenciaAgenda2027>[0]
// Snapshot JSON of validated schema output (omitted optional fields are absent).
export async function digestLaboratorio(registros: Registros, atorId: string, namespace: string) {
  const plano = planejarPersistenciaAgenda2027(registros, atorId)
  return digestIdentidadeImportacao({ namespace, atorId, celulas: JSON.parse(JSON.stringify(registros)), plano: JSON.parse(JSON.stringify(plano)) })
}
export async function executarImportacaoLaboratorio(db: any, registros: Registros, atorId: string, controle?: { namespace: string; lote: string; digest: string; versao: number }) {
  // Replanejar internamente, sem aceitar plano editável do cliente.
  const plano = planejarPersistenciaAgenda2027(registros, atorId)
  const idsSeries = new Map(plano.series.map(s => [s.chave, crypto.randomUUID()]))
  const idsEventos = new Map(plano.eventos.map(e => [e.chave, crypto.randomUUID()]))
  const idsConvocacoes = new Map(plano.convocacoes.map(c => [c.eventoChave, crypto.randomUUID()]))
  const recibo = { series: [...idsSeries.values()], eventos: [...idsEventos.values()], convocacoes: [...idsConvocacoes.values()] }
  async function recuperar() {
    if (!controle) return null
    const r = await db.get(sql`SELECT digest, resultado FROM lab_importacao_recibos WHERE namespace=${controle.namespace} AND lote=${controle.lote}`) as { digest: string; resultado: string } | undefined
    if (!r) return null
    if (r.digest !== controle.digest) throw new Error('CONTEUDO_DIFERENTE')
    return JSON.parse(r.resultado) as typeof recibo
  }
  if (controle && (!controle.namespace.trim() || !controle.lote.trim() || !/^[a-f0-9]{64}$/.test(controle.digest) || !Number.isSafeInteger(controle.versao))) throw new Error('Controle inválido')
  if (controle && await digestLaboratorio(registros, atorId, controle.namespace) !== controle.digest) throw new Error('DIGEST_INVALIDO')
  const anterior = await recuperar()
  if (anterior) return anterior
  try {
  await executeAtomic(db, qdb => {
    const queries: any[] = []
    if (controle) queries.push({ run: () => qdb.run(sql`INSERT INTO lab_importacao_recibos(namespace,lote,digest,resultado) VALUES (${controle.namespace},${controle.lote},${controle.digest},${JSON.stringify(recibo)})`) })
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
    if (controle) {
      queries.push({ run: () => qdb.run(sql`INSERT INTO lab_importacao_guardas(ok) VALUES (CASE WHEN EXISTS (SELECT 1 FROM lab_importacao_estado WHERE id=1 AND versao=${controle.versao}) THEN 1 ELSE 0 END)`) })
      queries.push({ run: () => qdb.run(sql`DELETE FROM lab_importacao_guardas`) })
    }
    if (queries.length > LIMITE_OPERACOES_PLANO) throw new Error('Limite de operações excedido')
    return queries
  })
  } catch (e) {
    const recuperado = await recuperar()
    if (recuperado) return recuperado
    throw e
  }
  return recibo
}
