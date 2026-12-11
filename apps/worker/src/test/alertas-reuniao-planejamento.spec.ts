import { describe, expect, it } from 'vitest'
import { alertaPodeDisparar, planejarAlertasReuniao, type EntradaPlanejamentoAlertas } from '../services/alertas-reuniao-planejamento'

const base: EntradaPlanejamentoAlertas = {
  inicioEm: '2027-01-10T12:00:00.000Z',
  publicadaEm: '2027-01-07T12:00:00.000Z',
  destinatarioDesde: '2027-01-07T12:00:00.000Z',
  ativadoDesde: '2027-01-01T00:00:00.000Z',
  revisaoHorario: 'rev-1',
  agora: '2027-01-07T12:00:00.000Z',
  eventoAtivo: true, convocacaoAtiva: true, status: 'PUBLICADA', elegivel: true
}

describe('Planejamento de alertas de reunião', () => {
  it('calcula os três alertas em UTC e mantém a chave estável de publicação', () => {
    expect(planejarAlertasReuniao(base)).toEqual([
      { tipo: 'PUBLICACAO', revisao: 'publicacao', vencimentoEm: base.publicadaEm },
      { tipo: 'LEMBRETE_24H', revisao: 'rev-1', vencimentoEm: '2027-01-09T12:00:00.000Z' },
      { tipo: 'LEMBRETE_2H', revisao: 'rev-1', vencimentoEm: '2027-01-10T10:00:00.000Z' }
    ])
  })
  it('não cria alertas de rascunho, cancelamento, inativos ou inelegíveis', () => {
    for (const patch of [
      { status: 'RASCUNHO' }, { status: 'CANCELADA' }, { eventoAtivo: false },
      { convocacaoAtiva: false }, { elegivel: false }
    ]) expect(planejarAlertasReuniao({ ...base, ...patch })).toEqual([])
  })
  it('exclui destinatários anteriores ao marco inicial e datas inválidas', () => {
    expect(planejarAlertasReuniao({ ...base, ativadoDesde: '2027-01-08T00:00:00Z' })).toEqual([])
    expect(planejarAlertasReuniao({ ...base, inicioEm: 'invalido' })).toEqual([])
  })
  it('novo convocado não recebe lembrete cujo horário já passou antes do ingresso', () => {
    const ingresso = '2027-01-10T09:00:00.000Z'
    expect(planejarAlertasReuniao({ ...base, destinatarioDesde: ingresso, agora: ingresso }).map(a => a.tipo))
      .toEqual(['PUBLICACAO', 'LEMBRETE_2H'])
  })
  it('recalcula horários e revisões sem alterar chave da publicação', () => {
    const alertas = planejarAlertasReuniao({ ...base, inicioEm: '2027-01-11T12:00:00Z', revisaoHorario: 'rev-2' })
    expect(alertas[0].revisao).toBe('publicacao')
    expect(alertas[1]).toEqual({ tipo: 'LEMBRETE_24H', revisao: 'rev-2', vencimentoEm: '2027-01-10T12:00:00.000Z' })
  })
  it('não envia cedo, descarta lembrete antigo na janela de 2h e nunca envia após início', () => {
    const [, a24, a2] = planejarAlertasReuniao(base)
    expect(alertaPodeDisparar(a24, base.inicioEm, '2027-01-09T11:59:59Z')).toBe(false)
    expect(alertaPodeDisparar(a24, base.inicioEm, a24.vencimentoEm)).toBe(true)
    expect(alertaPodeDisparar(a24, base.inicioEm, a2.vencimentoEm)).toBe(false)
    expect(alertaPodeDisparar(a2, base.inicioEm, a2.vencimentoEm)).toBe(true)
    expect(alertaPodeDisparar(a2, base.inicioEm, base.inicioEm)).toBe(false)
    expect(planejarAlertasReuniao({ ...base, agora: base.inicioEm })).toEqual([])
  })
})
