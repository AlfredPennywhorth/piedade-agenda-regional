import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { sql } from 'drizzle-orm'
import { executeAtomic } from '../db/batch'
import { digestIdentidadeImportacao, serializarIdentidade } from '../services/importacao-agenda-identidade'

describe('Identidade versionada de importação', () => {
  const base = { namespace: 'regional-teste/2027', atorId: 'ator-teste', celulas: [['A', null, 1]], plano: { a: 1, b: 'x' } }
  it('ordena chaves, preserva ordem das células e distingue tipos', async () => {
    const digest = await digestIdentidadeImportacao(base)
    expect(digest).toMatch(/^[a-f0-9]{64}$/)
    expect(await digestIdentidadeImportacao({ ...base, plano: { b: 'x', a: 1 } })).toBe(digest)
    expect(await digestIdentidadeImportacao({ ...base, celulas: [[1, null, 'A']] })).not.toBe(digest)
    expect(await digestIdentidadeImportacao({ ...base, celulas: [['A', null, '1']] })).not.toBe(digest)
  })
  it('vincula ator, namespace e plano', async () => {
    const digest = await digestIdentidadeImportacao(base)
    for (const dados of [{ ...base, atorId: 'outro' }, { ...base, namespace: 'outra/2027' }, { ...base, plano: { a: 2, b: 'x' } }]) {
      expect(await digestIdentidadeImportacao(dados)).not.toBe(digest)
    }
    await expect(digestIdentidadeImportacao({ ...base, atorId: '' })).rejects.toThrow()
    expect(() => serializarIdentidade(NaN)).toThrow()
  })
})

describe('Experimento isolado de atomicidade SQLite (não certifica D1 remoto)', () => {
  it('reverte recibo, evento e convocação se auditoria falhar; impede duplicação por chave', async () => {
    const sqlite = new Database(':memory:')
    try {
      sqlite.exec("CREATE TABLE recibos (chave TEXT PRIMARY KEY); CREATE TABLE eventos_teste (id TEXT PRIMARY KEY); CREATE TABLE convocacoes_teste (id TEXT PRIMARY KEY, status TEXT CHECK(status='RASCUNHO')); CREATE TABLE auditoria_teste (id TEXT PRIMARY KEY, acao TEXT CHECK(acao='IMPORTACAO'));")
      const db = drizzle(sqlite)
      const operacoes = (acao: string) => (tx: any) => [
        { run: () => tx.run(sql`INSERT INTO recibos VALUES ('lote-1')`) },
        { run: () => tx.run(sql`INSERT INTO eventos_teste VALUES ('evento-1')`) },
        { run: () => tx.run(sql`INSERT INTO convocacoes_teste VALUES ('conv-1','RASCUNHO')`) },
        { run: () => tx.run(sql`INSERT INTO auditoria_teste VALUES ('aud-1',${acao})`) },
      ]
      const contagens = () => ['recibos','eventos_teste','convocacoes_teste','auditoria_teste'].map(t => sqlite.prepare('SELECT count(*) AS n FROM ' + t).get())
      await expect(executeAtomic(db, operacoes('INVALIDA'))).rejects.toThrow()
      expect(contagens()).toEqual(Array(4).fill({ n: 0 }))
      await executeAtomic(db, operacoes('IMPORTACAO'))
      expect(contagens()).toEqual(Array(4).fill({ n: 1 }))
      await expect(executeAtomic(db, operacoes('IMPORTACAO'))).rejects.toThrow()
      expect(contagens()).toEqual(Array(4).fill({ n: 1 }))
    } finally { sqlite.close() }
  })
})
