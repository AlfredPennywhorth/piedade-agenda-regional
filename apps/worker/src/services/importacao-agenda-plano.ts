import { EventoCreate, SerieCreate, generateOccurrences, z } from '@piedade/shared'
import type { resolverRegistroAgenda2027 } from './importacao-agenda-resolver'

type Resolvido = NonNullable<ReturnType<typeof resolverRegistroAgenda2027>['registro']>
// Limite experimental conservador de operações, não uma garantia dos limites D1.
export const LIMITE_OPERACOES_PLANO = 80
const VERSAO = 'agenda-2027/plano-v1' as const
type Rascunho = { eventoChave: string; status: 'RASCUNHO'; funcaoIds: string[]; observacoes: string | null }
type Evento = ReturnType<typeof EventoCreate.parse> & { chave: string; serieChave: string | null; criadorMembroId: string; recorrenciaOrigemInicioEm: string | null }
type Serie = ReturnType<typeof SerieCreate.parse> & { chave: string }

// Apenas planejamento com dados previamente resolvidos no servidor.
// Não autoriza gravação, não cria UUIDs definitivos, não aceita contexto do cliente.
// Eventos externos e grupos alternativos ficam bloqueados até existir resolução
// persistente inequívoca da Regional responsável e da equivalência.
export function planejarPersistenciaAgenda2027(registros: readonly Resolvido[], atorId: string) {
  z.string().uuid().parse(atorId)
  if (!registros.length || registros.length > 1000) throw new Error('Quantidade de linhas inválida')
  const codigos = new Set<string>()
  const linhas = new Set<number>()
  const eventos: Evento[] = []
  const series: Serie[] = []
  const convocacoes: Rascunho[] = []
  let operacoes = 3 // recibo de lote, guarda e auditoria de lote (estimativa mínima)
  function reservar(n: number) {
    operacoes += n
    if (operacoes > LIMITE_OPERACOES_PLANO) throw new Error('Limite experimental de operações excedido')
  }
  for (const r of registros) {
    if (!Number.isInteger(r.linha) || r.linha < 5 || r.linha > 1004 || linhas.has(r.linha) ||
        !r.codigo.trim() || r.codigo !== r.codigo.trim() || r.codigo.length > 128 || codigos.has(r.codigo)) {
      throw new Error('Identidade de linha inválida ou duplicada')
    }
    linhas.add(r.linha)
    codigos.add(r.codigo)
    if (r.grupoAlternativo) throw new Error('Equivalência ainda não habilitada para persistência')
    reservar(1) // identidade da linha
    const chave = r.codigo
    const adicionar = (payload: unknown, eventoChave: string, serieChave: string | null) => {
      const p = EventoCreate.parse(payload)
      if (p.pessoal || (p.abrangencia ?? 'TERRITORIAL') !== 'TERRITORIAL' || p.grupoEquivalenciaId || p.ativo === false) throw new Error('Evento fora do contrato experimental')
      reservar(2) // evento e auditoria
      eventos.push({ ...p, ativo: true, pessoal: false, chave: eventoChave, serieChave, criadorMembroId: atorId, recorrenciaOrigemInicioEm: serieChave ? p.inicioEm : null })
      if (r.convocacao) {
        if (r.convocacao.status !== 'RASCUNHO') throw new Error('Somente convocação em rascunho')
        const ids = [...new Set(r.convocacao.funcaoIds)].sort()
        if (!ids.length || ids.length > 80) throw new Error('Quantidade de funções inválida')
        ids.forEach(id => z.string().uuid().parse(id))
        reservar(2 + ids.length) // convocação, vínculos e auditoria
        convocacoes.push({ eventoChave, status: 'RASCUNHO', funcaoIds: ids, observacoes: r.convocacao.observacoes })
      }
    }
    if (r.tipo === 'EVENTO') {
      adicionar(r.payload, JSON.stringify([chave, 0]), null)
    } else if (r.tipo === 'SERIE') {
      const p = SerieCreate.parse(r.payload)
      if (p.ativo === false) throw new Error('Série inativa fora do contrato')
      const serie = { ...p, ativo: true, organizadorMembroId: p.organizadorMembroId || atorId }
      const ocorrencias = generateOccurrences(serie)
      if (!ocorrencias.length) throw new Error('Série sem ocorrências')
      reservar(2) // série e auditoria
      series.push({ ...serie, chave })
      for (const [i, o] of ocorrencias.entries()) adicionar({ ...serie, ...o }, JSON.stringify([chave, i]), chave)
    } else throw new Error('Tipo de linha inválido')
  }
  return { versao: VERSAO, eventos, series, convocacoes, codigos: [...codigos], operacoesEstimadas: operacoes, confirmacaoDisponivel: false as const }
}
