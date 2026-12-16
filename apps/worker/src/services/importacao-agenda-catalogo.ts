import { eq, and, isNull } from 'drizzle-orm'
import * as s from '../db/schema'
import { carregarContextoPermissoes, obterEscoposTerritoriaisVisiveis, podeGerenciarAgendaNoEscopo, obterRegionalGestaoAgendaExterna, podeCriarAgendaExterna, podeDelegarOrganizadorSerie } from '../security/permissoes'
import type { ContextoResolucao, ReferenciaImportacao } from './importacao-agenda-resolver'

type Escopo = 'REGIONAL' | 'ADMINISTRACAO' | 'SETOR' | 'CASA' | 'GRUPO_TRABALHO'
type Ref = ReferenciaImportacao
const chave = (tipo: string, id: string) => tipo + ':' + id

// Projeção mínima: nenhuma credencial ou dado de contato. Somente leitura.
// Funções ativas são referências; a projeção por evento valida o público.
// Organizadores ativos, limitados à hierarquia autorizada e ao evento.
export async function carregarCatalogoImportacao(db: any, membroId: string,
  escoposSolicitados: readonly { tipo: Escopo; valor: string }[]): Promise<ContextoResolucao> {
  const contexto = await carregarContextoPermissoes(db, membroId)
  const vis = await obterEscoposTerritoriaisVisiveis(db, contexto)
  const conjuntos = {
    REGIONAL: vis.regionaisIds, ADMINISTRACAO: vis.administracoesIds,
    SETOR: vis.setoresIds, CASA: vis.casasIds, GRUPO_TRABALHO: vis.gruposTrabalhoIds,
  }
  const visivel = (tipo: Escopo, id: string) => vis.tudo || conjuntos[tipo].has(id)
  const catalogo: Ref[] = []
  const ativos = new Map<string, string>()
  function incluir(tipo: Escopo, row: { id: string; nome: string; codigo?: string | null }, pai?: string) {
    const caminho = pai ? pai + ' / ' + row.nome : row.nome
    ativos.set(chave(tipo, row.id), caminho)
    catalogo.push({ ...row, tipo, caminho, ativo: true })
  }
  const [rs, ads, ss, cs, gs] = await Promise.all([
    db.select({ id: s.regionais.id, nome: s.regionais.nome, codigo: s.regionais.codigo }).from(s.regionais).where(eq(s.regionais.ativo, true)).all(),
    db.select({ id: s.administracoes.id, nome: s.administracoes.nome, codigo: s.administracoes.codigo, regionalId: s.administracoes.regionalId }).from(s.administracoes).where(eq(s.administracoes.ativo, true)).all(),
    db.select({ id: s.setores.id, nome: s.setores.nome, codigo: s.setores.codigo, administracaoId: s.setores.administracaoId }).from(s.setores).where(eq(s.setores.ativo, true)).all(),
    db.select({ id: s.casas.id, nome: s.casas.nome, codigo: s.casas.codigo, setorId: s.casas.setorId }).from(s.casas).where(eq(s.casas.ativo, true)).all(),
    db.select({ id: s.gruposTrabalho.id, nome: s.gruposTrabalho.nome, regionalId: s.gruposTrabalho.regionalId, administracaoId: s.gruposTrabalho.administracaoId, setorId: s.gruposTrabalho.setorId }).from(s.gruposTrabalho).where(eq(s.gruposTrabalho.ativo, true)).all(),
  ])
  for (const r of rs) incluir('REGIONAL', r)
  for (const a of ads) { const p = ativos.get(chave('REGIONAL', a.regionalId)); if (p) incluir('ADMINISTRACAO', a, p) }
  for (const t of ss) { const p = ativos.get(chave('ADMINISTRACAO', t.administracaoId)); if (p) incluir('SETOR', t, p) }
  for (const c of cs) { const p = ativos.get(chave('SETOR', c.setorId)); if (p) incluir('CASA', c, p) }
  for (const g of gs) {
    const p = g.regionalId ? ativos.get(chave('REGIONAL', g.regionalId)) : g.administracaoId ? ativos.get(chave('ADMINISTRACAO', g.administracaoId)) : g.setorId ? ativos.get(chave('SETOR', g.setorId)) : undefined
    if (p) incluir('GRUPO_TRABALHO', g, p)
  }
  const avaliados = new Set<string>()
  const permitidos = new Set<string>()
  const delegaveis = new Set<string>()
  const normalizar = (v: string) => v.normalize('NFC').trim().toLocaleLowerCase('pt-BR')
  for (const pedido of escoposSolicitados) {
    const matches = catalogo.filter(r => r.tipo === pedido.tipo && [r.id, r.nome, r.codigo, r.caminho].some(v => typeof v === 'string' && normalizar(v) === normalizar(pedido.valor)))
    if (matches.length !== 1) continue
    const r = matches[0]
    const k = chave(r.tipo, r.id)
    if (avaliados.has(k)) continue
    avaliados.add(k)
    if (visivel(pedido.tipo, r.id) && await podeGerenciarAgendaNoEscopo(db, membroId, pedido.tipo, r.id)) {
      permitidos.add(k)
      if (podeDelegarOrganizadorSerie(contexto) && await podeGerenciarAgendaNoEscopo(db, membroId, pedido.tipo, r.id, false)) delegaveis.add(k)
    }
  }
  const [ls, es, ps, ts] = await Promise.all([
    db.select({ id: s.locais.id, nome: s.locais.nome, escopoTipo: s.locais.escopoTipo, escopoId: s.locais.escopoId }).from(s.locais).where(and(eq(s.locais.ativo, true), isNull(s.locais.proprietarioMembroId))).all(),
    db.select({ id: s.espacosLocal.id, nome: s.espacosLocal.nome, localId: s.espacosLocal.localId }).from(s.espacosLocal).where(and(eq(s.espacosLocal.ativo, true), isNull(s.espacosLocal.proprietarioMembroId))).all(),
    db.select({ id: s.pontosAtendimento.id, nome: s.pontosAtendimento.nome, codigo: s.pontosAtendimento.codigo, setorId: s.pontosAtendimento.setorId }).from(s.pontosAtendimento).where(eq(s.pontosAtendimento.ativo, true)).all(),
    db.select({ id: s.tiposReuniao.id, nome: s.tiposReuniao.nome, codigo: s.tiposReuniao.codigo }).from(s.tiposReuniao).where(eq(s.tiposReuniao.ativo, true)).all(),
  ])
  const referencias = new Set<string>()
  for (const l of ls) {
    catalogo.push({ id: l.id, nome: l.nome, tipo: 'LOCAL', ativo: true })
    // Legado compartilhado somente se há um escopo territorial solicitado e autorizado.
    // Escopo incompleto não é tratado como legado; particulares já foram excluídos.
    const legado = l.escopoTipo === null && l.escopoId === null && permitidos.size > 0
    if (legado || (l.escopoTipo && l.escopoId && ativos.has(chave(l.escopoTipo, l.escopoId)) && visivel(l.escopoTipo as Escopo, l.escopoId))) referencias.add(chave('LOCAL', l.id))
  }
  for (const e of es) {
    catalogo.push({ id: e.id, nome: e.nome, paiId: e.localId, tipo: 'ESPACO', ativo: true })
    if (referencias.has(chave('LOCAL', e.localId))) referencias.add(chave('ESPACO', e.id))
  }
  for (const p of ps) {
    catalogo.push({ id: p.id, nome: p.nome, codigo: p.codigo, paiId: p.setorId, tipo: 'PA', ativo: true })
    if (permitidos.has(chave('SETOR', p.setorId))) referencias.add(chave('PA', p.id))
  }
  for (const t of ts) { catalogo.push({ ...t, tipo: 'TIPO_REUNIAO', ativo: true }); referencias.add(chave('TIPO_REUNIAO', t.id)) }
  const fs = await db.select({ id: s.funcoes.id, nome: s.funcoes.nome, codigo: s.funcoes.codigo }).from(s.funcoes).where(eq(s.funcoes.ativo, true)).all()
  for (const f of fs) { catalogo.push({ ...f, tipo: 'FUNCAO', ativo: true }); referencias.add(chave('FUNCAO', f.id)) }
  const regionalExterna = await obterRegionalGestaoAgendaExterna(db, membroId)
  const externa = !!regionalExterna && await podeCriarAgendaExterna(db, membroId, regionalExterna)
  const organizadores = new Map<string, Set<string>>()
  const ms = await db.select({ id: s.membros.id, nome: s.membros.nome, casaId: s.membros.casaId,
    setorId: s.casas.setorId, administracaoId: s.setores.administracaoId, regionalId: s.administracoes.regionalId })
    .from(s.membros).innerJoin(s.casas, eq(s.casas.id, s.membros.casaId))
    .innerJoin(s.setores, eq(s.setores.id, s.casas.setorId))
    .innerJoin(s.administracoes, eq(s.administracoes.id, s.setores.administracaoId))
    .innerJoin(s.regionais, eq(s.regionais.id, s.administracoes.regionalId))
    .where(and(eq(s.membros.ativo, true), eq(s.casas.ativo, true), eq(s.setores.ativo, true),
      eq(s.administracoes.ativo, true), eq(s.regionais.ativo, true))).all()
  for (const m of ms) {
    const escopos = new Set<string>([
      chave('CASA', m.casaId), chave('SETOR', m.setorId),
      chave('ADMINISTRACAO', m.administracaoId), chave('REGIONAL', m.regionalId),
    ].filter(k => permitidos.has(k)))
    // O próprio ator pode organizar nos escopos territoriais que está autorizado a gerir.
    // Não amplia a elegibilidade de terceiros nem a regra de agenda externa.
    if (m.id === membroId) for (const k of permitidos) escopos.add(k)
    if (externa && m.regionalId === regionalExterna) escopos.add('EXTERNA')
    // Para GT, exige vínculo funcional ativo e escopo gerenciável.
    organizadores.set(m.id, escopos)
    catalogo.push({ id: m.id, nome: m.nome, tipo: 'MEMBRO', ativo: true })
  }
  const vinculosGt = await db.select({ membroId: s.vinculosFuncionais.membroId, gtId: s.vinculosFuncionais.grupoTrabalhoId })
    .from(s.vinculosFuncionais).innerJoin(s.funcoes, eq(s.funcoes.id, s.vinculosFuncionais.funcaoId))
    .where(and(eq(s.vinculosFuncionais.ativo, true), eq(s.funcoes.ativo, true))).all()
  for (const v of vinculosGt) {
    if (v.gtId && permitidos.has(chave('GRUPO_TRABALHO', v.gtId))) organizadores.get(v.membroId)?.add(chave('GRUPO_TRABALHO', v.gtId))
  }
  for (const [id, escopos] of organizadores) if (escopos.size) referencias.add(chave('MEMBRO', id))
  return {
    catalogo,
    podeOrganizar: (id, tipo, escopoId, abrangencia) => {
      const alvo = abrangencia === 'TERRITORIAL' && tipo && escopoId ? chave(tipo, escopoId) : 'EXTERNA'
      if (!organizadores.get(id)?.has(alvo)) return false
      return id === membroId || (alvo === 'EXTERNA' ? externa : delegaveis.has(alvo))
    },
    podeUsarReferencia: r => permitidos.has(chave(r.tipo, r.id)) || referencias.has(chave(r.tipo, r.id)),
    podeCriar: (tipo, id, abrangencia) => abrangencia === 'TERRITORIAL' ? !!tipo && !!id && permitidos.has(chave(tipo, id)) : (abrangencia === 'NACIONAL' || abrangencia === 'INTERNACIONAL') && externa,
  }
}
