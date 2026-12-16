// Exclusivamente para testes locais. Não exportar via aplicação nem montar rota.
// Recibos e guardas experimentais em tabelas exclusivas do laboratório.
// Não implementa autorização nem guardas de produção.
import { sql } from 'drizzle-orm'
import { executeAtomic } from '../db/batch'
import { eventos, seriesRecorrencia, convocacoes, convocacaoFuncoes } from '../db/schema'
import { criarAuditQuery, extrairEscopoDoEvento } from '../services/auditoria'
import { planejarPersistenciaAgenda2027, LIMITE_OPERACOES_PLANO } from '../services/importacao-agenda-plano'

import { revalidarPlanoInterno } from '../services/importacao-agenda-revalidacao'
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
  if (anterior) {
    if (controle) {
      const estado = await db.get(sql`SELECT versao FROM lab_importacao_estado WHERE id=1`) as {versao:number} | undefined
      if (estado?.versao !== controle.versao) throw new Error('ESTADO_DESATUALIZADO')
    }
    return anterior
  }
  try {
  await executeAtomic(db, qdb => {
    const queries: any[] = []
    const comando = (statement: ReturnType<typeof sql>) => typeof qdb.labPrepare === 'function' ? qdb.labPrepare(statement) : { run: () => qdb.run(statement) }
    // Conferir antes das próprias escritas, dentro da mesma transação SQLite.
    if (controle) {
      queries.push(comando(sql`INSERT INTO lab_importacao_guardas(ok) VALUES (CASE WHEN EXISTS (SELECT 1 FROM lab_importacao_estado WHERE id=1 AND versao=${controle.versao}) THEN 1 ELSE 0 END)`))
      queries.push(comando(sql`DELETE FROM lab_importacao_guardas`))
    }
    if (controle) {
      queries.push(comando(sql`INSERT INTO lab_importacao_recibos(namespace,lote,digest,resultado) VALUES (${controle.namespace},${controle.lote},${controle.digest},${JSON.stringify(recibo)})`))
      for (const codigo of plano.codigos) queries.push(comando(sql`INSERT INTO lab_importacao_codigos(namespace,codigo,lote) VALUES (${controle.namespace},${codigo},${controle.lote})`))
    }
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
  } catch (e) {
    const recuperado = await recuperar()
    if (recuperado && controle) {
      const estado = await db.get(sql`SELECT versao FROM lab_importacao_estado WHERE id=1`) as {versao:number} | undefined
      // A alteração da versão, inclusive pelo vencedor, exige nova revalidação.
      if (estado?.versao === controle.versao) return recuperado
    }
    throw e
  }
  return recibo
}

// A versão é capturada antes de carregar o contexto; qualquer alteração
// rastreada durante a leitura ou antes do batch invalida a operação.
// O laboratório exige que todas as mudanças relevantes incrementem a versão.
export async function executarRevalidadoLaboratorio(
  db: any, entrada: unknown, digestPrevia: string, lote: string,
  carregarContexto: () => Promise<Parameters<typeof revalidarPlanoInterno>[1]>
) {
  const estado = await db.get(sql`SELECT versao FROM lab_importacao_estado WHERE id=1`) as {versao:number} | undefined
  if (!estado || !Number.isSafeInteger(estado.versao)) throw new Error('ESTADO_INDISPONIVEL')
  const contexto = await carregarContexto()
  if (!contexto.namespace.trim() || !lote.trim()) throw new Error('Controle inválido')
  const anterior = await db.get(sql`SELECT digest FROM lab_importacao_recibos WHERE namespace=${contexto.namespace} AND lote=${lote}`) as {digest:string} | undefined
  const r = await revalidarPlanoInterno(entrada, contexto, digestPrevia, anterior ? 'RECUPERAR_RECIBO' : 'NOVA_GRAVACAO')
  if (!r.aptoParaEnsaio) throw new Error(r.motivo)
  const digest = await digestLaboratorio(r.resolvidos, contexto.atorId, contexto.namespace)
  if (anterior) {
    // Somente leitura: nunca cair no executor se o recibo desaparecer.
    const atual = await db.get(sql`SELECT r.digest, r.resultado, e.versao FROM lab_importacao_recibos r CROSS JOIN lab_importacao_estado e WHERE r.namespace=${contexto.namespace} AND r.lote=${lote} AND e.id=1`) as {digest:string;resultado:string;versao:number} | undefined
    if (!atual || atual.versao !== estado.versao) throw new Error('ESTADO_DESATUALIZADO')
    if (anterior.digest !== digest || atual.digest !== digest) throw new Error('CONTEUDO_DIFERENTE')
    return JSON.parse(atual.resultado) as {series:string[];eventos:string[];convocacoes:string[]}
  }
  return executarImportacaoLaboratorio(db, r.resolvidos, contexto.atorId, {
    namespace: contexto.namespace, lote, digest, versao: estado.versao,
  })
}
