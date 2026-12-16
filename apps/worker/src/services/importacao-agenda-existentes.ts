import { and, eq, sql, exists } from 'drizzle-orm'
import { eventos as e, convocacoes as c, convocacaoDestinatarios as d, membros as m } from '../db/schema'
import { condicaoEventosVisiveis } from '../security/eventos'
import type { ContextoPermissoes } from '../security/permissoes'
import type { OcorrenciaImportacao } from './importacao-agenda-conflitos'
import { condicaoMembroNoPaDoEvento } from './projecao-convocacao-pa'

const LIMITE_EXISTENTES = 10000
const LIMITE_DESTINATARIOS = 100000

export class LimiteCompromissosExistentes extends Error {
  readonly code: 'LIMITE_EVENTOS_EXISTENTES' | 'LIMITE_DESTINATARIOS_EXISTENTES'
  constructor(tipo: 'eventos' | 'destinatarios') {
    super(tipo === 'eventos'
      ? 'Limite de compromissos existentes excedido (10.000 eventos). Dividir a planilha não reduz a consulta anual.'
      : 'Limite de destinatários dos compromissos existentes excedido (100.000 destinatários). Dividir a planilha não reduz a consulta anual.')
    this.code = tipo === 'eventos' ? 'LIMITE_EVENTOS_EXISTENTES' : 'LIMITE_DESTINATARIOS_EXISTENTES'
  }
}

type EventoExistente = Pick<typeof e.$inferSelect,
    'id' | 'titulo' | 'inicioEm' | 'fimEm' | 'modalidade' | 'localId' | 'espacoId' |
    'regionalId' | 'administracaoId' | 'setorId' | 'casaId' | 'grupoTrabalhoId' | 'abrangencia' |
    'destinoUf' | 'destinoPaisCodigo' | 'destinoCidadeLocal' | 'urlOnline' |
    'pontoAtendimentoId' | 'tipoReuniaoId' | 'grupoEquivalenciaId'>

// Consulta apenas compromissos institucionais ativos e visíveis ao ator.
// Público materializado de convocações publicadas, sem inferir público de eventos sem convocação.
export async function carregarCompromissosImportacao(db: any, contexto: ContextoPermissoes): Promise<OcorrenciaImportacao[]> {
  const visibilidade = await condicaoEventosVisiveis(db, contexto)
  const filtro = and(
    eq(e.ativo, true), eq(e.pessoal, false), visibilidade,
    // Ano civil de São Paulo, incluindo a janela de transição de uma hora.
    sql`julianday(${e.fimEm}) >= julianday('2027-01-01T02:00:00Z')`,
    sql`julianday(${e.inicioEm}) <= julianday('2028-01-01T04:00:00Z')`,
  )
  // A primeira leitura só delimita os IDs. Não reutiliza campos potencialmente obsoletos.
  const selecionados = await db.select({ id: e.id }).from(e).where(filtro)
    .limit(LIMITE_EXISTENTES + 1).all() as {id:string}[]
  if (selecionados.length > LIMITE_EXISTENTES) throw new LimiteCompromissosExistentes('eventos')
  const rows: EventoExistente[] = []
  const publicos = new Map<string, Set<string>>()
  let total = 0
  for (let i = 0; i < selecionados.length; i += 80) {
    const ids = selecionados.slice(i, i + 80).map(r => r.id)
    const membroAtivo = db.select({ id: m.id }).from(m).where(and(eq(m.id, d.membroId), eq(m.ativo, true)))
    // Campos e público no mesmo statement; metadados retornados apenas uma vez por evento.
    // LEFT JOIN conserva a diferença entre publicação vazia e público desconhecido.
    const lote = await db.select({
      eventoId: e.id, publicada: c.id, membroId: d.membroId,
      dados: sql<string | null>`case when row_number() over (partition by ${e.id}) = 1 then json_object(
          'id', ${e.id},
          'titulo', ${e.titulo},
          'inicioEm', ${e.inicioEm},
          'fimEm', ${e.fimEm},
          'modalidade', ${e.modalidade},
          'localId', ${e.localId},
          'espacoId', ${e.espacoId},
          'regionalId', ${e.regionalId},
          'administracaoId', ${e.administracaoId},
          'setorId', ${e.setorId},
          'casaId', ${e.casaId},
          'grupoTrabalhoId', ${e.grupoTrabalhoId},
          'abrangencia', ${e.abrangencia},
          'destinoUf', ${e.destinoUf},
          'destinoPaisCodigo', ${e.destinoPaisCodigo},
          'destinoCidadeLocal', ${e.destinoCidadeLocal},
          'urlOnline', ${e.urlOnline},
          'pontoAtendimentoId', ${e.pontoAtendimentoId},
          'tipoReuniaoId', ${e.tipoReuniaoId},
          'grupoEquivalenciaId', ${e.grupoEquivalenciaId}
        ) else null end`,
    }).from(e)
      .leftJoin(c, and(eq(c.eventoId, e.id), eq(c.status, 'PUBLICADA'), eq(c.ativo, true)))
      .leftJoin(d, and(eq(d.convocacaoId, c.id), exists(membroAtivo), condicaoMembroNoPaDoEvento(c.eventoId, d.membroId)))
      .where(and(sql`${e.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`, filtro))
      // Até um marcador sem membro por evento (publicado ou não).
      .limit(LIMITE_DESTINATARIOS + 1 - total + ids.length).all() as {eventoId:string;publicada:string|null;membroId:string|null;dados:string|null}[]
    for (const item of lote) {
      if (item.dados !== null) rows.push(JSON.parse(item.dados) as EventoExistente)
      if (item.publicada === null) continue
      const publico = publicos.get(item.eventoId) ?? new Set<string>()
      if (item.membroId !== null) {
        if (++total > LIMITE_DESTINATARIOS) throw new LimiteCompromissosExistentes('destinatarios')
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
