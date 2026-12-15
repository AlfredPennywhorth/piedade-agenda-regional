import { describe, expect, it } from 'vitest'
import { EventoUpdate } from '../schemas/eventos'
import { SerieUpdatePayload } from '../schemas/series'

const id = '12345678-1234-4234-8234-123456789abc'

describe('PATCH sem valores padrão implícitos', () => {
  it('preserva campos omitidos no evento e mantém valores explícitos', () => {
    expect(EventoUpdate.parse({ titulo: 'Teste' })).toEqual({ titulo: 'Teste' })
    expect(EventoUpdate.parse({ ativo: false, possuiManha: false, abrangencia: 'NACIONAL' })).toEqual({ ativo: false, possuiManha: false, abrangencia: 'NACIONAL' })
  })
  it.each(['THIS', 'THIS_AND_FUTURE', 'ALL'] as const)('preserva mudanças parciais em %s', updateMode => {
    expect(SerieUpdatePayload.parse({ updateMode, fromEventId: id, changes: { titulo: 'Teste' } }).changes).toEqual({ titulo: 'Teste' })
    expect(SerieUpdatePayload.parse({ updateMode, fromEventId: id, changes: {} }).changes).toEqual({})
  })
  it('valida intervalo explícito sem gerar intervalo omitido', () => {
    expect(SerieUpdatePayload.parse({ updateMode: 'ALL', changes: { intervalo: 1, ativo: false } }).changes).toEqual({ intervalo: 1, ativo: false })
    expect(SerieUpdatePayload.safeParse({ updateMode: 'ALL', changes: { intervalo: 2 } }).success).toBe(false)
  })
})

import { CreateRegionalSchema, CreateAdministracaoSchema, CreateSetorSchema, CreateCasaSchema, UpdateRegionalSchema, UpdateAdministracaoSchema, UpdateSetorSchema, UpdateCasaSchema, UpdateGrupoTrabalhoSchema } from '../schemas/institucional'
import { CreateFuncaoSchema, UpdateFuncaoSchema } from '../schemas/funcoes'
import { EspacoLocalCreate, EspacoLocalUpdate } from '../schemas/espacos-locais'
import { LocalUpdate } from '../schemas/locais'
import { UpdateMembroSchema } from '../schemas/membros'
import { UpdateVinculoFuncionalSchema } from '../schemas/vinculos'

describe('PATCH institucional sem reativação implícita', () => {
  it.each([
    ['Regional', UpdateRegionalSchema], ['Administração', UpdateAdministracaoSchema],
    ['Setor', UpdateSetorSchema], ['Casa', UpdateCasaSchema],
    ['Função', UpdateFuncaoSchema], ['Espaço', EspacoLocalUpdate],
    ['Local', LocalUpdate], ['GT', UpdateGrupoTrabalhoSchema], ['Membro', UpdateMembroSchema],
  ] as const)('%s preserva campos omitidos e aceita booleanos explícitos', (_, schema) => {
    expect(schema.parse({ nome: 'Novo nome' })).toEqual({ nome: 'Novo nome' })
    expect(schema.parse({})).toEqual({})
    expect(schema.parse({ ativo: false })).toEqual({ ativo: false })
    expect(schema.parse({ ativo: true })).toEqual({ ativo: true })
  })
  it('vínculo preserva ativo omitido', () => {
    expect(UpdateVinculoFuncionalSchema.parse({ funcaoId: id })).toEqual({ funcaoId: id })
  })
  it('criação mantém ativo padrão', () => {
    expect(CreateRegionalSchema.parse({ nome: 'Teste' }).ativo).toBe(true)
    expect(CreateAdministracaoSchema.parse({ nome: 'Teste', regionalId: id }).ativo).toBe(true)
    expect(CreateSetorSchema.parse({ nome: 'Teste', administracaoId: id }).ativo).toBe(true)
    expect(CreateCasaSchema.parse({ nome: 'Teste', setorId: id }).ativo).toBe(true)
    expect(CreateFuncaoSchema.parse({ nome: 'Teste' }).ativo).toBe(true)
    expect(EspacoLocalCreate.parse({ nome: 'Teste', localId: id }).ativo).toBe(true)
  })
  it('distingue omissão de limpeza explícita do CNPJ e celular', () => {
    expect(UpdateSetorSchema.parse({ nome: 'Teste' })).not.toHaveProperty('cnpj')
    expect(UpdateSetorSchema.parse({ cnpj: null })).toEqual({ cnpj: null })
    expect(UpdateMembroSchema.parse({ nome: 'Teste' })).not.toHaveProperty('celular')
    expect(UpdateMembroSchema.parse({ celular: null })).toEqual({ celular: null })
  })
})
