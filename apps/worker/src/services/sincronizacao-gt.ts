import { and, eq, gt, or, sql } from 'drizzle-orm'
import {
  convocacoes, convocacaoFuncoes, convocacaoDestinatarios,
  convocacaoDestinatarioEvidencias, eventos, funcoes, membros,
  vinculosFuncionais, gruposTrabalho, casas,
} from '../db/schema'

// Consultar o estado persistido dentro do mesmo batch da publicação ou do vínculo.
const uuidSql = sql`(lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) ||
  '-4' || substr(lower(hex(randomblob(2))), 2) || '-a' ||
  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))))`

export function queriesSincronizacaoGtAtual(
  qdb: any,
  agoraIso: string,
  filtro: { convocacaoId: string; vinculoId?: never } | { vinculoId: string; convocacaoId?: never },
) {
  const condicoes = and(
    eq(vinculosFuncionais.ativo, true),
    eq(membros.ativo, true),
    eq(funcoes.ativo, true),
    eq(gruposTrabalho.ativo, true),
    eq(convocacoes.status, 'PUBLICADA'),
    eq(convocacoes.ativo, true),
    eq(eventos.ativo, true),
    eq(eventos.abrangencia, 'TERRITORIAL'),
    eq(eventos.pessoal, false),
    filtro.convocacaoId ? eq(convocacoes.id, filtro.convocacaoId) : gt(eventos.fimEm, agoraIso),
    filtro.vinculoId ? eq(vinculosFuncionais.id, filtro.vinculoId) : undefined,
    or(
      eq(vinculosFuncionais.grupoTrabalhoId, gruposTrabalho.id),
      eq(vinculosFuncionais.regionalId, gruposTrabalho.regionalId),
      eq(vinculosFuncionais.administracaoId, gruposTrabalho.administracaoId),
      eq(vinculosFuncionais.setorId, gruposTrabalho.setorId),
    ),
    sql`(${eventos.pontoAtendimentoId} IS NULL OR EXISTS (
      SELECT 1 FROM ${casas} WHERE ${casas.id} = ${membros.casaId}
      AND ${casas.ativo} = 1 AND ${casas.pontoAtendimentoId} = ${eventos.pontoAtendimentoId}
    ))`,
  )
  const elegiveis = (selecao: any) => qdb.select(selecao)
    .from(vinculosFuncionais)
    .innerJoin(membros, eq(membros.id, vinculosFuncionais.membroId))
    .innerJoin(funcoes, eq(funcoes.id, vinculosFuncionais.funcaoId))
    .innerJoin(convocacaoFuncoes, eq(convocacaoFuncoes.funcaoId, funcoes.id))
    .innerJoin(convocacoes, eq(convocacoes.id, convocacaoFuncoes.convocacaoId))
    .innerJoin(eventos, eq(eventos.id, convocacoes.eventoId))
    .innerJoin(gruposTrabalho, eq(gruposTrabalho.id, eventos.grupoTrabalhoId))

  return [
    qdb.insert(convocacaoDestinatarios).select(
      elegiveis({
        id: uuidSql,
        convocacaoId: convocacoes.id,
        membroId: membros.id,
        createdAt: sql`${agoraIso}`,
      }).where(condicoes).groupBy(convocacoes.id, membros.id)
    ).onConflictDoNothing(),
    qdb.insert(convocacaoDestinatarioEvidencias).select(
      elegiveis({
        id: uuidSql,
        convocacaoDestinatarioId: convocacaoDestinatarios.id,
        funcaoId: funcoes.id,
        vinculoFuncionalId: vinculosFuncionais.id,
        funcaoNomeSnapshot: funcoes.nome,
        escopoTipoSnapshot: sql`CASE
          WHEN ${vinculosFuncionais.regionalId} IS NOT NULL THEN 'REGIONAL'
          WHEN ${vinculosFuncionais.administracaoId} IS NOT NULL THEN 'ADMINISTRACAO'
          WHEN ${vinculosFuncionais.setorId} IS NOT NULL THEN 'SETOR'
          WHEN ${vinculosFuncionais.grupoTrabalhoId} IS NOT NULL THEN 'GRUPO_TRABALHO'
          ELSE NULL END`,
        escopoIdSnapshot: sql`COALESCE(${vinculosFuncionais.regionalId},
          ${vinculosFuncionais.administracaoId}, ${vinculosFuncionais.setorId},
          ${vinculosFuncionais.grupoTrabalhoId})`,
        createdAt: sql`${agoraIso}`,
      }).innerJoin(convocacaoDestinatarios, and(
        eq(convocacaoDestinatarios.convocacaoId, convocacoes.id),
        eq(convocacaoDestinatarios.membroId, membros.id),
      )).where(condicoes)
    ).onConflictDoNothing(),
  ]
}
