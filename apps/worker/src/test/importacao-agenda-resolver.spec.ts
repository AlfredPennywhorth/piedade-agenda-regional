import { describe, expect, it, vi } from 'vitest'
import { CABECALHO_AGENDA_2027, validarLinhasAgenda2027 } from '@piedade/shared'
import { indexarCatalogoImportacao, resolverRegistroAgenda2027, type ContextoResolucao, type ReferenciaImportacao } from '../services/importacao-agenda-resolver'

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const catalogo: ReferenciaImportacao[] = [
  { id: id(1), tipo: 'SETOR', nome: 'Setor A', caminho: 'Regional A / Setor A', ativo: true },
  { id: id(2), tipo: 'SETOR', nome: 'Setor A', caminho: 'Regional B / Setor A', ativo: true },
  { id: id(3), tipo: 'LOCAL', nome: 'Local A', ativo: true },
  { id: id(4), tipo: 'ESPACO', nome: 'Sala A', paiId: id(3), ativo: true },
  { id: id(5), tipo: 'PA', nome: 'PA A', paiId: id(1), ativo: true },
  { id: id(6), tipo: 'PA', nome: 'PA B', paiId: id(2), ativo: true },
  { id: id(7), tipo: 'FUNCAO', nome: 'Músico', codigo: 'MUS', ativo: true },
  { id: id(8), tipo: 'MEMBRO', nome: 'Organizador A', ativo: false },
  { id: id(9), tipo: 'ESPACO', nome: 'Sala B', paiId: id(10), ativo: true },
  { id: id(11), tipo: 'TIPO_REUNIAO', nome: 'Atendimento', ativo: true },
]
const ctx: ContextoResolucao = {
  catalogo, podeUsarReferencia: ref => ref.id !== id(2),
  podeCriar: (tipo, identificador) => tipo === 'SETOR' && identificador === id(1),
}
function registro(alteracoes: Record<number, string | null> = {}) {
  const celulas: (string | null)[] = Array(29).fill(null)
  Object.entries({ 0: 'Reunião teste', 1: '09/01/2027', 2: '19:00', 3: '21:00',
    4: 'Local A', 6: 'PRESENCIAL', 7: 'TERRITORIAL', 8: 'SETOR', 9: 'Regional A / Setor A',
    14: 'UNICA', 28: 'TESTE-01', ...alteracoes }).forEach(([i,v]) => { celulas[Number(i)] = v })
  const r = validarLinhasAgenda2027(CABECALHO_AGENDA_2027, [celulas])
  expect(r.erros).toEqual([])
  return r.registros[0]
}
describe('resolução institucional de importação', () => {
  it('resolve caminho, código, PA, tipo, espaço e deduplica funções por ID', () => {
    const r = resolverRegistroAgenda2027(registro({ 5: 'Atendimento', 10: 'PA A', 11: 'Sala A', 13: 'Músico; MUS', 19: 'ALT-1' }), ctx)
    expect(r.erros).toEqual([])
    expect(r.registro).toMatchObject({ tipo: 'EVENTO', grupoAlternativo: 'ALT-1',
      payload: { setorId: id(1), localId: id(3), espacoId: id(4), pontoAtendimentoId: id(5), tipoReuniaoId: id(11),
        inicioEm: '2027-01-09T22:00:00.000Z', fimEm: '2027-01-10T00:00:00.000Z' },
      convocacao: { status: 'RASCUNHO', funcaoIds: [id(7)] } })
  })
  it.each(['Setor A', 'Regional B / Setor A', 'Inexistente'])('bloqueia escopo %s sem retornar IDs', escopo => {
    const r = resolverRegistroAgenda2027(registro({ 9: escopo }), ctx)
    expect(r.registro).toBeNull()
    expect(r.erros.length).toBeGreaterThan(0)
    expect(JSON.stringify(r.erros)).not.toContain(id(2))
  })
  it('exige autorização de criação mesmo quando a referência é visível', () => {
    expect(resolverRegistroAgenda2027(registro(), { ...ctx, podeCriar: () => false }).registro).toBeNull()
  })
  it.each<Record<number, string | null>>([{ 10: 'PA B' }, { 11: 'Sala B' }, { 12: 'Organizador A' }, { 13: 'Inexistente' }])('rejeita referência inválida ou inativa %o', campos => {
    expect(resolverRegistroAgenda2027(registro(campos), ctx).registro).toBeNull()
  })
  it('bloqueia referência não autorizada em campo opcional', () => {
    const r = resolverRegistroAgenda2027(registro({ 13: 'MUS' }), { ...ctx, podeUsarReferencia: ref => ref.tipo !== 'FUNCAO' })
    expect(r.registro).toBeNull()
    expect(r.erros[0].campo).toBe('Funções convocadas')
  })
  it('rejeita 81 funções antes de consultar o catálogo e aceita 80 válidas', () => {
    const refs: ReferenciaImportacao[] = [...catalogo,...Array.from({length:80},(_,i)=>({id:id(100+i),tipo:'FUNCAO' as const,nome:'F'+i,ativo:true}))]
    const iteracoes=vi.spyOn(refs,Symbol.iterator)
    const muitos=Array.from({length:81},(_,i)=>'F'+i).join(';')
    const rejeitado=resolverRegistroAgenda2027(registro({13:muitos}),{...ctx,catalogo:refs})
    expect(rejeitado).toMatchObject({registro:null,erros:[{campo:'Funções convocadas',mensagem:expect.stringContaining('80 funções')}]})
    expect(iteracoes).not.toHaveBeenCalled()
    const valido=resolverRegistroAgenda2027(registro({13:muitos.split(';').slice(0,80).join(';')}),{...ctx,catalogo:refs})
    expect(valido.erros).toEqual([])
    expect(valido.registro?.convocacao?.funcaoIds).toHaveLength(80)
  })
  it('interrompe buscas de funções inválidas ao atingir limite de diagnósticos', () => {
    const refs=[...catalogo]
    const indice=indexarCatalogoImportacao(refs)
    const buscas=vi.spyOn(indice,'get')
    const r=resolverRegistroAgenda2027(registro({13:Array.from({length:80},(_,i)=>'Inexistente'+i).join(';')}),{...ctx,catalogo:refs},indice)
    expect(r.registro).toBeNull()
    expect(r.erros).toHaveLength(10)
    expect(r.erros[r.erros.length-1]?.mensagem).toMatch(/Limite de diagnósticos/)
    expect(buscas).toHaveBeenCalledTimes(11) // escopo, local e nove funções
  })
  it('reutiliza catálogo indexado, preservando aliases, pai, ativo e ambiguidades', () => {
    const refs: ReferenciaImportacao[] = [...catalogo,
      { ...catalogo[6], nome: 'MÚSICO' },
      { ...catalogo[3], id: id(20), paiId: id(10) },
      { ...catalogo[3], id: id(21), ativo: false },
    ]
    const iteracoes=vi.spyOn(refs,Symbol.iterator)
    const contexto={...ctx,catalogo:refs}
    const indice=indexarCatalogoImportacao(refs)
    const r=registro({11:'Sala A',13:'Músico; MÚSICO; mus'})
    for (let i=0;i<50;i++) {
      expect(resolverRegistroAgenda2027(r,contexto,indice).registro?.convocacao?.funcaoIds).toEqual([id(7)])
    }
    expect(iteracoes).toHaveBeenCalledTimes(1)
    const ambiguo=[...refs,{...catalogo[6],id:id(22)}]
    expect(resolverRegistroAgenda2027(r,{...ctx,catalogo:ambiguo,podeUsarReferencia:ref=>ref.id!==id(22)}).registro).toBeNull()
  })
  it('usa schema de séries e não cria convocação sem funções', () => {
    const r = resolverRegistroAgenda2027(registro({ 14: 'MENSAL_POSICAO_SEMANA', 15: '31/12/2027', 16: 'SABADO', 18: '2' }), ctx)
    expect(r.erros).toEqual([])
    expect(r.registro).toMatchObject({ tipo: 'SERIE', convocacao: null, payload: { setorId: id(1), diaSemana: 6, posicaoSemanaMes: 2 } })
  })
})
