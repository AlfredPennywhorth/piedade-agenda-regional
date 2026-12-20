import { describe, expect, it } from 'vitest'
import { causaErro, erroContem, erroPublico } from '../security/database-errors'

describe('Tratamento seguro de erros de banco', () => {
  it('classifica a causa SQLite dentro do erro Drizzle e não publica SQL ou parâmetros', () => {
    const cause = new Error('UNIQUE constraint failed: funcoes.codigo')
    const wrapped = new Error('Failed query: insert into funcoes values (?)\nparams: dado-ficticio', { cause })
    expect(erroContem(wrapped, 'UNIQUE constraint failed: funcoes.codigo')).toBe(true)
    expect(erroContem(wrapped, 'dado-ficticio')).toBe(false)
    expect(erroPublico(wrapped)).toBe('Não foi possível concluir a operação')
  })

  it('reconhece restrições em causas D1 aninhadas', () => {
    const sqlite = new Error('PORTARIA_EVENTO_INCOMPATIVEL: SQLITE_CONSTRAINT')
    const d1 = new Error('D1_ERROR', { cause: sqlite })
    const drizzle = new Error('Failed query: update eventos\nparams: segredo-ficticio', { cause: d1 })
    expect(erroContem(drizzle, 'PORTARIA_EVENTO_INCOMPATIVEL')).toBe(true)
    expect(erroPublico(drizzle, 'Operação indisponível')).toBe('Operação indisponível')
  })

  it('reconhece erros diretos e ignora mensagens SQL sem causa', () => {
    expect(erroContem(new Error('FOREIGN KEY constraint failed'), 'FOREIGN KEY constraint failed')).toBe(true)
    expect(causaErro(new Error('Failed query: SELECT ?\nparams: CHECK constraint failed'))).toBe('')
  })

  it('não interpreta parâmetros SQL como marcadores de negócio', () => {
    const wrapped = new Error('Failed query: SELECT ?\nparams: PORTARIA_EVENTO_INCOMPATIVEL', { cause: new Error('Falha desconhecida') })
    expect(erroContem(wrapped, 'PORTARIA_EVENTO_INCOMPATIVEL')).toBe(false)
  })

  it('trata ciclos, valores desconhecidos e JSON inválido', () => {
    const cyclic: { message: string; cause?: unknown } = { message: 'erro' }
    cyclic.cause = cyclic
    expect(causaErro(cyclic)).toBe('')
    expect(causaErro(null)).toBe('')
    expect(erroPublico(new SyntaxError('dado-ficticio'))).toBe('JSON inválido')
  })
})
