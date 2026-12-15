import Database from 'better-sqlite3'
import { writeFileSync } from 'node:fs'
import { setupDb } from '../src/test/setup'

// Materializa exclusivamente o schema de teste em memória. Não conecta a D1 remoto.
export function exportarSchemaLaboratorio(destino: string) {
const db = new Database(':memory:')
try {
  db.pragma('foreign_keys = ON')
  setupDb(db)
  const objetos = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'view' THEN 2 ELSE 3 END, rowid").all() as {type:string;name:string;sql:string}[]
  const statements = objetos.map(o=>o.sql)
  if (!destino) throw new Error('Destino temporário obrigatório')
  writeFileSync(destino,JSON.stringify(statements))
  return statements.length
} finally {db.close()}
}
