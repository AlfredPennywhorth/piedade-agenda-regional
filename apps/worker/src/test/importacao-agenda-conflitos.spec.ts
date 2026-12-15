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
  it('não consome limite com pares de compromissos existentes recorrentes', () => {
    const existentes = Array.from({length: 52}, (_, semana) => Array.from({length: 150}, (_, i) => ({
      ...base, linha: null, chave: semana + ':' + i, titulo: 'Existente ' + i,
      inicioEm: new Date(Date.UTC(2027,0,3+semana*7,12)).toISOString(),
      fimEm: new Date(Date.UTC(2027,0,3+semana*7,14)).toISOString(),
    }))).flat()
    const importada = { ...base, inicioEm: '2027-01-05T12:00:00Z', fimEm: '2027-01-05T14:00:00Z' }
    expect(detectarAchadosImportacao([importada], existentes).achados).toEqual([])
  })
  it('ignora 10 mil existentes densos e preserva pares relevantes anteriores, posteriores e empatados', () => {
    let leiturasLinha = 0
    const existentes = Array.from({length: 10000}, (_, i) => Object.defineProperty(segundo({
      linha:null, chave:'existente:'+i, titulo:'Existente '+i,
      inicioEm:'2027-01-01T12:00:00Z', fimEm:'2027-01-01T14:00:00Z',
    }), 'linha', {get:()=>{leiturasLinha++;return null}}))
    expect(detectarAchadosImportacao([base], existentes).achados).toEqual([])
    // Mede trabalho, não tempo de parede: o laço quadrático anterior
    // fazia quase 100 milhões de leituras de linha neste cenário.
    expect(leiturasLinha).toBeLessThan(50000)
    const anterior = segundo({linha:null, chave:'anterior', inicioEm:'2027-01-09T10:00:00Z'})
    const empate = segundo({linha:null, chave:'empate'})
    const posterior = segundo({linha:null, chave:'posterior', inicioEm:'2027-01-09T15:00:00Z', fimEm:'2027-01-09T16:00:00Z', localId:'outro'})
    const misto = [anterior, empate, posterior]
    expect(detectarAchadosImportacao([base], [...existentes, ...misto]).achados.map(a=>a.tipo))
      .toEqual(['OCUPACAO_LOCAL','SOBREPOSICAO','OCUPACAO_LOCAL','SOBREPOSICAO','PROXIMIDADE'])
    expect(detectarAchadosImportacao([base], [...existentes, ...misto])).toEqual(detectarAchadosImportacao([base], misto))
  })
  it('mantém limite para pares que incluem importações', () => {
    const importadas = Array.from({length: 1001}, (_, i) => segundo({linha:i+5,chave:String(i),titulo:'Importada '+i,localId:null,membrosIds:[]}))
    expect(()=>detectarAchadosImportacao(importadas,[])).toThrow(/Limite de comparações/)
  })
  it('rejeita intervalo inválido', () => {
    expect(() => tipos(segundo({ fimEm: 'inválido' }))).toThrow(/Intervalo/)
  })
})
