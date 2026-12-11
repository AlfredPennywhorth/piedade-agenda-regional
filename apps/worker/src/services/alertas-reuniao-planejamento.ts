export type TipoAlertaReuniao = 'PUBLICACAO' | 'LEMBRETE_24H' | 'LEMBRETE_2H'

export interface EntradaPlanejamentoAlertas {
  inicioEm: string
  publicadaEm: string
  destinatarioDesde: string
  ativadoDesde: string
  revisaoHorario: string
  agora: string
  eventoAtivo: boolean
  convocacaoAtiva: boolean
  status: string
  elegivel: boolean
}

export interface AlertaPlanejado {
  tipo: TipoAlertaReuniao
  revisao: string
  vencimentoEm: string
}

const HORA = 60 * 60 * 1000

/** Planejamento puro; não consulta banco nem realiza envio.
 * O chamador deve revalidar elegibilidade e persistir com chave única.
 * O marco de ativação exclui destinatários anteriores para evitar backfill.
 */
export function planejarAlertasReuniao(e: EntradaPlanejamentoAlertas): AlertaPlanejado[] {
  if (!e.eventoAtivo || !e.convocacaoAtiva || e.status !== 'PUBLICADA' || !e.elegivel) return []
  const [inicio, publicacao, destinatario, ativacao, agora] = [
    e.inicioEm, e.publicadaEm, e.destinatarioDesde, e.ativadoDesde, e.agora
  ].map(v => Date.parse(v))
  if (![inicio, publicacao, destinatario, ativacao, agora].every(Number.isFinite)) return []
  if (!e.revisaoHorario || e.revisaoHorario === 'publicacao' || agora >= inicio) return []
  const ingresso = Math.max(publicacao, destinatario)
  if (ingresso > agora || ingresso < ativacao) return []
  const alertas: AlertaPlanejado[] = [{
    tipo: 'PUBLICACAO', revisao: 'publicacao', vencimentoEm: new Date(ingresso).toISOString()
  }]
  const lembretes = [
    { tipo: 'LEMBRETE_24H', horas: 24 },
    { tipo: 'LEMBRETE_2H', horas: 2 }
  ] as const
  for (const { tipo, horas } of lembretes) {
    const vencimento = inicio - horas * HORA
    if (vencimento >= ingresso) {
      alertas.push({ tipo, revisao: e.revisaoHorario, vencimentoEm: new Date(vencimento).toISOString() })
    }
  }
  return alertas
}

/** Janela de processamento: descarta lembrete de 24h quando já chegou o de 2h.
 * A publicação tem prioridade própria e não substitui os lembretes.
 */
export function alertaPodeDisparar(alerta: AlertaPlanejado, inicioEm: string, agoraEm: string): boolean {
  const inicio = Date.parse(inicioEm)
  const agora = Date.parse(agoraEm)
  const vencimento = Date.parse(alerta.vencimentoEm)
  if (![inicio, agora, vencimento].every(Number.isFinite)) return false
  if (agora < vencimento || agora >= inicio) return false
  return alerta.tipo !== 'LEMBRETE_24H' || agora < inicio - 2 * HORA
}
