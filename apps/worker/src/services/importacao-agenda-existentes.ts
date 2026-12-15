import { and, eq, sql } from 'drizzle-orm'
import { eventos as e } from '../db/schema'
import { condicaoEventosVisiveis } from '../security/eventos'
import type { ContextoPermissoes } from '../security/permissoes'
import type { OcorrenciaImportacao } from './importacao-agenda-conflitos'

const LIMITE_EXISTENTES = 10000

// Consulta apenas compromissos institucionais ativos e visíveis ao ator.
// A projeção de destinatários será uma etapa separada: não inferir público.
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
  return rows.map(r => ({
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
