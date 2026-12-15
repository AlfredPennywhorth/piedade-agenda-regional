import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { sql } from 'drizzle-orm'
import { executeAtomic } from '../db/batch'

// Prova local de conceito; não é schema de produção nem certificação do D1.
describe('Idempotência e guardas de importação em SQLite isolado', () => {
  it('replay idêntico recupera recibo, conteúdo distinto é recusado e falha de guarda reverte o lote', async () => {
    const sqlite = new Database(':memory:')
    try {
      sqlite.exec(`
        CREATE TABLE estado (id INTEGER PRIMARY KEY, versao INTEGER NOT NULL);
        INSERT INTO estado VALUES (1,1);
        CREATE TABLE recibos (namespace TEXT NOT NULL, codigo TEXT NOT NULL, digest TEXT NOT NULL, evento TEXT NOT NULL, PRIMARY KEY(namespace,codigo));
        CREATE TABLE eventos_teste (id TEXT PRIMARY KEY);
        CREATE TABLE auditoria_teste (id TEXT PRIMARY KEY);
        CREATE TABLE guardas (ok INTEGER NOT NULL CHECK(ok=1));
      `)
      const db = drizzle(sqlite)
      async function confirmar(codigo: string, digest: string, evento: string, versao: number) {
        const anterior = () => sqlite.prepare('SELECT digest,evento FROM recibos WHERE namespace=? AND codigo=?').get('teste/2027', codigo) as { digest: string; evento: string } | undefined
        const replay = () => {
          const r = anterior()
          if (!r) return null
          if (r.digest !== digest) throw new Error('Código já utilizado com conteúdo diferente')
          return r.evento
        }
        const existente = replay()
        if (existente) return existente
        try {
          await executeAtomic(db, (tx: any) => [
            { run: () => tx.run(sql`INSERT INTO recibos VALUES ('teste/2027',${codigo},${digest},${evento})`) },
            { run: () => tx.run(sql`INSERT INTO eventos_teste VALUES (${evento})`) },
            { run: () => tx.run(sql`INSERT INTO auditoria_teste VALUES (${evento})`) },
            { run: () => tx.run(sql`INSERT INTO guardas VALUES (CASE WHEN EXISTS (SELECT 1 FROM estado WHERE id=1 AND versao=${versao}) THEN 1 ELSE 0 END)`) },
            { run: () => tx.run(sql`DELETE FROM guardas`) },
          ])
          return evento
        } catch (e) {
          const recuperado = replay()
          if (recuperado) return recuperado
          throw e
        }
      }
      const resultados = await Promise.all([confirmar('linha1','digest-a','evento-a',1), confirmar('linha1','digest-a','evento-b',1)])
      expect(resultados).toEqual(['evento-a','evento-a'])
      await expect(confirmar('linha1','digest-b','evento-c',1)).rejects.toThrow('conteúdo diferente')
      sqlite.exec('UPDATE estado SET versao=2 WHERE id=1')
      await expect(confirmar('linha2','digest-c','evento-d',1)).rejects.toThrow()
      for (const t of ['recibos','eventos_teste','auditoria_teste']) {
        expect(sqlite.prepare('SELECT count(*) AS n FROM ' + t).get()).toEqual({ n: 1 })
      }
      expect(sqlite.prepare('SELECT count(*) AS n FROM guardas').get()).toEqual({ n: 0 })
      expect(await confirmar('linha2','digest-c','evento-d',2)).toBe('evento-d')
    } finally { sqlite.close() }
  })
})
