import { EventoCreate, SerieCreate, generateOccurrences } from '@piedade/shared'
import { JANELA_TRANSICAO_MS, tipoConflitoTemporal, saoReunioesAlternativas, type EventoTemporal } from './conflitos-agenda'
import type { resolverRegistroAgenda2027 } from './importacao-agenda-resolver'

type Resolvido = NonNullable<ReturnType<typeof resolverRegistroAgenda2027>['registro']>
export const LIMITE_OCORRENCIAS_IMPORTACAO = 10000
export class SerieSemOcorrencias extends Error {}
export class LimiteAnaliseImportacao extends Error {}
const LIMITE_COMPARACOES = 500000
const LIMITE_ACHADOS = 10000
// Orçamento adicional ao de pares: públicos importados e existentes têm
// tetos de 100 mil cada. O limite de sondagens é conservador e experimental.
const LIMITE_MEMBROS_INDEXADOS = 200000
const LIMITE_SONDAGENS_PUBLICO = 5000000
export class LimitePublicoImportacao extends Error {
  constructor() { super('Limite de análise de público excedido; divida a importação') }
}

export type OcorrenciaImportacao = EventoTemporal & {
  chave: string
  linha: number | null // null = compromisso já existente
  titulo: string
  escopo: string
  espacoId?: string | null
  abrangencia?: string | null
  destino?: string | null
  urlOnline?: string | null
  // Projeção de destinatários elegíveis, calculada no servidor; nunca enviada pelo cliente.
  membrosIds?: readonly string[]
}

export type AchadoImportacao = {
  linha: number
  outraLinha: number | null
  tipo: 'DUPLICIDADE' | 'OCUPACAO_LOCAL' | 'SOBREPOSICAO' | 'PROXIMIDADE'
  inicioEm: string
}

function escopo(p: { regionalId?: string | null; administracaoId?: string | null; setorId?: string | null; casaId?: string | null; grupoTrabalhoId?: string | null }) {
  const campos = ['regionalId', 'administracaoId', 'setorId', 'casaId', 'grupoTrabalhoId'] as const
  return campos.filter(k => p[k]).map(k => k + ':' + p[k]).join('|')
}

// Expansão com o mesmo motor de séries da aplicação. Ainda não resolve público nem
// equivalências persistidas; essas projeções devem ser fornecidas pelo servidor.
export function expandirImportacao(registros: readonly Resolvido[]): OcorrenciaImportacao[] {
  const saida: OcorrenciaImportacao[] = []
  for (const r of registros) {
    if (r.tipo === 'EVENTO') {
      const p = EventoCreate.parse(r.payload)
      saida.push({
        chave: r.linha + ':0', linha: r.linha, titulo: p.titulo,
        inicioEm: p.inicioEm, fimEm: p.fimEm, modalidade: p.modalidade,
        localId: p.localId, espacoId: p.espacoId, escopo: escopo(p),
        abrangencia: p.abrangencia, destino: JSON.stringify([p.destinoUf ?? null, p.destinoPaisCodigo ?? null, p.destinoCidadeLocal ?? null]),
        urlOnline: p.urlOnline, setorId: p.setorId,
        pontoAtendimentoId: p.pontoAtendimentoId, tipoReuniaoId: p.tipoReuniaoId,
      })
    } else {
      const p = SerieCreate.parse(r.payload)
      const ocorrencias = generateOccurrences(p)
      if (!ocorrencias.length) throw new SerieSemOcorrencias('Linha ' + r.linha + ': série sem ocorrências')
      for (const [i, o] of ocorrencias.entries()) {
        saida.push({ ...o, chave: r.linha + ':' + i, linha: r.linha, titulo: p.titulo,
          modalidade: p.modalidade, localId: p.localId, espacoId: p.espacoId,
          escopo: escopo(p), setorId: p.setorId, abrangencia: 'TERRITORIAL',
          destino: JSON.stringify([null, null, null]), urlOnline: p.urlOnline })
      }
    }
    if (saida.length > LIMITE_OCORRENCIAS_IMPORTACAO) throw new LimiteAnaliseImportacao('Limite de ocorrências da importação excedido')
  }
  return saida
}

const normalizar = (s: string) => s.normalize('NFC').trim().toLocaleLowerCase('pt-BR')
function assinatura(o: OcorrenciaImportacao) {
  return JSON.stringify([normalizar(o.titulo), o.escopo, o.abrangencia ?? 'TERRITORIAL',
    Date.parse(o.inicioEm), Date.parse(o.fimEm), o.modalidade, o.localId ?? null, o.espacoId ?? null,
    o.pontoAtendimentoId ?? null, o.tipoReuniaoId ?? null, o.destino ?? null, o.urlOnline ?? null])
}

