export const JANELA_TRANSICAO_MINUTOS = 60
export const JANELA_TRANSICAO_MS = JANELA_TRANSICAO_MINUTOS * 60 * 1000

export type EventoTemporal = {
  inicioEm: string
  fimEm: string
  modalidade: string
  localId?: string | null
  grupoEquivalenciaId?: string | null
  pontoAtendimentoId?: string | null
  tipoReuniaoId?: string | null
  setorId?: string | null
}

export function tipoConflitoTemporal(a: EventoTemporal, b: EventoTemporal): 'SOBREPOSICAO' | 'PROXIMIDADE' | null {
  const inicioA = new Date(a.inicioEm).getTime()
  const fimA = new Date(a.fimEm).getTime()
  const inicioB = new Date(b.inicioEm).getTime()
  const fimB = new Date(b.fimEm).getTime()
  if (inicioA < fimB && inicioB < fimA) return 'SOBREPOSICAO'
  if (a.modalidade !== 'ONLINE' && b.modalidade !== 'ONLINE' &&
    a.localId && a.localId === b.localId) return null
  const distancia = inicioB >= fimA ? inicioB - fimA : inicioA >= fimB ? inicioA - fimB : 0
  return distancia <= JANELA_TRANSICAO_MS ? 'PROXIMIDADE' : null
}

export function saoReunioesAlternativas(a: EventoTemporal, b: EventoTemporal): boolean {
  return Boolean(a.grupoEquivalenciaId &&
    a.grupoEquivalenciaId === b.grupoEquivalenciaId &&
    a.pontoAtendimentoId && b.pontoAtendimentoId &&
    a.pontoAtendimentoId !== b.pontoAtendimentoId &&
    a.tipoReuniaoId && a.tipoReuniaoId === b.tipoReuniaoId &&
    a.setorId && a.setorId === b.setorId)
}
