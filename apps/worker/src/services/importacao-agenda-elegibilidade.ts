import { and, eq, or, inArray, sql, isNull } from 'drizzle-orm'
import { membros, funcoes, vinculosFuncionais as v, casas, setores, administracoes, regionais, gruposTrabalho } from '../db/schema'

type EscopoEvento = {
  regionalId?: string | null
  administracaoId?: string | null
  setorId?: string | null
  casaId?: string | null
  grupoTrabalhoId?: string | null
  pontoAtendimentoId?: string | null
  abrangencia?: string
}

// Projeção somente leitura, baseada nas regras de publicação de develop
// (PR #491 e DCO). Não materializa destinatários ou evidências.
// A prévia não substitui a revalidação de autorização e de estado na gravação.
export async function projetarDestinatariosImportacao(db: any, evento: EscopoEvento, idsFuncoes: readonly string[]): Promise<string[]> {
  if (evento.abrangencia && evento.abrangencia !== 'TERRITORIAL') throw new Error('Convocação externa não suportada')
  const ids = [...new Set(idsFuncoes)]
  if (!ids.length) return []
  if (ids.length > 80) throw new Error('Limite de funções por projeção excedido')
  const escopos = [evento.regionalId, evento.administracaoId, evento.setorId, evento.casaId, evento.grupoTrabalhoId].filter(Boolean)
  if (escopos.length !== 1) throw new Error('Escopo de convocação inválido')
  // A publicação rejeita a seleção inteira se uma função foi removida/inativada.
  const ativas = await db.select({ id: funcoes.id }).from(funcoes)
    .where(and(inArray(funcoes.id, ids), eq(funcoes.ativo, true))).all()
  if (ativas.length !== ids.length) throw new Error('Função convocada indisponível')
  const conditions = [eq(v.ativo, true), eq(membros.ativo, true), eq(funcoes.ativo, true), inArray(v.funcaoId, ids)]
  if (evento.pontoAtendimentoId) {
    const casasPa = db.select({ id: casas.id }).from(casas).where(and(eq(casas.ativo, true), eq(casas.pontoAtendimentoId, evento.pontoAtendimentoId)))
    conditions.push(inArray(membros.casaId, casasPa))
  }
  const dco = and(eq(funcoes.codigo, 'DCO'), eq(v.casaId, membros.casaId))
  if (evento.casaId) {
    const ativas = db.select({ id: casas.id }).from(casas).where(eq(casas.ativo, true))
    conditions.push(eq(v.casaId, evento.casaId))
    conditions.push(or(isNull(funcoes.codigo), sql`${funcoes.codigo} != 'DCO'`, and(eq(v.casaId, membros.casaId), inArray(v.casaId, ativas)))!)
  } else if (evento.setorId) {
    const elegiveis = db.select({ id: casas.id }).from(casas).innerJoin(setores, eq(setores.id, casas.setorId))
      .where(and(eq(casas.ativo, true), eq(setores.ativo, true),
        evento.pontoAtendimentoId ? eq(casas.pontoAtendimentoId, evento.pontoAtendimentoId) : eq(casas.setorId, evento.setorId)))
    conditions.push(or(eq(v.setorId, evento.setorId), and(dco, inArray(v.casaId, elegiveis)))!)
  } else if (evento.administracaoId) {
    const elegiveis = db.select({ id: casas.id }).from(casas).innerJoin(setores, eq(setores.id, casas.setorId))
      .innerJoin(administracoes, eq(administracoes.id, setores.administracaoId))
      .where(and(eq(setores.administracaoId, evento.administracaoId), eq(casas.ativo, true), eq(setores.ativo, true), eq(administracoes.ativo, true)))
    conditions.push(or(eq(v.administracaoId, evento.administracaoId), and(dco, inArray(v.casaId, elegiveis)))!)
  } else if (evento.regionalId) {
    const elegiveis = db.select({ id: casas.id }).from(casas).innerJoin(setores, eq(setores.id, casas.setorId))
      .innerJoin(administracoes, eq(administracoes.id, setores.administracaoId)).innerJoin(regionais, eq(regionais.id, administracoes.regionalId))
      .where(and(eq(administracoes.regionalId, evento.regionalId), eq(casas.ativo, true), eq(setores.ativo, true), eq(administracoes.ativo, true), eq(regionais.ativo, true)))
    conditions.push(or(eq(v.regionalId, evento.regionalId), and(dco, inArray(v.casaId, elegiveis)))!)
  } else if (evento.grupoTrabalhoId) {
    const grupo = await db.select({ regionalId: gruposTrabalho.regionalId, administracaoId: gruposTrabalho.administracaoId, setorId: gruposTrabalho.setorId })
      .from(gruposTrabalho).where(and(eq(gruposTrabalho.id, evento.grupoTrabalhoId), eq(gruposTrabalho.ativo, true))).get()
    if (!grupo) throw new Error('Grupo de Trabalho indisponível')
    conditions.push(or(eq(v.grupoTrabalhoId, evento.grupoTrabalhoId),
      grupo.regionalId ? eq(v.regionalId, grupo.regionalId) : undefined,
      grupo.administracaoId ? eq(v.administracaoId, grupo.administracaoId) : undefined,
      grupo.setorId ? eq(v.setorId, grupo.setorId) : undefined)!)
  }
  const rows = await db.select({ membroId: membros.id }).from(v)
    .innerJoin(membros, eq(membros.id, v.membroId)).innerJoin(funcoes, eq(funcoes.id, v.funcaoId))
    .where(and(...conditions)).groupBy(membros.id).limit(10001).all() as { membroId: string }[]
  if (rows.length > 10000) throw new Error('Limite de destinatários excedido')
  return rows.map(r => r.membroId)
}
