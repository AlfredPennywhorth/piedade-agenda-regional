import { describe, expect, it } from 'vitest'
import { EventoCreate, SerieCreate } from '@piedade/shared'
import { planejarPersistenciaAgenda2027 } from '../services/importacao-agenda-plano'

const ator = '00000000-0000-4000-8000-000000000001'
const setor = '00000000-0000-4000-8000-000000000002'
const local = '00000000-0000-4000-8000-000000000003'
const funcao = '00000000-0000-4000-8000-000000000004'
const base = { titulo: 'Reunião teste', modalidade: 'PRESENCIAL' as const, setorId: setor, localId: local }
function evento(linha = 5, codigo = 'A') {
  return { linha, codigo, tipo: 'EVENTO', grupoAlternativo: null, convocacao: null,
    payload: EventoCreate.parse({ ...base, inicioEm: '2027-01-09T22:00:00.000Z', fimEm: '2027-01-10T00:00:00.000Z' }) }
}
function serie(dataFim = '2027-01-23') {
  return { linha: 6, codigo: 'B', tipo: 'SERIE', grupoAlternativo: null,
    convocacao: { status: 'RASCUNHO' as const, funcaoIds: [funcao, funcao], observacoes: null },
    payload: SerieCreate.parse({ ...base, frequencia: 'SEMANAL', dataInicio: '2027-01-09', dataFim, diaSemana: 6, horarioInicio: '19:00', horarioFim: '21:00' }) }
}
describe('planejamento isolado da importação', () => {
  it('planeja evento único sem mutar entrada nem habilitar confirmação', () => {
    const r = evento()
    const antes = JSON.stringify(r)
    const p = planejarPersistenciaAgenda2027([r], ator)
    expect(p.eventos).toHaveLength(1)
    expect(p.eventos[0]).toMatchObject({ criadorMembroId: ator, serieChave: null, pessoal: false, ativo: true })
    expect(p.series).toEqual([])
    expect(p.convocacoes).toEqual([])
    expect(p.operacoesEstimadas).toBe(6)
    expect(p.confirmacaoDisponivel).toBe(false)
    expect(JSON.stringify(r)).toBe(antes)
  })
  it('expande série e cria somente rascunhos por ocorrência', () => {
    const p = planejarPersistenciaAgenda2027([evento(), serie()], ator)
    expect(p.series).toHaveLength(1)
    expect(p.series[0].organizadorMembroId).toBe(ator)
    expect(p.eventos).toHaveLength(4)
    expect(p.convocacoes).toHaveLength(3)
    for (const c of p.convocacoes) {
      expect(c.status).toBe('RASCUNHO')
      expect(c.funcaoIds).toEqual([funcao])
      expect(p.eventos.find(e => e.chave === c.eventoChave)?.serieChave).toBe('B')
    }
    expect(p.eventos.filter(e => e.serieChave === 'B').map(e => e.inicioEm)).toEqual([
      '2027-01-09T22:00:00.000Z', '2027-01-16T22:00:00.000Z', '2027-01-23T22:00:00.000Z',
    ])
  })
  it('rejeita lotes vazios, repetidos e grandes', () => {
    expect(() => planejarPersistenciaAgenda2027([], ator)).toThrow()
    expect(() => planejarPersistenciaAgenda2027([evento(), evento(6)], ator)).toThrow(/duplicada/)
    expect(() => planejarPersistenciaAgenda2027([evento(), evento(5,'C')], ator)).toThrow(/duplicada/)
    expect(() => planejarPersistenciaAgenda2027([serie('2027-12-25')], ator)).toThrow(/Limite/)
  })
  it('bloqueia equivalências e eventos externos ainda não suportados', () => {
    expect(() => planejarPersistenciaAgenda2027([{ ...evento(), grupoAlternativo: 'Grupo A' }], ator)).toThrow(/Equivalência/)
    const payload = EventoCreate.parse({ titulo: 'Externo', modalidade: 'PRESENCIAL', abrangencia: 'NACIONAL', destinoUf: 'RJ', destinoCidadeLocal: 'Rio de Janeiro', inicioEm: '2027-01-09T22:00:00.000Z', fimEm: '2027-01-10T00:00:00.000Z' })
    expect(() => planejarPersistenciaAgenda2027([{ ...evento(), payload }], ator)).toThrow(/fora do contrato/)
  })
})
