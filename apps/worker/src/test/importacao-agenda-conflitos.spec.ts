import { describe, expect, it } from 'vitest'
import { detectarAchadosImportacao, type OcorrenciaImportacao } from '../services/importacao-agenda-conflitos'

const base: OcorrenciaImportacao = { chave: 'a', linha: 5, titulo: 'Reunião A', escopo: 'setorId:1',
  inicioEm: '2027-01-09T12:00:00Z', fimEm: '2027-01-09T14:00:00Z',
  modalidade: 'PRESENCIAL', localId: 'local1', membrosIds: ['m1'] }
const segundo = (changes: Partial<OcorrenciaImportacao> = {}): OcorrenciaImportacao => ({ ...base, chave: 'b', linha: 6, titulo: 'Reunião B', ...changes })
const tipos = (b: OcorrenciaImportacao) => detectarAchadosImportacao([base, b], []).achados.map(a => a.tipo)

describe('prévia de conflitos de importação', () => {
  it('detecta duplicidade por identidade e horário, sem depender do código da linha', () => {
    expect(tipos(segundo({ titulo: ' reunião a ' }))).toEqual(['DUPLICIDADE'])
  })
  it('detecta ocupação física e público sobreposto', () => {
    expect(tipos(segundo())).toEqual(['OCUPACAO_LOCAL', 'SOBREPOSICAO'])
  })
  it('não confunde espaços diferentes com ocupação simultânea', () => {
    expect(detectarAchadosImportacao([{ ...base, espacoId: 's1' }, segundo({ espacoId: 's2' })], []).achados.map(a => a.tipo)).toEqual(['SOBREPOSICAO'])
  })
  it('preserva reuniões consecutivas no mesmo local', () => {
    expect(tipos(segundo({ inicioEm: '2027-01-09T14:00:00Z', fimEm: '2027-01-09T15:00:00Z' }))).toEqual([])
  })
  it('inclui exatamente 60 minutos de transição', () => {
    expect(tipos(segundo({ inicioEm: '2027-01-09T15:00:00Z', fimEm: '2027-01-09T16:00:00Z', localId: 'local2' }))).toEqual(['PROXIMIDADE'])
    expect(tipos(segundo({ inicioEm: '2027-01-09T15:01:00Z', fimEm: '2027-01-09T16:00:00Z', localId: 'local2' }))).toEqual([])
  })
  it('preserva exceção PA somente com equivalência, setor, tipo e pontos distintos', () => {
    const a = { ...base, setorId: '1', grupoEquivalenciaId: 'g', tipoReuniaoId: 't', pontoAtendimentoId: 'pa1' }
    const b = segundo({ ...a, chave: 'b', linha: 6, titulo: 'Reunião B', localId: 'local2', pontoAtendimentoId: 'pa2' })
    expect(detectarAchadosImportacao([a, b], []).achados).toEqual([])
    expect(detectarAchadosImportacao([a, { ...b, grupoEquivalenciaId: 'outro' }], []).achados[0].tipo).toBe('SOBREPOSICAO')
  })
  it('não expõe dados do compromisso existente e marca público não projetado', () => {
    const r = detectarAchadosImportacao([base], [segundo({ linha: null, titulo: 'RESERVADO', membrosIds: undefined })])
    expect(r.publicoIncompleto).toBe(true)
    expect(r.achados).toEqual([{ linha: 5, outraLinha: null, tipo: 'OCUPACAO_LOCAL', inicioEm: base.inicioEm }])
    expect(JSON.stringify(r)).not.toContain('RESERVADO')
  })
  it('rejeita intervalo inválido', () => {
    expect(() => tipos(segundo({ fimEm: 'inválido' }))).toThrow(/Intervalo/)
  })
})
