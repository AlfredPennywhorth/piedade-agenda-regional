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
