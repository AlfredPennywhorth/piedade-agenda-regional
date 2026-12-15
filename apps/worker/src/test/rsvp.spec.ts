import { describe, it, expect, beforeAll, vi } from 'vitest'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import Database from 'better-sqlite3'
import { createApp } from '../index'
import * as schema from '../db/schema'
import { setupDb } from './setup'
import { eq } from 'drizzle-orm'
import * as batchHelpers from '../db/batch'

describe('S08 e S09 - RSVP (Periodos e Alimentacao)', () => {
  let sqlite: any
  let db: ReturnType<typeof drizzle>
  let app: any

  const req = async (path: string, options?: RequestInit) => {
    const request = new Request(`http://localhost${path}`, options)
    return app.request(request)
  }

  const membroId = 'mem-1'
  const membroIdOutro = 'mem-2'
  let sessionToken = ''
  let sessionTokenOutro = ''

  const destIdNormal = 'dest-1'
  const destIdCancelada = 'dest-2'
  const destIdIniciada = 'dest-3'
  const destIdOutro = 'dest-4'

  let eventoComPeriodos = ''
  let destIdPeriodos = ''

  // UUIDs válidos exigidos pelo EventoCreate (z.string().uuid())
  const regionalId = crypto.randomUUID()
  const localId = crypto.randomUUID()

  beforeAll(async () => {
    sqlite = new Database(':memory:')
    sqlite.pragma('foreign_keys = ON')
    db = drizzle(sqlite, { schema })
    app = createApp(db, { enableAdminRoutes: true })
    setupDb(sqlite)

    const baseSql = `
      INSERT INTO regionais (id, nome) VALUES ('${regionalId}', 'Reg 1');
      INSERT INTO administracoes (id, regional_id, nome) VALUES ('adm-1', '${regionalId}', 'Adm 1');
      INSERT INTO setores (id, administracao_id, nome) VALUES ('set-1', 'adm-1', 'Set 1');
      INSERT INTO casas (id, setor_id, nome) VALUES ('casa-1', 'set-1', 'Casa 1');
      INSERT INTO locais (id, nome, endereco, numero, cidade, uf) VALUES ('${localId}', 'Local 1', 'Rua de Teste', '100', 'São Paulo', 'SP');
      
      INSERT INTO membros (id, nome, celular, codigo_carteirinha, casa_id, ativo)
      VALUES 
        ('${membroId}', 'João Silva', '11999999999', 'CARTEIRA-1', 'casa-1', 1),
        ('${membroIdOutro}', 'Maria Souza', '11888888888', 'CARTEIRA-2', 'casa-1', 1);
      
      -- Eventos Lote 1/S08 (inserção direta SQL, não passa por Zod)
      INSERT INTO eventos (id, titulo, modalidade, inicio_em, fim_em, regional_id, ativo, possui_manha, possui_tarde)
      VALUES 
        ('ev-futuro', 'Evento Futuro', 'ONLINE', '2030-01-01T10:00:00Z', '2030-01-01T11:00:00Z', '${regionalId}', 1, 0, 0),
        ('ev-cancel', 'Evento Cancelado', 'ONLINE', '2030-02-01T10:00:00Z', '2030-02-01T11:00:00Z', '${regionalId}', 1, 0, 0),
        ('ev-passado', 'Evento Iniciado', 'ONLINE', '2020-01-01T10:00:00Z', '2020-01-01T11:00:00Z', '${regionalId}', 1, 0, 0);

      INSERT INTO convocacoes (id, evento_id, status, ativo)
      VALUES 
        ('conv-1', 'ev-futuro', 'PUBLICADA', 1),
        ('conv-2', 'ev-cancel', 'CANCELADA', 1),
        ('conv-3', 'ev-passado', 'PUBLICADA', 1);

      INSERT INTO convocacao_destinatarios (id, convocacao_id, membro_id)
      VALUES 
        ('${destIdNormal}', 'conv-1', '${membroId}'),
        ('${destIdCancelada}', 'conv-2', '${membroId}'),
        ('${destIdIniciada}', 'conv-3', '${membroId}'),
        ('${destIdOutro}', 'conv-1', '${membroIdOutro}');
    `
    sqlite.exec(baseSql)

    const genSession = async (mid: string, cel: string) => {
      const resLink = await req(`/api/v1/admin/membros/${mid}/link-ativacao`, { method: 'POST' })
      const linkJson = await resLink.json() as any
      const membro = sqlite.prepare('SELECT codigo_carteirinha FROM membros WHERE id = ?').get(mid) as { codigo_carteirinha: string }
      const resAtivar = await req('/api/v1/auth/ativar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: linkJson.token, codigoCarteirinha: membro.codigo_carteirinha, celular: cel, pin: '123456', confirmacaoPin: '123456' })
      })
      const ativarJson = await resAtivar.json() as any
      return ativarJson.sessionToken
    }

    sessionToken = await genSession(membroId, '11999999999')
    sessionTokenOutro = await genSession(membroIdOutro, '11888888888')
    const conta = sqlite.prepare(
      'SELECT id FROM contas_acesso WHERE membro_id = ?'
    ).get(membroId) as { id: string }
    sqlite.prepare(
      'INSERT INTO acessos_conta (id, conta_acesso_id, perfil_codigo, escopo_tipo, escopo_id) VALUES (?, ?, \'GESTOR_AGENDA\', \'REGIONAL\', ?)'
    ).run(crypto.randomUUID(), conta.id, regionalId)

    // Prepara evento S09 via API (passa pelo EventoCreate — exige UUIDs válidos)
    const resEv = await req('/api/v1/eventos', {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        titulo: 'Evento S09',
        modalidade: 'PRESENCIAL',
        inicioEm: '2030-05-01T10:00:00Z',
        fimEm: '2030-05-01T18:00:00Z',
        regionalId,
        localId,
        possuiManha: true,
        possuiTarde: true
      })
    })
    expect(resEv.status).toBe(201)
    const ev = await resEv.json() as any
    eventoComPeriodos = ev.id

    sqlite.exec(`
      INSERT INTO convocacoes (id, evento_id, status, ativo) VALUES ('conv-s09', '${eventoComPeriodos}', 'PUBLICADA', 1);
      INSERT INTO convocacao_destinatarios (id, convocacao_id, membro_id) VALUES ('dest-s09', 'conv-s09', '${membroId}');
    `)
    destIdPeriodos = 'dest-s09'
  })

  // ============================================================
  // S08 - Original Preservado (8 testes)
  // ============================================================
  it('1. GET sem RSVP -> 404', async () => {
    const res = await req(`/api/v1/minha-agenda/rsvp/${destIdNormal}`, {
      headers: { Authorization: `Bearer ${sessionToken}` }
    })
    expect(res.status).toBe(404)
  })

  it('2. PUT com PARTICIPAREI -> 200/201 (e GET confirma)', async () => {
    const res = await req(`/api/v1/minha-agenda/rsvp/${destIdNormal}`, {
      method: 'PUT',
      headers: { 
        Authorization: `Bearer ${sessionToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ resposta: 'PARTICIPAREI' })
    })
    expect(res.status).toBe(200)
    const json = await res.json() as any
    expect(json.resposta).toBe('PARTICIPAREI')
    expect(json.justificativa).toBeNull()

    const resGet = await req(`/api/v1/minha-agenda/rsvp/${destIdNormal}`, {
      headers: { Authorization: `Bearer ${sessionToken}` }
    })
    expect(resGet.status).toBe(200)
    const jsonGet = await resGet.json() as any
    expect(jsonGet.resposta).toBe('PARTICIPAREI')
  })

  it('3. PUT atualiza para NAO_SEI -> 200 com valor novo', async () => {
    const res = await req(`/api/v1/minha-agenda/rsvp/${destIdNormal}`, {
      method: 'PUT',
      headers: { 
        Authorization: `Bearer ${sessionToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ resposta: 'NAO_SEI' })
    })
    expect(res.status).toBe(200)
    const json = await res.json() as any
    expect(json.resposta).toBe('NAO_SEI')
  })

  it('4. PUT NAO_PARTICIPAREI sem justificativa -> 400', async () => {
    const res = await req(`/api/v1/minha-agenda/rsvp/${destIdNormal}`, {
      method: 'PUT',
      headers: { 
        Authorization: `Bearer ${sessionToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ resposta: 'NAO_PARTICIPAREI' })
    })
    expect(res.status).toBe(400)
  })

  it('5. PUT NAO_PARTICIPAREI com justificativa -> 200', async () => {
    const res = await req(`/api/v1/minha-agenda/rsvp/${destIdNormal}`, {
      method: 'PUT',
      headers: { 
        Authorization: `Bearer ${sessionToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ resposta: 'NAO_PARTICIPAREI', justificativa: 'Viagem a trabalho' })
    })
    expect(res.status).toBe(200)
    const json = await res.json() as any
    expect(json.resposta).toBe('NAO_PARTICIPAREI')
    expect(json.justificativa).toBe('Viagem a trabalho')
  })

  it('6. PUT com convocação CANCELADA -> 400', async () => {
    const res = await req(`/api/v1/minha-agenda/rsvp/${destIdCancelada}`, {
      method: 'PUT',
      headers: { 
        Authorization: `Bearer ${sessionToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ resposta: 'PARTICIPAREI' })
    })
    expect(res.status).toBe(400)
  })

  it('7. PUT após início do evento -> 400', async () => {
    const res = await req(`/api/v1/minha-agenda/rsvp/${destIdIniciada}`, {
      method: 'PUT',
      headers: { 
        Authorization: `Bearer ${sessionToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ resposta: 'PARTICIPAREI' })
    })
    expect(res.status).toBe(400)
    const json = await res.json() as any
    expect(json.error).toMatch(/iniciou/i)
  })

  it('8. PUT de outro membro no destinatário alheio -> 404 (Proteção de recurso)', async () => {
    const res = await req(`/api/v1/minha-agenda/rsvp/${destIdNormal}`, {
      method: 'PUT',
      headers: { 
        Authorization: `Bearer ${sessionTokenOutro}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ resposta: 'PARTICIPAREI' })
    })
    expect(res.status).toBe(404)
  })
  
  // ============================================================
  // S09 (20 testes funcionais extras de S09)
  // ============================================================
  it('11. false/false => periodo null', async () => {
    const res = await req(`/api/v1/minha-agenda/rsvp/${destIdNormal}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resposta: 'PARTICIPAREI' })
    })
    expect(res.status).toBe(200)
    const dbRecord = await db.select().from(schema.rsvp).where(eq(schema.rsvp.convocacaoDestinatarioId, destIdNormal)).get()
    expect(dbRecord!.periodosParticipacao).toBeNull()
  })

  it('12. somente manhã => normaliza MANHA', async () => {
    await db.update(schema.eventos).set({ possuiManha: true, possuiTarde: false }).where(eq(schema.eventos.id, 'ev-futuro'))
    const res = await req(`/api/v1/minha-agenda/rsvp/${destIdNormal}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resposta: 'PARTICIPAREI' })
    })
    expect(res.status).toBe(200)
    const dbRecord = await db.select().from(schema.rsvp).where(eq(schema.rsvp.convocacaoDestinatarioId, destIdNormal)).get()
    expect(dbRecord!.periodosParticipacao).toEqual(['MANHA'])
  })

  it('13. somente tarde => normaliza TARDE', async () => {
    await db.update(schema.eventos).set({ possuiManha: false, possuiTarde: true }).where(eq(schema.eventos.id, 'ev-futuro'))
    const res = await req(`/api/v1/minha-agenda/rsvp/${destIdNormal}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resposta: 'PARTICIPAREI' })
    })
    expect(res.status).toBe(200)
    const dbRecord = await db.select().from(schema.rsvp).where(eq(schema.rsvp.convocacaoDestinatarioId, destIdNormal)).get()
    expect(dbRecord!.periodosParticipacao).toEqual(['TARDE'])
  })

  it('14. manhã+tarde sem período => 400', async () => {
    const res = await req(`/api/v1/minha-agenda/rsvp/${destIdPeriodos}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resposta: 'PARTICIPAREI' }) // falta periodosParticipacao
    })
    expect(res.status).toBe(400)
  })

  it('15. manhã+tarde ["MANHA"]', async () => {
    const res = await req(`/api/v1/minha-agenda/rsvp/${destIdPeriodos}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resposta: 'PARTICIPAREI', periodosParticipacao: ['MANHA'] })
    })
    expect(res.status).toBe(200)
    const dbRecord = await db.select().from(schema.rsvp).where(eq(schema.rsvp.convocacaoDestinatarioId, destIdPeriodos)).get()
    expect(dbRecord!.periodosParticipacao).toEqual(['MANHA'])
  })

  it('16. manhã+tarde ["TARDE"]', async () => {
    const res = await req(`/api/v1/minha-agenda/rsvp/${destIdPeriodos}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resposta: 'PARTICIPAREI', periodosParticipacao: ['TARDE'] })
    })
    expect(res.status).toBe(200)
  })

  it('17. manhã+tarde ["MANHA", "TARDE"]', async () => {
    const res = await req(`/api/v1/minha-agenda/rsvp/${destIdPeriodos}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resposta: 'PARTICIPAREI', periodosParticipacao: ['MANHA', 'TARDE'] })
    })
    expect(res.status).toBe(200)
  })

  it('18. enviar período não configurado => 400', async () => {
    const res = await req(`/api/v1/minha-agenda/rsvp/${destIdPeriodos}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resposta: 'PARTICIPAREI', periodosParticipacao: ['NOITE'] })
    })
    expect(res.status).toBe(400)
  })

  it('26. PARTICIPAREI -> NAO_SEI limpa período (mesmo se enviado no payload)', async () => {
    const res = await req(`/api/v1/minha-agenda/rsvp/${destIdPeriodos}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resposta: 'NAO_SEI', periodosParticipacao: ['MANHA'] })
    })
    expect(res.status).toBe(200)
    const dbRecord = await db.select().from(schema.rsvp).where(eq(schema.rsvp.convocacaoDestinatarioId, destIdPeriodos)).get()
    expect(dbRecord!.periodosParticipacao).toBeNull()
  })

  it('27. PARTICIPAREI -> NAO_PARTICIPAREI limpa período (mesmo se enviado no payload)', async () => {
    // Retorna para PARTICIPAREI
    await req(`/api/v1/minha-agenda/rsvp/${destIdPeriodos}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resposta: 'PARTICIPAREI', periodosParticipacao: ['MANHA'] })
    })

    const res = await req(`/api/v1/minha-agenda/rsvp/${destIdPeriodos}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resposta: 'NAO_PARTICIPAREI', justificativa: 'Viagem', periodosParticipacao: ['MANHA'] })
    })
    expect(res.status).toBe(200)
    const dbRecord = await db.select().from(schema.rsvp).where(eq(schema.rsvp.convocacaoDestinatarioId, destIdPeriodos)).get()
    expect(dbRecord!.periodosParticipacao).toBeNull()
  })

  it('28. evento iniciado bloqueia alteração', async () => {
    const res = await req(`/api/v1/minha-agenda/rsvp/${destIdIniciada}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resposta: 'PARTICIPAREI' })
    })
    expect(res.status).toBe(400)
  })

  it('29. destinatário de outro membro continua retornando 404', async () => {
    const res = await req(`/api/v1/minha-agenda/rsvp/${destIdOutro}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resposta: 'PARTICIPAREI' })
    })
    expect(res.status).toBe(404)
  })

  it('PA-02: conflito entre alternativas em PAs distintos com transferencia controlada', async () => {
    const setor = 'set-1'
    const pontoA = crypto.randomUUID()
    const pontoB = crypto.randomUUID()
    const tipoId = crypto.randomUUID()
    const grupoId = crypto.randomUUID()
    const outroGrupoId = crypto.randomUUID()
    sqlite.prepare('INSERT INTO pontos_atendimento (id, setor_id, nome) VALUES (?, ?, ?)').run(pontoA, setor, 'PA RSVP A')
    sqlite.prepare('INSERT INTO pontos_atendimento (id, setor_id, nome) VALUES (?, ?, ?)').run(pontoB, setor, 'PA RSVP B')
    sqlite.prepare('INSERT INTO tipos_reuniao (id, nome, codigo) VALUES (?, ?, ?)').run(tipoId, 'Atendimento RSVP', 'ATD-RSVP-PA02')
    sqlite.prepare('UPDATE casas SET ponto_atendimento_id = ? WHERE id = ?').run(pontoA, 'casa-1')
    const eventos = [
      ['ev-pa-rsvp-a', pontoA, grupoId],
      ['ev-pa-rsvp-b', pontoB, grupoId],
      ['ev-pa-rsvp-outro', pontoB, outroGrupoId],
    ] as const
    for (const [id, ponto, grupo] of eventos) {
      sqlite.prepare(`INSERT INTO eventos
        (id, titulo, modalidade, inicio_em, fim_em, setor_id, ponto_atendimento_id, tipo_reuniao_id, grupo_equivalencia_id, ativo)
        VALUES (?, ?, 'ONLINE', '2030-08-01T10:00:00Z', '2030-08-01T11:00:00Z', ?, ?, ?, ?, 1)`)
        .run(id, id, setor, ponto, tipoId, grupo)
      sqlite.prepare("INSERT INTO convocacoes (id, evento_id, status, ativo) VALUES (?, ?, 'PUBLICADA', 1)")
        .run(`conv-${id}`, id)
      sqlite.prepare("INSERT INTO convocacao_destinatarios (id, convocacao_id, membro_id) VALUES (?, ?, ?)")
        .run(`dest-${id}`, `conv-${id}`, membroId)
    }
    const responder = (id: string, resposta: string) => req(`/api/v1/minha-agenda/rsvp/dest-${id}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resposta, ...(resposta === 'NAO_PARTICIPAREI' ? { justificativa: 'Escolhi outra reunião alternativa' } : {}) }),
    })
    expect((await responder('ev-pa-rsvp-a', 'PARTICIPAREI')).status).toBe(200)
    // Simula a transferencia da Casa entre eventos distintos para exercitar o trigger 409.
    sqlite.prepare('UPDATE casas SET ponto_atendimento_id = ? WHERE id = ?').run(pontoB, 'casa-1')
    const segunda = await responder('ev-pa-rsvp-b', 'PARTICIPAREI')
    expect(segunda.status).toBe(409)
    expect((await segunda.json() as { code: string }).code).toBe('RSVP_ALTERNATIVA_JA_CONFIRMADA')
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM rsvp WHERE convocacao_destinatario_id = ?")
      .get('dest-ev-pa-rsvp-b')).toMatchObject({ n: 0 })
    expect((await responder('ev-pa-rsvp-outro', 'PARTICIPAREI')).status).toBe(200)
    // A Casa permanece no PA B; a confirmação legada do PA A pode ser recusada
    // para liberar a reunião equivalente do PA atual, sem voltar ao PA antigo.
    expect((await responder('ev-pa-rsvp-a', 'NAO_PARTICIPAREI')).status).toBe(200)
    expect(sqlite.prepare("SELECT resposta FROM rsvp WHERE convocacao_destinatario_id = ?")
      .get('dest-ev-pa-rsvp-a')).toMatchObject({ resposta: 'NAO_PARTICIPAREI' })
    // Recusa repetida de destinatário fora do PA não habilita outras escritas.
    expect((await responder('ev-pa-rsvp-a', 'NAO_PARTICIPAREI')).status).toBe(403)
    expect((await responder('ev-pa-rsvp-b', 'PARTICIPAREI')).status).toBe(200)
    sqlite.prepare('UPDATE casas SET ponto_atendimento_id = ? WHERE id = ?').run(pontoA, 'casa-1')
    expect((await responder('ev-pa-rsvp-a', 'PARTICIPAREI')).status).toBe(409)
    sqlite.prepare('UPDATE casas SET ponto_atendimento_id = NULL WHERE id = ?').run('casa-1')
  })

  it('PA-04: bloqueia reclassificacao com duas confirmacoes e troca de Ponto publicado', async () => {
    const paA = crypto.randomUUID()
    const paB = crypto.randomUUID()
    const tipo = crypto.randomUUID()
    const grupo = crypto.randomUUID()
    sqlite.prepare('INSERT INTO pontos_atendimento (id, setor_id, nome) VALUES (?, ?, ?)').run(paA, 'set-1', 'Ponto PA-04 A')
    sqlite.prepare('INSERT INTO pontos_atendimento (id, setor_id, nome) VALUES (?, ?, ?)').run(paB, 'set-1', 'Ponto PA-04 B')
    sqlite.prepare('INSERT INTO tipos_reuniao (id, nome, codigo) VALUES (?, ?, ?)').run(tipo, 'Tipo PA-04', 'PA-04')
    for (const [id, ponto, grupoId] of [
      ['ev-pa04-a', paA, grupo],
      ['ev-pa04-b', paB, crypto.randomUUID()],
    ]) {
      sqlite.prepare(`INSERT INTO eventos
        (id, titulo, modalidade, inicio_em, fim_em, setor_id, ponto_atendimento_id, tipo_reuniao_id, grupo_equivalencia_id, ativo)
        VALUES (?, ?, 'ONLINE', '2031-01-02T10:00:00Z', '2031-01-02T11:00:00Z', 'set-1', ?, ?, ?, 1)`)
        .run(id, id, ponto, tipo, grupoId)
      sqlite.prepare("INSERT INTO convocacoes (id, evento_id, status, ativo) VALUES (?, ?, 'PUBLICADA', 1)")
        .run(`conv-${id}`, id)
      sqlite.prepare('INSERT INTO convocacao_destinatarios (id, convocacao_id, membro_id) VALUES (?, ?, ?)')
        .run(`dest-${id}`, `conv-${id}`, membroId)
      sqlite.prepare(`INSERT INTO rsvp
        (id, convocacao_destinatario_id, resposta, respondido_em, atualizado_em)
        VALUES (?, ?, 'PARTICIPAREI', '2030-01-01T00:00:00Z', '2030-01-01T00:00:00Z')`)
        .run(`rsvp-${id}`, `dest-${id}`)
    }
    expect(() => sqlite.prepare('UPDATE eventos SET grupo_equivalencia_id=? WHERE id=?')
      .run(grupo, 'ev-pa04-b')).toThrow(/EVENTO_EQUIVALENCIA_COM_RSVP_DUPLO/)
    expect(() => sqlite.prepare('UPDATE eventos SET ponto_atendimento_id=? WHERE id=?')
      .run(paB, 'ev-pa04-a')).toThrow(/EVENTO_PONTO_COM_CONVOCACAO_PUBLICADA/)
    expect(sqlite.prepare('SELECT ponto_atendimento_id AS ponto FROM eventos WHERE id=?')
      .get('ev-pa04-a')).toMatchObject({ ponto: paA })
    sqlite.prepare('INSERT INTO setores (id, administracao_id, nome) VALUES (?, ?, ?)')
      .run('set-pa04-transfer', 'adm-1', 'Setor PA-04 transferido')
    expect(() => sqlite.prepare('UPDATE pontos_atendimento SET setor_id=? WHERE id=?')
      .run('set-pa04-transfer', paB)).toThrow(/PONTO_COM_CASAS_VINCULADAS/)

  })

  it('PA-08: bloqueia RSVP de destinatário legado de outro PA sem apagar convocação ou RSVP', async () => {
    const paDaCasa = crypto.randomUUID()
    const paDaReuniao = crypto.randomUUID()
    sqlite.prepare('INSERT INTO pontos_atendimento (id, setor_id, nome) VALUES (?, ?, ?)').run(paDaCasa, 'set-1', 'PA da Casa')
    sqlite.prepare('INSERT INTO pontos_atendimento (id, setor_id, nome) VALUES (?, ?, ?)').run(paDaReuniao, 'set-1', 'PA de outra reunião')
    sqlite.prepare('UPDATE casas SET ponto_atendimento_id = ? WHERE id = ?').run(paDaCasa, 'casa-1')
    const eventoId = crypto.randomUUID()
    const convocacaoId = crypto.randomUUID()
    const destinatarioId = crypto.randomUUID()
    sqlite.prepare(`INSERT INTO eventos
      (id, titulo, modalidade, inicio_em, fim_em, setor_id, ponto_atendimento_id, ativo)
      VALUES (?, 'Reunião outro PA', 'PRESENCIAL', '2030-09-01T10:00:00Z',
      '2030-09-01T11:00:00Z', 'set-1', ?, 1)`).run(eventoId, paDaReuniao)
    sqlite.prepare("INSERT INTO convocacoes (id, evento_id, status, ativo) VALUES (?, ?, 'PUBLICADA', 1)")
      .run(convocacaoId, eventoId)
    sqlite.prepare('INSERT INTO convocacao_destinatarios (id, convocacao_id, membro_id) VALUES (?, ?, ?)')
      .run(destinatarioId, convocacaoId, membroId)

    const responder = () => req(`/api/v1/minha-agenda/rsvp/${destinatarioId}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resposta: 'PARTICIPAREI' }),
    })

    try {
      const bloqueado = await responder()
      expect(bloqueado.status).toBe(403)
      expect((await bloqueado.json() as { code: string }).code).toBe('DESTINATARIO_FORA_DO_PONTO')
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM rsvp WHERE convocacao_destinatario_id = ?')
        .get(destinatarioId)).toMatchObject({ n: 0 })
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM convocacao_destinatarios WHERE id = ?')
        .get(destinatarioId)).toMatchObject({ n: 1 })

      // Um vínculo de PA compatível pode responder; não há bloqueio global de RSVP.
      sqlite.prepare('UPDATE casas SET ponto_atendimento_id = ? WHERE id = ?').run(paDaReuniao, 'casa-1')
      const permitido = await responder()
      expect(permitido.status).toBe(200)
      expect((await permitido.json() as { resposta: string }).resposta).toBe('PARTICIPAREI')
    } finally {
      sqlite.prepare('UPDATE casas SET ponto_atendimento_id = NULL WHERE id = ?').run('casa-1')
    }
  })

  it('30. falha no batch não deixa atualização parcial (Rollback no executeAtomic)', async () => {
    const destId = destIdPeriodos
    await req(`/api/v1/minha-agenda/rsvp/${destId}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resposta: 'NAO_SEI' }) 
    })
    const estadoAntes = await db.select().from(schema.rsvp).where(eq(schema.rsvp.convocacaoDestinatarioId, destId)).get()

    const spy = vi.spyOn(batchHelpers, 'executeAtomic').mockImplementation(async (dbAny, buildQueries: any) => {
      return dbAny.transaction((tx: any) => {
        const queries = buildQueries(tx)
        queries[0].run()
        throw new Error('Falha artificial de banco de dados (Rollback Injection)')
      })
    })

    const res = await req(`/api/v1/minha-agenda/rsvp/${destId}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resposta: 'PARTICIPAREI', periodosParticipacao: ['MANHA'] })
    })
    
    spy.mockRestore()

    expect(res.status).toBe(400)
    const json = await res.json() as any
    expect(json.error).toBe('Erro interno')
    expect(JSON.stringify(json)).not.toContain('Rollback Injection')

    const estadoDepois = await db.select().from(schema.rsvp).where(eq(schema.rsvp.convocacaoDestinatarioId, destId)).get()
    
    expect(estadoDepois!.resposta).toBe(estadoAntes!.resposta) 
    expect(estadoDepois!.periodosParticipacao).toBeNull()
  })
})
