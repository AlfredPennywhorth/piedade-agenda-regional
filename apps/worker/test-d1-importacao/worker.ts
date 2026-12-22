// Worker exclusivo de laboratório local; não importar no aplicativo.
import { TABELAS_VERSIONAMENTO_LAB, OPERACOES_VERSIONAMENTO_LAB, instalarVersionamentoLaboratorio } from '../src/test/importacao-agenda-versionamento-lab'
import { ensaioInstitucional } from './institucional'
interface Env { DB: D1Database }
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'POST' && new URL(request.url).pathname === '/ensaio-institucional') {
      try {
        const ddl = await request.json<string[]>()
        if (!Array.isArray(ddl) || !ddl.length || ddl.length > 1000 || ddl.some(s=>typeof s !== 'string')) throw new Error('Schema de laboratório inválido')
        return Response.json(await ensaioInstitucional(env.DB, ddl))
      } catch(e) { return Response.json({ok:false,erro:e instanceof Error?e.message:'Falha institucional'},{status:500}) }
    }
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/ensaio') return new Response('Not found', { status: 404 })
    const db = env.DB
    const assert = (ok: boolean, label: string) => { if (!ok) throw new Error(label) }
    try {
      await db.batch([
        db.prepare('CREATE TABLE estado (id INTEGER PRIMARY KEY, versao INTEGER NOT NULL)'),
        db.prepare('CREATE TABLE recibos (codigo TEXT PRIMARY KEY, digest TEXT NOT NULL, evento TEXT NOT NULL)'),
        db.prepare('CREATE TABLE eventos_teste (id TEXT PRIMARY KEY)'),
        db.prepare('CREATE TABLE auditoria_teste (id TEXT PRIMARY KEY)'),
        db.prepare('CREATE TABLE guardas (ok INTEGER NOT NULL CHECK(ok=1))'),
        db.prepare('INSERT INTO estado VALUES (1,1)'),
      ])
      async function confirmar(codigo: string, digest: string, evento: string, versao: number) {
        const anterior = () => db.prepare('SELECT digest,evento FROM recibos WHERE codigo=?').bind(codigo).first<{digest:string;evento:string}>()
        const replay = async () => {
          const r = await anterior()
          if (!r) return null
          if (r.digest !== digest) throw new Error('CONTEUDO_DIFERENTE')
          return r.evento
        }
        const existente = await replay()
        if (existente) return existente
        try {
          await db.batch([
            db.prepare('INSERT INTO recibos VALUES (?,?,?)').bind(codigo,digest,evento),
            db.prepare('INSERT INTO eventos_teste VALUES (?)').bind(evento),
            db.prepare('INSERT INTO auditoria_teste VALUES (?)').bind(evento),
            db.prepare('INSERT INTO guardas VALUES (CASE WHEN EXISTS (SELECT 1 FROM estado WHERE id=1 AND versao=?) THEN 1 ELSE 0 END)').bind(versao),
            db.prepare('DELETE FROM guardas'),
          ])
          return evento
        } catch (e) {
          const recuperado = await replay()
          if (recuperado) return recuperado
          throw e
        }
      }
      const resultados = await Promise.all([confirmar('linha1','digest-a','evento-a',1),confirmar('linha1','digest-a','evento-b',1)])
      assert(resultados[0] === resultados[1], 'Replay concorrente divergente')
      let conflito = false
      try { await confirmar('linha1','digest-b','evento-c',1) } catch (e) { conflito = e instanceof Error && e.message === 'CONTEUDO_DIFERENTE' }
      assert(conflito, 'Conteúdo distinto não rejeitado')
      await db.prepare('UPDATE estado SET versao=2 WHERE id=1').run()
      let falhou = false
      try { await confirmar('linha2','digest-c','evento-d',1) } catch { falhou = true }
      assert(falhou, 'Guarda obsoleta não bloqueou lote')
      for (const tabela of ['recibos','eventos_teste','auditoria_teste']) {
        const row = await db.prepare('SELECT count(*) AS n FROM '+tabela).first<{n:number}>()
        assert(row?.n === 1, 'Resíduo após rollback: '+tabela)
      }
      assert((await db.prepare('SELECT count(*) AS n FROM guardas').first<{n:number}>())?.n === 0, 'Resíduo de guarda')
      assert(await confirmar('linha2','digest-c','evento-d',2) === 'evento-d', 'Revalidação falhou')
      // Reutiliza exatamente o gerador SQL do laboratório SQLite.
      await db.batch([
        db.prepare('CREATE TABLE lab_importacao_estado (id INTEGER PRIMARY KEY, versao INTEGER NOT NULL)'),
        db.prepare('INSERT INTO lab_importacao_estado VALUES (1,1)'),
        ...TABELAS_VERSIONAMENTO_LAB.map(t => db.prepare('CREATE TABLE '+t+' (id INTEGER PRIMARY KEY, valor TEXT)')),
      ])
      let ddl = ''
      instalarVersionamentoLaboratorio({exec: s => { ddl = s }})
      const comandos = ddl.split('\n')
      assert(comandos.length === TABELAS_VERSIONAMENTO_LAB.length * OPERACOES_VERSIONAMENTO_LAB.length, 'Cobertura de gatilhos')
      // Cada comando contém o corpo completo de um trigger, sem dividir por ponto e vírgula.
      for (const comando of comandos) await db.prepare(comando).run()
      const versaoAtual = async () => (await db.prepare('SELECT versao FROM lab_importacao_estado WHERE id=1').first<{versao:number}>())?.versao
      let esperado = 1
      for (const t of TABELAS_VERSIONAMENTO_LAB) {
        await db.prepare('INSERT INTO '+t+" VALUES (1,'a')").run()
        assert(await versaoAtual() === ++esperado, 'INSERT '+t)
        await db.prepare('UPDATE '+t+" SET valor='b' WHERE id=1").run()
        assert(await versaoAtual() === ++esperado, 'UPDATE '+t)
        await db.prepare('DELETE FROM '+t+' WHERE id=1').run()
        assert(await versaoAtual() === ++esperado, 'DELETE '+t)
        let rollback = false
        try {
          await db.batch([
            db.prepare('INSERT INTO '+t+" VALUES (1,'a')"),
            db.prepare('UPDATE '+t+" SET valor='b' WHERE id=1"),
            db.prepare('DELETE FROM '+t+' WHERE id=1'),
            db.prepare('INSERT INTO guardas VALUES (0)'),
          ])
        } catch { rollback = true }
        assert(rollback && await versaoAtual() === esperado, 'Rollback '+t)
        assert((await db.prepare('SELECT count(*) AS n FROM '+t).first<{n:number}>())?.n === 0, 'Resíduo '+t)
      }
      // Dois lotes distintos disputam a mesma versão; apenas um pode gravar.
      const disputar = (id:number) => db.batch([
        db.prepare('INSERT INTO guardas VALUES (CASE WHEN EXISTS (SELECT 1 FROM lab_importacao_estado WHERE id=1 AND versao=?) THEN 1 ELSE 0 END)').bind(esperado),
        db.prepare('INSERT INTO eventos VALUES (?,?)').bind(id,'concorrente'),
        db.prepare('DELETE FROM guardas'),
      ])
      const disputa = await Promise.allSettled([disputar(10),disputar(11)])
      assert(disputa.filter(r=>r.status==='fulfilled').length === 1, 'Concorrência por versão')
      assert(await versaoAtual() === esperado+1, 'Incremento concorrente')
      assert((await db.prepare('SELECT count(*) AS n FROM eventos').first<{n:number}>())?.n === 1, 'Duplicação concorrente')
      return Response.json({ ok: true, versionamento: { tabelas: TABELAS_VERSIONAMENTO_LAB.length, gatilhos: comandos.length, rollback: true, concorrencia: true }, casos: ['replay concorrente','conflito de conteúdo','rollback por guarda','revalidação'] })
    } catch (e) {
      return Response.json({ok:false, erro: e instanceof Error ? e.message : 'Falha no ensaio'}, {status:500})
    }
  },
}
