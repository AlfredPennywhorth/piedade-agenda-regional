import { describe, expect, it } from 'vitest'
import { CABECALHO_AGENDA_2027 } from '@piedade/shared'
import { prepararPreviaAgenda2027, validarEntradaPrevia } from '../services/importacao-agenda-previa'
import type { ContextoResolucao } from '../services/importacao-agenda-resolver'

const setor = '00000000-0000-4000-8000-000000000001'
const local = '00000000-0000-4000-8000-000000000002'
const ctx: ContextoResolucao = {
  catalogo: [
    { id: setor, tipo: 'SETOR', nome: 'Setor A', ativo: true },
    { id: local, tipo: 'LOCAL', nome: 'Local A', ativo: true },
  ],
  podeCriar: (tipo, id) => tipo === 'SETOR' && id === setor,
  podeUsarReferencia: () => true,
}
function entrada() {
  const row: (string | null)[] = Array(29).fill(null)
  Object.entries({ 0: 'Reunião teste', 1: '09/01/2027', 2: '19:00', 3: '21:00', 4: 'Local A',
    6: 'PRESENCIAL', 7: 'TERRITORIAL', 8: 'SETOR', 9: 'Setor A', 14: 'UNICA', 28: 'TESTE-01' })
    .forEach(([i, v]) => { row[Number(i)] = v })
  return { cabecalho: [...CABECALHO_AGENDA_2027], linhas: [row] }
}
describe('pré-validação da importação Agenda 2027', () => {
  it('retorna prévia sem IDs privados nem autorização de confirmação', () => {
    const r = prepararPreviaAgenda2027(entrada(), ctx, [])
    expect(r).toMatchObject({ erros: [], linhasValidas: [{ linha: 5, tipo: 'EVENTO', possuiConvocacao: false }],
      totalOcorrencias: 1, publicoIncompleto: true, confirmacaoDisponivel: false })
    expect(JSON.stringify(r)).not.toContain(setor)
    expect(JSON.stringify(r)).not.toContain(local)
  })
  it('não aceita contexto ou permissões fornecidos pelo cliente', () => {
    expect(() => validarEntradaPrevia({ ...entrada(), podeCriar: true })).toThrow(/Campos/)
  })
  it('bloqueia criação não autorizada sem retornar identificadores', () => {
    const r = prepararPreviaAgenda2027(entrada(), { ...ctx, podeCriar: () => false }, [])
    expect(r.erros.length).toBeGreaterThan(0)
    expect(r.linhasValidas).toEqual([])
    expect(r.confirmacaoDisponivel).toBe(false)
    expect(JSON.stringify(r)).not.toContain(setor)
  })
  it.each([{}, true, Infinity, ['texto']])('rejeita célula inválida %o', celula => {
    expect(() => validarEntradaPrevia({ ...entrada(), linhas: [[celula]] })).toThrow(/Célula/)
  })
  it('limita linhas e colunas', () => {
    expect(() => validarEntradaPrevia({ ...entrada(), linhas: Array.from({ length: 1001 }, () => []) })).toThrow(/Dimensões/)
    expect(() => validarEntradaPrevia({ ...entrada(), linhas: [Array(30).fill(null)] })).toThrow(/Linha/)
  })
  it('limita texto agregado mesmo quando cada célula é válida', () => {
    expect(() => validarEntradaPrevia({ ...entrada(), linhas: Array.from({ length: 8 }, () => Array(29).fill('a'.repeat(10000))) })).toThrow(/Limite de texto/)
  })
})