// Achados de prévia, não decisões de autorização. Não retorna IDs ou nomes de
// compromissos existentes. A API deverá filtrar dados e revalidar antes da gravação.
export function detectarAchadosImportacao(importadas: readonly OcorrenciaImportacao[], existentes: readonly OcorrenciaImportacao[]) {
  if (importadas.length > LIMITE_OCORRENCIAS_IMPORTACAO) throw new LimiteAnaliseImportacao('Limite de ocorrências da importação excedido')
  // Cada linha expandida compartilha a referência de público. O cache é
  // exclusivamente desta execução, sem compartilhar dados entre requisições.
  const publicos = new WeakMap<readonly string[], Set<string>>()
  let indexados = 0, sondagens = 0
  function conjunto(ids: readonly string[] | undefined) {
    if (!ids) return null
    let membros = publicos.get(ids)
    if (!membros) {
      indexados += ids.length
      if (indexados > LIMITE_MEMBROS_INDEXADOS) throw new LimitePublicoImportacao()
      membros = new Set(ids)
      publicos.set(ids, membros)
    }
    return membros
  }
  function intersecta(a: Set<string>, b: Set<string>) {
    if (a === b) return a.size > 0
    const menor = a.size <= b.size ? a : b
    const maior = menor === a ? b : a
    for (const id of menor) {
      if (++sondagens > LIMITE_SONDAGENS_PUBLICO) throw new LimitePublicoImportacao()
      if (maior.has(id)) return true
    }
    return false
  }
  const todos = [...importadas, ...existentes].map(o => {
    const inicio = Date.parse(o.inicioEm), fim = Date.parse(o.fimEm)
    if (!Number.isFinite(inicio) || !Number.isFinite(fim) || fim <= inicio) throw new Error('Intervalo inválido na prévia')
    return { o, inicio, fim, assinatura: assinatura(o), membros: conjunto(o.membrosIds) }
  }).sort((a, b) => a.inicio - b.inicio)
  // Índice do próximo item importado: compromissos existentes jamais percorrem
  // outros existentes, mesmo em janelas densas. A ordem temporal permanece igual.
  const proximaImportada = new Array<number>(todos.length + 1)
  proximaImportada[todos.length] = todos.length
  for (let i = todos.length - 1; i >= 0; i--) {
    proximaImportada[i] = todos[i].o.linha !== null ? i : proximaImportada[i + 1]
  }
  const achados: AchadoImportacao[] = []
  let comparacoes = 0
  for (let i = 0; i < todos.length; i++) {
    const a = todos[i]
    const avancar = (j: number) => a.o.linha === null ? proximaImportada[j + 1] : j + 1
    for (let j = avancar(i); j < todos.length; j = avancar(j)) {
      const b = todos[j]
      if (b.inicio > a.fim + JANELA_TRANSICAO_MS) break
      if (++comparacoes > LIMITE_COMPARACOES) throw new LimiteAnaliseImportacao('Limite de comparações excedido; divida a importação')
      const emitir = (tipo: AchadoImportacao['tipo']) => {
        const primeiro = a.o.linha !== null ? a.o : b.o
        const outro = primeiro === a.o ? b.o : a.o
        achados.push({ linha: primeiro.linha!, outraLinha: outro.linha, tipo, inicioEm: primeiro.inicioEm })
        if (achados.length > LIMITE_ACHADOS) throw new LimiteAnaliseImportacao('Limite de achados excedido; divida a importação')
      }
      if (a.assinatura === b.assinatura) { emitir('DUPLICIDADE'); continue }
      const tipo = tipoConflitoTemporal(a.o, b.o)
      if (!tipo) continue
      // Ocupação é um alerta físico independente da exceção de público de PA.
      if (tipo === 'SOBREPOSICAO' && a.o.modalidade !== 'ONLINE' && b.o.modalidade !== 'ONLINE' &&
        a.o.localId && a.o.localId === b.o.localId &&
        (!a.o.espacoId || !b.o.espacoId || a.o.espacoId === b.o.espacoId)) emitir('OCUPACAO_LOCAL')
      if (a.membros && b.membros && !saoReunioesAlternativas(a.o, b.o) &&
        intersecta(a.membros, b.membros)) emitir(tipo)
    }
  }
  return { achados, publicoIncompleto: todos.some(x => x.membros === null) }
}
