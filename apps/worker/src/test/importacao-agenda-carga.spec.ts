import { describe, expect, it } from 'vitest'
import { ensaiarCargaPublicoImportacao } from './importacao-agenda-carga-lab'

describe('carga sintética da prévia',()=>{
  it('reaproveita públicos de séries anuais e limita interseções densas',()=>{
    expect(ensaiarCargaPublicoImportacao()).toEqual({
      ocorrencias:3650,indexacoes:10,membrosIndexados:100000,limitePublico:true,
    })
  })
})
