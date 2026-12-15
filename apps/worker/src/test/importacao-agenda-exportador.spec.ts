import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportarSchemaLaboratorio } from '../../test-d1-importacao/exportar-schema-lab'

describe('Exportador de schema institucional isolado', () => {
  it('exporta DDL completo sem dados institucionais', () => {
    const dir = mkdtempSync(join(tmpdir(),'agenda-schema-'))
    try {
      const destino = process.env.AGENDA_LAB_SCHEMA_PATH || join(dir,'schema.json')
      const total = exportarSchemaLaboratorio(destino)
      const ddl = JSON.parse(readFileSync(destino,'utf8')) as string[]
      expect(ddl.length).toBe(total)
      expect(total).toBeGreaterThan(28)
      expect(ddl.some(s=>/CREATE TABLE.*eventos\b/i.test(s))).toBe(true)
      expect(ddl.every(s=>/^CREATE\s/i.test(s))).toBe(true)
      expect(ddl.some(s=>/^CREATE TRIGGER/i.test(s))).toBe(true)
    } finally {rmSync(dir,{recursive:true,force:true})}
  })
})
