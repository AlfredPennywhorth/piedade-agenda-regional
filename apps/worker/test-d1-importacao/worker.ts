// Worker exclusivo de laboratório local; não importar no aplicativo.
interface Env { DB: D1Database }
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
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
      return Response.json({ ok: true, casos: ['replay concorrente','conflito de conteúdo','rollback por guarda','revalidação'] })
    } catch (e) {
      return Response.json({ok:false, erro: e instanceof Error ? e.message : 'Falha no ensaio'}, {status:500})
    }
  },
}
