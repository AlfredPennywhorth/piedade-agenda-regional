import { describe, it, expect, beforeAll } from 'vitest'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import Database from 'better-sqlite3'
import { createApp } from '../index'
import * as schema from '../db/schema'
import { setupDb } from './setup'
import { criarSessaoAutenticadaTeste, mesclarAutorizacao } from './auth-test-helper'

type FuncaoResponse = {
  id: string
  nome?: string
  ativo?: boolean
}

const sqlite = new Database(':memory:')
sqlite.pragma('foreign_keys = ON')
const db = drizzle(sqlite, { schema })
const app = createApp(db)
let authToken = ''

beforeAll(async () => {
  setupDb(sqlite)
  authToken = (await criarSessaoAutenticadaTeste(sqlite, 'funcoes-auth')).token
})

const req = async (path: string, options?: RequestInit) => {
  const request = new Request(`http://localhost${path}`, mesclarAutorizacao(authToken, options))
  return app.request(request)
}

describe('Testes de Funções', () => {
  let funcaoId = ''

  it('5. Deve criar função', async () => {
    const res = await req('/api/v1/funcoes', {
      method: 'POST',
      body: JSON.stringify({ nome: 'Função Teste' })
    })
    const json = (await res.json()) as FuncaoResponse
    expect(res.status).toBe(201)
    expect(json.nome).toBe('Função Teste')
    funcaoId = json.id
  })

  it('6. Deve inativar função', async () => {
    const resPatch = await req(`/api/v1/funcoes/${funcaoId}`, {
      method: 'PATCH',
      body: JSON.stringify({ ativo: false })
    })
    const json = (await resPatch.json()) as FuncaoResponse
    expect(resPatch.status).toBe(200)
    expect(json.ativo).toBe(false)
  })

  it('19. Rejeitar função inexistente', async () => {
    const resGet = await req('/api/v1/funcoes/inexistente')
    expect(resGet.status).toBe(404)
  })

  it('rejeita DCO duplicado sem expor SQL e permite repetir outros códigos', async () => {
    const criar = (nome: string, codigo: string) => req('/api/v1/funcoes', {
      method: 'POST',
      body: JSON.stringify({ nome, codigo })
    })
    const primeira = await criar('Função regressão A', 'REG_DRIZZLE_B')
    expect(primeira.status).toBe(201)
    const segunda = await criar('Função regressão B', 'REG_DRIZZLE_B')
    expect(segunda.status).toBe(201)
    const { id } = (await segunda.json()) as FuncaoResponse
    const duplicada = await criar('Função regressão C', 'DCO')
    expect(duplicada.status).toBe(400)
    expect(await duplicada.json()).toEqual({ error: 'Já existe uma função com este código' })
    const edicao = await req(`/api/v1/funcoes/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ codigo: 'DCO' })
    })
    expect(edicao.status).toBe(400)
    expect(await edicao.json()).toEqual({ error: 'Já existe uma função com este código' })
    const preservada = await req(`/api/v1/funcoes/${id}`)
    expect(preservada.status).toBe(200)
    expect(await preservada.json()).toMatchObject({ codigo: 'REG_DRIZZLE_B' })
  })

  it('POST sanitiza falha de banco não relacionada à unicidade', async () => {
    sqlite.exec("CREATE TRIGGER teste_funcao_insert BEFORE INSERT ON funcoes BEGIN SELECT RAISE(ABORT, 'falha-interna-ficticia'); END")
    try {
      const res = await req('/api/v1/funcoes', {
        method: 'POST',
        body: JSON.stringify({ nome: 'ParametroFicticioPOST' })
      })
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: 'Não foi possível salvar a função' })
    } finally {
      sqlite.exec('DROP TRIGGER teste_funcao_insert')
    }
  })

  it('PATCH sanitiza falha de banco não relacionada à unicidade', async () => {
    const criada = await req('/api/v1/funcoes', {
      method: 'POST',
      body: JSON.stringify({ nome: 'Função preservada' })
    })
    expect(criada.status).toBe(201)
    const { id } = await criada.json() as FuncaoResponse
    sqlite.exec("CREATE TRIGGER teste_funcao_update BEFORE UPDATE ON funcoes BEGIN SELECT RAISE(ABORT, 'falha-interna-ficticia'); END")
    try {
      const res = await req(`/api/v1/funcoes/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ nome: 'ParametroFicticioPATCH' })
      })
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: 'Não foi possível salvar a função' })
      const preservada = await req(`/api/v1/funcoes/${id}`)
      expect(await preservada.json()).toMatchObject({ nome: 'Função preservada' })
    } finally {
      sqlite.exec('DROP TRIGGER teste_funcao_update')
    }
  })

})
