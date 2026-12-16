import { and, eq, sql, inArray, exists } from 'drizzle-orm'
import { eventos as e, convocacoes as c, convocacaoDestinatarios as d, membros as m } from '../db/schema'
import { condicaoEventosVisiveis } from '../security/eventos'
import type { ContextoPermissoes } from '../security/permissoes'
import type { OcorrenciaImportacao } from './importacao-agenda-conflitos'
import { condicaoMembroNoPaDoEvento } from './projecao-convocacao-pa'

const LIMITE_EXISTENTES = 10000

// Consulta apenas compromissos institucionais ativos e visíveis ao ator.
// Público materializado de convocações publicadas, sem inferir público de eventos sem convocação.
export async function carregarCompromissosImportacao(db: any, contexto: ContextoPermissoes): Promise<OcorrenciaImportacao[]> {
  const visibilidade = await condicaoEventosVisiveis(db, contexto)
  const rows = await db.select({
    id: e.id, titulo: e.titulo, inicioEm: e.inicioEm, fimEm: e.fimEm,
    modalidade: e.modalidade, localId: e.localId, espacoId: e.espacoId,
    regionalId: e.regionalId, administracaoId: e.administracaoId, setorId: e.setorId,
    casaId: e.casaId, grupoTrabalhoId: e.grupoTrabalhoId, abrangencia: e.abrangencia,
    destinoUf: e.destinoUf, destinoPaisCodigo: e.destinoPaisCodigo, destinoCidadeLocal: e.destinoCidadeLocal,
    urlOnline: e.urlOnline, pontoAtendimentoId: e.pontoAtendimentoId,
    tipoReuniaoId: e.tipoReuniaoId, grupoEquivalenciaId: e.grupoEquivalenciaId,
  }).from(e).where(and(
    eq(e.ativo, true), eq(e.pessoal, false), visibilidade,
    // Ano civil de São Paulo, incluindo a janela de transição de uma hora.
    sql`julianday(${e.fimEm}) >= julianday('2027-01-01T02:00:00Z')`,
    sql`julianday(${e.inicioEm}) <= julianday('2028-01-01T04:00:00Z')`,
  )).limit(LIMITE_EXISTENTES + 1).all() as Pick<typeof e.$inferSelect,
    'id' | 'titulo' | 'inicioEm' | 'fimEm' | 'modalidade' | 'localId' | 'espacoId' |
    'regionalId' | 'administracaoId' | 'setorId' | 'casaId' | 'grupoTrabalhoId' | 'abrangencia' |
    'destinoUf' | 'destinoPaisCodigo' | 'destinoCidadeLocal' | 'urlOnline' |
    'pontoAtendimentoId' | 'tipoReuniaoId' | 'grupoEquivalenciaId'>[]
  if (rows.length > LIMITE_EXISTENTES) throw new Error('Limite de compromissos existentes excedido')
  const publicos = new Map<string, Set<string>>()
  let total = 0
  for (let i = 0; i < rows.length; i += 80) {
    const ids = rows.slice(i, i + 80).map(r => r.id)
    // Um único statement por lote: publicação e público ativo no mesmo snapshot.
    // O filtro do membro fica no JOIN para conservar o marcador de público vazio.
    const membroAtivo = db.select({ id: m.id }).from(m).where(and(eq(m.id, d.membroId), eq(m.ativo, true)))
    const destinatarios = await db.select({ eventoId: c.eventoId, membroId: d.membroId }).from(c)
      .leftJoin(d, and(eq(d.convocacaoId, c.id), exists(membroAtivo), condicaoMembroNoPaDoEvento(c.eventoId, d.membroId)))
      .where(and(inArray(c.eventoId, ids), eq(c.status, 'PUBLICADA'), eq(c.ativo, true)))
      // Convocação única por evento: até ids.length marcadores nulos adicionais.
      .limit(100001 - total + ids.length).all() as {eventoId:string;membroId:string|null}[]
    for (const item of destinatarios) {
      const publico = publicos.get(item.eventoId) ?? new Set<string>()
      if (item.membroId !== null) {
        if (++total > 100000) throw new Error('Limite de destinatários existentes excedido')
        publico.add(item.membroId)
      }
      publicos.set(item.eventoId, publico)
    }
  }
  return rows.map(r => ({
    membrosIds: publicos.has(r.id) ? [...publicos.get(r.id)!] : undefined,
    chave: r.id, linha: null, titulo: r.titulo, inicioEm: r.inicioEm, fimEm: r.fimEm,
    modalidade: r.modalidade, localId: r.localId, espacoId: r.espacoId,
    escopo: r.abrangencia === 'TERRITORIAL'
      ? (['regionalId','administracaoId','setorId','casaId','grupoTrabalhoId'] as const)
        .filter(k => r[k]).map(k => k + ':' + r[k]).join('|')
      : '',
    abrangencia: r.abrangencia, destino: JSON.stringify([r.destinoUf, r.destinoPaisCodigo, r.destinoCidadeLocal]),
    urlOnline: r.urlOnline, setorId: r.setorId, pontoAtendimentoId: r.pontoAtendimentoId,
    tipoReuniaoId: r.tipoReuniaoId, grupoEquivalenciaId: r.grupoEquivalenciaId,
  }))
}
