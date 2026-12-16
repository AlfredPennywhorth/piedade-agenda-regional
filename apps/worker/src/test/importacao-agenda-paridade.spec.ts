import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { setupDb } from './setup'
import { ensaiarParidadeInstitucional } from './importacao-agenda-paridade-lab'

describe('paridade institucional da prévia com publicação real',()=>{
  it('compara os nove cenários em SQLite isolado',async()=>{
    const sqlite=new Database(':memory:')
    try {
      sqlite.pragma('foreign_keys = ON')
      setupDb(sqlite)
      expect(await ensaiarParidadeInstitucional(drizzle(sqlite))).toHaveLength(9)
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {sqlite.close()}
  })
})
