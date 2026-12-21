import { describe, expect, it } from 'vitest'
import { CABECALHO_AGENDA_2027, validarLinhasAgenda2027 } from '../schemas/importacao-agenda-2027'

function linha(alteracoes: Record<number, string | number | null> = {}) {
  const valores: (string | number | null)[] = Array(29).fill(null)
  Object.entries({ 0: 'Reunião teste', 1: 46396, 2: 19/24, 3: 21/24, 4: 'Local teste', 6: 'PRESENCIAL', 7: 'TERRITORIAL', 8: 'SETOR', 9: 'Setor teste', 14: 'UNICA', 28: 'TESTE-01', ...alteracoes }).forEach(([i,v]) => { valores[Number(i)] = v })
  return valores
}
const validar = (...linhas: ReturnType<typeof linha>[]) => validarLinhasAgenda2027(CABECALHO_AGENDA_2027, linhas)

describe('Importação Agenda 2027 — estrutura v0.1', () => {
  it('normaliza datas e horas nativas e ignora linhas vazias', () => {
    const r = validar(Array(29).fill(null), linha({ 13: 'A; B; A' }))
    expect(r.erros).toEqual([])
    expect(r.registros[0]).toMatchObject({ linha: 6, dataInicio: '2027-01-09', horarioInicio: '19:00', horarioFim: '21:00', funcoes: ['A', 'B'] })
  })
  it('aceita datas limite e textos inequívocos', () => {
    for (const data of [46388, 46752, '01/01/2027', '2027-12-31']) {
      expect(validar(linha({ 1: data })).erros).toEqual([])
    }
  })
  it('rejeita datas inexistentes e horários invertidos', () => {
    expect(validar(linha({ 1: '31/02/2027', 3: '18:00' })).erros.map(e => e.campo)).toEqual(expect.arrayContaining(['Data início', 'Hora fim']))
  })
  it('rejeita ambos os registros com código duplicado', () => {
    const r = validar(linha(), linha())
    expect(r.registros).toHaveLength(0)
    expect(r.erros.map(e => e.linha)).toEqual(expect.arrayContaining([5, 6]))
  })
  it('aceita o segundo sábado de cada mês', () => {
    const r = validar(linha({ 14: 'MENSAL_POSICAO_SEMANA', 15: 46752, 16: 'SABADO', 18: 2 }))
    expect(r.erros).toEqual([])
    expect(r.registros[0]).toMatchObject({ diaSemana: 6, posicaoSemanaMes: 2, dataFimSerie: '2027-12-31' })
  })
  it('bloqueia série com PA/tipo sem descartar a informação', () => {
    const r = validar(linha({ 14: 'DIARIA', 15: 46752, 10: 'PA teste', 5: 'Tipo teste' }))
    expect(r.registros).toHaveLength(0)
    expect(r.erros.some(e => e.campo === 'Recorrência')).toBe(true)
  })
  it('rejeita PA fora de setor, online sem link, externo com funções', () => {
    expect(validar(linha({ 8: 'REGIONAL', 10: 'PA' })).erros.some(e => e.campo === 'Ponto de atendimento')).toBe(true)
    expect(validar(linha({ 6: 'ONLINE', 4: null })).erros.some(e => e.campo === 'URL online')).toBe(true)
    expect(validar(linha({ 7: 'NACIONAL', 13: 'A', 4: null, 8: null, 9: null, 21: 'MG', 23: 'Cidade teste' })).erros.some(e => e.campo === 'Funções convocadas')).toBe(true)
  })
  it('aceita evento nacional sem cadastro territorial', () => {
    expect(validar(linha({ 7: 'NACIONAL', 4: null, 8: null, 9: null, 21: 'MG', 23: 'Cidade teste' })).erros).toEqual([])
  })
  it('rejeita fórmulas textuais, cabeçalho divergente e excesso de linhas', () => {
    expect(validar(linha({ 0: '=1+1' })).erros.some(e => e.campo === 'Título')).toBe(true)
    expect(validarLinhasAgenda2027(['Título'], [linha()]).erros[0].campo).toBe('Cabeçalho')
    expect(validarLinhasAgenda2027(CABECALHO_AGENDA_2027, Array(1001).fill([])).erros[0].campo).toBe('Arquivo')
  })
})
