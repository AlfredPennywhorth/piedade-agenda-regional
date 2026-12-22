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
  it('relata série sem ocorrências por linha e preserva evento único válido', () => {
    const payload = entrada()
    const serie = [...payload.linhas[0]]
    serie[1] = '01/02/2027'
    serie[14] = 'MENSAL_DIA_FIXO'
    serie[15] = '28/02/2027'
    serie[17] = '31'
    serie[28] = 'SERIE-VAZIA'
    payload.linhas.unshift(serie)
    expect(prepararPreviaAgenda2027(payload, ctx, [])).toMatchObject({
      erros: [{linha:5,campo:'Recorrência',mensagem:expect.stringContaining('sem ocorrências')}],
      linhasValidas: [{linha:6,tipo:'EVENTO'}], totalOcorrencias:1, confirmacaoDisponivel:false,
    })
  })
  it('preserva limite agregado de expansão de séries', () => {
    const payload = entrada()
    const serie = [...payload.linhas[0]]
    serie[1] = '01/01/2027'
    serie[14] = 'DIARIA'
    serie[15] = '31/12/2027'
    payload.linhas = Array.from({length:28},(_,i)=>{const linha=[...serie];linha[28]='SERIE-'+i;return linha})
    expect(()=>prepararPreviaAgenda2027(payload,ctx,[])).toThrow(/Limite de ocorrências/)
  }, 30000)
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
  it('aceita exatamente 2 MiB contando cabeçalho e rejeita a primeira unidade excedente', () => {
    const payload = entrada()
    const restante = 2*1024*1024 - payload.cabecalho.reduce((n,c)=>n+c.length,0)
    const linhas = Array.from({length:Math.ceil(restante/10000)}, (_,i)=>['a'.repeat(Math.min(10000,restante-i*10000))])
    expect(validarEntradaPrevia({...payload, linhas}).linhas).toEqual(linhas)
    linhas.push(['a'])
    expect(()=>validarEntradaPrevia({...payload,linhas})).toThrow(/Limite de texto/)
  })
  it('rejeita linhas com milhares de referências dentro do orçamento de texto e preserva outra linha', () => {
    const payload=entrada()
    const excesso=Array.from({length:1000},(_,i)=>'F'+String(i).padStart(4,'0')).join(';')
    const invalidas=Array.from({length:200},(_,i)=>{
      const linha=[...payload.linhas[0]]
      linha[13]=excesso; linha[28]='EXCESSO-'+i
      return linha
    })
    payload.linhas.unshift(...invalidas)
    expect(new TextEncoder().encode(JSON.stringify(payload)).length).toBeLessThan(2*1024*1024)
    const r=prepararPreviaAgenda2027(payload,ctx,[])
    expect(r.erros).toHaveLength(200)
    expect(r.erros.every(e=>e.campo==='Funções convocadas' && e.mensagem.includes('80 funções'))).toBe(true)
    expect(r.linhasValidas).toHaveLength(1)
    expect(r.totalOcorrencias).toBe(1)
    expect(r.confirmacaoDisponivel).toBe(false)
  })
  it('limita texto agregado mesmo quando cada célula é válida', () => {
    expect(() => validarEntradaPrevia({ ...entrada(), linhas: Array.from({ length: 8 }, () => Array(29).fill('a'.repeat(10000))) })).toThrow(/Limite de texto/)
  })
})
