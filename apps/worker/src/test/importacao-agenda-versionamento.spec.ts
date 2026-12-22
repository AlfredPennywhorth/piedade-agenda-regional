import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { setupDb } from './setup'
import { TABELAS_VERSIONAMENTO_LAB, OPERACOES_VERSIONAMENTO_LAB, instalarVersionamentoLaboratorio } from './importacao-agenda-versionamento-lab'

describe('Cobertura dos gatilhos de versão', () => {
  it('instala todos os gatilhos no schema real de teste', () => {
    const db = new Database(':memory:')
    try {
      setupDb(db)
      db.exec('CREATE TABLE lab_importacao_estado (id INTEGER PRIMARY KEY,versao INTEGER NOT NULL); INSERT INTO lab_importacao_estado VALUES (1,1)')
      instalarVersionamentoLaboratorio(db)
      const nomes = db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'lab_versao_%'").all() as {name:string}[]
      expect(nomes.map(r=>r.name).sort()).toEqual(TABELAS_VERSIONAMENTO_LAB.flatMap(t=>OPERACOES_VERSIONAMENTO_LAB.map(op=>'lab_versao_'+t+'_'+op)).sort())
    } finally { db.close() }
  })
  // Tabelas mínimas isolam o contrato dos gatilhos de cada tabela; o teste acima
  // confirma a instalação no schema real, e o executor usa dados institucionais.
  it.each(TABELAS_VERSIONAMENTO_LAB)('incrementa INSERT/UPDATE/DELETE e reverte versão: %s', tabela => {
    const db = new Database(':memory:')
    try {
      db.exec('CREATE TABLE lab_importacao_estado (id INTEGER PRIMARY KEY,versao INTEGER NOT NULL); INSERT INTO lab_importacao_estado VALUES (1,1)')
      for (const t of TABELAS_VERSIONAMENTO_LAB) db.exec('CREATE TABLE '+t+' (id INTEGER PRIMARY KEY, valor TEXT)')
      instalarVersionamentoLaboratorio(db)
      const versao = () => (db.prepare('SELECT versao FROM lab_importacao_estado WHERE id=1').get() as {versao:number}).versao
      db.exec('INSERT INTO '+tabela+" VALUES (1,'a')")
      expect(versao()).toBe(2)
      db.exec('UPDATE '+tabela+" SET valor='b' WHERE id=1")
      expect(versao()).toBe(3)
      db.exec('DELETE FROM '+tabela+' WHERE id=1')
      expect(versao()).toBe(4)
      expect(()=>db.transaction(()=>{
        db.exec('INSERT INTO '+tabela+" VALUES (1,'c')")
        expect(versao()).toBe(5)
        db.exec('UPDATE '+tabela+" SET valor='d' WHERE id=1")
        expect(versao()).toBe(6)
        db.exec('DELETE FROM '+tabela+' WHERE id=1')
        expect(versao()).toBe(7)
        throw new Error('rollback fictício')
      })()).toThrow('rollback fictício')
      expect(versao()).toBe(4)
      expect(db.prepare('SELECT * FROM '+tabela).all()).toEqual([])
      db.exec('DELETE FROM lab_importacao_estado')
      expect(()=>db.exec('INSERT INTO '+tabela+" VALUES (2,'e')")).toThrow()
      expect(db.prepare('SELECT * FROM '+tabela).all()).toEqual([])
      db.exec('INSERT INTO lab_importacao_estado VALUES (1,9007199254740991)')
      expect(()=>db.exec('INSERT INTO '+tabela+" VALUES (3,'f')")).toThrow()
      expect(versao()).toBe(9007199254740991)
    } finally {db.close()}
  })
})
