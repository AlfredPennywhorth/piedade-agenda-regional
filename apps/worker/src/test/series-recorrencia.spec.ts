import { describe, it, expect, beforeEach, vi } from 'vitest'
import { Database } from 'better-sqlite3'
import { setupDb } from './setup'
import { createApp } from '../index'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import BetterSqlite3 from 'better-sqlite3'
import { regionais, locais, eventos, seriesRecorrencia, administracoes, setores, casas, membros, sessoes, convocacoes } from '../db/schema'
import { eq } from 'drizzle-orm'
import { hashToken } from '../security/tokens'

import { createUtcDateFromSaoPaulo, getLocalDateFromUtc } from '@piedade/shared'

describe('Series Recorrencia API (S05)', () => {
  let sqlite: Database
  let db: any
  let app: any
  let token: string

  beforeEach(async () => {
    sqlite = new BetterSqlite3(':memory:')
    sqlite.pragma('foreign_keys = ON')
    setupDb(sqlite)
    db = drizzle(sqlite)
    app = createApp(db)

    const regId = crypto.randomUUID()
    const admId = crypto.randomUUID()
    const setId = crypto.randomUUID()
    const casId = crypto.randomUUID()
    const memId = crypto.randomUUID()
    await db.insert(regionais).values({ id: regId, nome: 'Reg' })
    await db.insert(administracoes).values({ id: admId, nome: 'Adm', regionalId: regId })
    await db.insert(setores).values({ id: setId, nome: 'Set', administracaoId: admId })
    await db.insert(casas).values({ id: casId, nome: 'Cas', setorId: setId })
    await db.insert(membros).values({ id: memId, nome: 'Mem Test', casaId: casId, ativo: true, autenticacaoAtiva: true })
    const contaId = crypto.randomUUID()
    sqlite.prepare(
      'INSERT INTO contas_acesso (id, membro_id, status, ativado_em) VALUES (?, ?, \'ATIVA\', CURRENT_TIMESTAMP)'
    ).run(contaId, memId)
    sqlite.prepare(
      'INSERT INTO acessos_conta (id, conta_acesso_id, perfil_codigo, escopo_tipo, escopo_id) VALUES (?, ?, \'MASTER_SISTEMA\', \'GLOBAL\', NULL)'
    ).run(crypto.randomUUID(), contaId)

    const rawToken = crypto.randomUUID()
    const tokenHash = await hashToken(rawToken)
    await db.insert(sessoes).values({
      id: crypto.randomUUID(),
      membroId: memId,
      tokenHash,
      expiraEm: new Date(Date.now() + 86400000).toISOString(),
      createdAt: new Date().toISOString()
    })
    token = rawToken
  })

  function req(path: string, options: any = {}) {
    const headers = {
      'Authorization': `Bearer ${token}`,
      ...(options.headers || {})
    }
    return app.request(path, { ...options, headers })
  }

  async function createRegional() {
    const id = crypto.randomUUID()
    await db.insert(regionais).values({ id, nome: 'Regional Teste' }).run()
    return id
  }

  function adicionarDias(data: Date, quantidade: number) {
    const resultado = new Date(data)
    resultado.setUTCDate(resultado.getUTCDate() + quantidade)
    return resultado
  }

  function formatarData(data: Date) {
    return data.toISOString().slice(0, 10)
  }

  const dataInicioSerie = adicionarDias(new Date(), 30)
  const dataFimSerie = adicionarDias(dataInicioSerie, 4)
  const dataInicioSemanal = new Date(dataInicioSerie)
  dataInicioSemanal.setUTCDate(
    dataInicioSemanal.getUTCDate() + ((2 - dataInicioSemanal.getUTCDay() + 7) % 7)
  )
  const dataFimSemanal = adicionarDias(dataInicioSemanal, 28)
  const dataInicioMensal = new Date(dataInicioSerie)
  dataInicioMensal.setUTCDate(1)
  const dataFimMensal = new Date(dataInicioMensal)
  dataFimMensal.setUTCMonth(dataFimMensal.getUTCMonth() + 3, 0)

  const basePayload = {
    titulo: 'Reunião Diária',
    modalidade: 'ONLINE',
    urlOnline: 'https://meet.google.com/abc',
    horarioInicio: '09:00',
    horarioFim: '10:00',
    dataInicio: formatarData(dataInicioSerie),
    dataFim: formatarData(dataFimSerie),
    frequencia: 'DIARIA',
    intervalo: 1
  }

  it('0. exige autenticação nas rotas de séries recorrentes', async () => {
    const response = await app.request('/api/v1/series-recorrencia')
    expect(response.status).toBe(401)
  })

  it('258: criação sem organizador usa membro da sessão e propaga para ocorrências', async () => {
    const regId = await createRegional()
    const membro = await db.select({ id: membros.id }).from(membros).get()
    const response = await req('/api/v1/series-recorrencia', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, regionalId: regId })
    })
    expect(response.status).toBe(201)
    const data = await response.json()
    expect(data.serie.organizadorMembroId).toBe(membro.id)
    const ocorrencias = await db.select().from(eventos).where(eq(eventos.serieRecorrenciaId, data.serie.id)).all()
    expect(ocorrencias.length).toBeGreaterThan(0)
    expect(ocorrencias.every((evento: any) => evento.organizadorMembroId === membro.id)).toBe(true)
  })

  it('258: usuário comum não pode delegar organizador na criação nem na edição', async () => {
    const membro = await db.select({ id: membros.id, casaId: membros.casaId }).from(membros).get()
    const outroId = crypto.randomUUID()
    await db.insert(membros).values({ id: outroId, nome: 'Delegado', casaId: membro.casaId, ativo: true })
    const conta = sqlite.prepare('SELECT conta_acesso_id FROM acessos_conta LIMIT 1').get() as any
    sqlite.prepare('UPDATE acessos_conta SET ativo = 0 WHERE conta_acesso_id = ?').run(conta.conta_acesso_id)
    const payload = { ...basePayload, casaId: membro.casaId }
    const negado = await req('/api/v1/series-recorrencia', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, organizadorMembroId: outroId })
    })
    expect(negado.status).toBe(403)
    expect(await negado.json()).toMatchObject({ code: 'ORGANIZADOR_DELEGACAO_NEGADA' })
    const criado = await req('/api/v1/series-recorrencia', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
    expect(criado.status).toBe(201)
    const serie = await criado.json()
    const tentativa = await req(`/api/v1/series-recorrencia/${serie.serie.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updateMode: 'ALL', changes: { organizadorMembroId: outroId } })
    })
    expect(tentativa.status).toBe(403)
    const persistida = await db.select().from(seriesRecorrencia).where(eq(seriesRecorrencia.id, serie.serie.id)).get()
    expect(persistida.organizadorMembroId).toBe(membro.id)
  })

  it('258: gestor de Casa A não delega organizador ao mover série para sua Casa B sem gestão', async () => {
    const membro = await db.select({ id: membros.id, casaId: membros.casaId }).from(membros).get()
    const casaA = crypto.randomUUID()
    const casaB = membro.casaId
    const casaOrigem = await db.select({ setorId: casas.setorId }).from(casas).where(eq(casas.id, casaB)).get()
    await db.insert(casas).values({ id: casaA, nome: 'Casa A', setorId: casaOrigem.setorId })
    const conta = sqlite.prepare('SELECT conta_acesso_id FROM acessos_conta LIMIT 1').get() as any
    sqlite.prepare('UPDATE acessos_conta SET ativo = 0 WHERE conta_acesso_id = ?').run(conta.conta_acesso_id)
    sqlite.prepare(
      "INSERT INTO acessos_conta (id, conta_acesso_id, perfil_codigo, escopo_tipo, escopo_id) VALUES (?, ?, 'GESTOR_AGENDA', 'CASA', ?)"
    ).run(crypto.randomUUID(), conta.conta_acesso_id, casaA)
    const delegadoId = crypto.randomUUID()
    await db.insert(membros).values({ id: delegadoId, nome: 'Outro organizador', casaId: casaB, ativo: true })
    const criado = await req('/api/v1/series-recorrencia', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, casaId: casaA })
    })
    expect(criado.status).toBe(201)
    const serie = await criado.json()
    const tentativa = await req(`/api/v1/series-recorrencia/${serie.serie.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateMode: 'ALL',
        changes: { casaId: casaB, organizadorMembroId: delegadoId },
      })
    })
    expect(tentativa.status).toBe(403)
    expect(await tentativa.json()).toMatchObject({ code: 'ORGANIZADOR_DELEGACAO_NEGADA' })
    const persistida = await db.select().from(seriesRecorrencia).where(eq(seriesRecorrencia.id, serie.serie.id)).get()
    expect(persistida.casaId).toBe(casaA)
    expect(persistida.organizadorMembroId).toBe(membro.id)
  })

  it('258: gestor MASTER pode indicar organizador delegado em série', async () => {
    const regId = await createRegional()
    const membro = await db.select({ id: membros.id, casaId: membros.casaId }).from(membros).get()
    const delegadoId = crypto.randomUUID()
    await db.insert(membros).values({ id: delegadoId, nome: 'Delegado', casaId: membro.casaId, ativo: true })
    const response = await req('/api/v1/series-recorrencia', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, regionalId: regId, organizadorMembroId: delegadoId })
    })
    expect(response.status).toBe(201)
    expect((await response.json()).serie.organizadorMembroId).toBe(delegadoId)
  })

  it('1. criar série diária', async () => {
    const regionalId = await createRegional()
    const res = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, regionalId })
    })
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json.generatedOccurrences).toBe(5) // 1 to 5 inclusive

    const audit = sqlite.prepare(
      "SELECT acao, recurso_tipo FROM auditoria_logs WHERE recurso_id = ?"
    ).get(json.serie.id) as any
    expect(audit.acao).toBe('SERIE_RECORRENCIA_CRIADA')
    expect(audit.recurso_tipo).toBe('SERIE_RECORRENCIA')
  })

  it('2. criar série semanal', async () => {
    const regionalId = await createRegional()
    const res = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...basePayload,
        frequencia: 'SEMANAL',
        dataInicio: formatarData(dataInicioSemanal),
        diaSemana: 2,
        dataFim: formatarData(dataFimSemanal),
        regionalId
      })
    })
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json.generatedOccurrences).toBe(5) // Dias 1, 8, 15, 22, 29
  })

  it('3. criar série quinzenal', async () => {
    const regionalId = await createRegional()
    const res = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...basePayload,
        frequencia: 'QUINZENAL',
        diaSemana: 2,
        dataInicio: formatarData(dataInicioSemanal),
        dataFim: formatarData(dataFimSemanal),
        regionalId
      })
    })
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json.generatedOccurrences).toBe(3) // Dias 1, 15, 29
  })

  it('4. criar mensal por dia fixo', async () => {
    const regionalId = await createRegional()
    const res = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...basePayload,
        frequencia: 'MENSAL_DIA_FIXO',
        diaMes: 15,
        dataInicio: formatarData(dataInicioMensal),
        dataFim: formatarData(dataFimMensal),
        regionalId
      })
    })
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json.generatedOccurrences).toBe(3) // Set 15, Out 15, Nov 15
  })

  it('5. criar mensal por posição na semana', async () => {
    const regionalId = await createRegional()
    const res = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...basePayload,
        frequencia: 'MENSAL_POSICAO_SEMANA',
        diaSemana: 0, // Domingo
        posicaoSemanaMes: 1, // Primeiro
        dataInicio: formatarData(dataInicioMensal),
        dataFim: formatarData(dataFimMensal),
        regionalId
      })
    })
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json.generatedOccurrences).toBe(3) // 1st sunday of Sept, Oct, Nov
  })

  it('5.1 rejeitar intervalo diferente de 1', async () => {
    const regionalId = await createRegional()
    const res = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, regionalId, intervalo: 2 })
    })
    expect(res.status).toBe(400)
  })

  it('5.2 rejeitar série com > 400 ocorrências sem persistir nada', async () => {
    const regionalId = await createRegional()
    const oldCountSeries = db.select().from(seriesRecorrencia).all().length
    const oldCountEvents = db.select().from(eventos).all().length

    const res = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ 
        ...basePayload, 
        regionalId, 
        dataInicio: '2026-01-01', 
        dataFim: '2028-01-01' // 2 anos diarios > 700 dias > 400 
      })
    })
    
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error).toMatch(/400 ocorrências/)
    
    const newCountSeries = db.select().from(seriesRecorrencia).all().length
    const newCountEvents = db.select().from(eventos).all().length
    expect(newCountSeries).toBe(oldCountSeries)
    expect(newCountEvents).toBe(oldCountEvents)
  })


  it('rejeita horário local inexistente na transição histórica de verão sem persistir dados', async () => {
    const regionalId = await createRegional()
    const totalSeries = db.select().from(seriesRecorrencia).all().length
    const totalEventos = db.select().from(eventos).all().length
    const res = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...basePayload, regionalId, dataInicio: '2018-11-04', dataFim: '2018-11-04',
        horarioInicio: '00:30', horarioFim: '02:00'
      })
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Horário local inexistente ou ambíguo em America/Sao_Paulo. Ajuste a data ou o horário da reunião.' })
    expect(db.select().from(seriesRecorrencia).all()).toHaveLength(totalSeries)
    expect(db.select().from(eventos).all()).toHaveLength(totalEventos)
  })

  it('6. rejeitar série sem data final', async () => {
    const regionalId = await createRegional()
    const payload = { ...basePayload, regionalId }
    delete (payload as any).dataFim
    const res = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
    expect(res.status).toBe(400)
  })

  it('7. rejeitar data final anterior à inicial', async () => {
    const regionalId = await createRegional()
    const res = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...basePayload,
        dataInicio: formatarData(dataInicioSerie),
        dataFim: formatarData(adicionarDias(dataInicioSerie, -1)),
        regionalId
      })
    })
    expect(res.status).toBe(400)
  })

  it('8. materializar número correto de ocorrências', async () => {
    const regionalId = await createRegional()
    const res = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, regionalId, dataFim: formatarData(adicionarDias(dataInicioSerie, 9)) }) // 1 to 10
    })
    const json = await res.json()
    expect(json.generatedOccurrences).toBe(10)
    const evs = db.select().from(eventos).all()
    expect(evs.length).toBe(10)
  })

  it('9. ocorrências com IDs próprios', async () => {
    const regionalId = await createRegional()
    await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, regionalId }) // 5 
    })
    const evs = db.select().from(eventos).all()
    const ids = new Set(evs.map((e: any) => e.id))
    expect(ids.size).toBe(5)
  })

  it('10. ocorrências vinculadas à série', async () => {
    const regionalId = await createRegional()
    const res = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, regionalId })
    })
    const json = await res.json()
    const serieId = json.serie.id
    const evs = db.select().from(eventos).all()
    evs.forEach((e: any) => {
      expect(e.serieRecorrenciaId).toBe(serieId)
    })
  })

  it('11 e 12. timezone IANA America/Sao_Paulo nativo', async () => {
    const dIso = createUtcDateFromSaoPaulo('2026-09-01', '09:00')
    // A implementação nativa deve produzir 2026-09-01T12:00:00.000Z para SP sem horário de verão (2026)
    expect(dIso.includes('T12:00:00.000')).toBe(true)
    const local = getLocalDateFromUtc(dIso)
    expect(local).toBe('2026-09-01')
  })

  it('13. cada ocorrência mantém exatamente um escopo', async () => {
    const regionalId = await createRegional()
    await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, regionalId })
    })
    // Se passou é porque não quebrou a constraint do D1
    const evs = db.select().from(eventos).all()
    expect(evs[0].regionalId).toBe(regionalId)
    expect(evs[0].setorId).toBe(null)
  })

  it('14. evento não recorrente continua válido com serie_recorrencia_id null', async () => {
    const regionalId = await createRegional()
    const res = await req('/api/v1/eventos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        titulo: 'Avulso',
        modalidade: 'ONLINE',
        urlOnline: 'https://x.com',
        inicioEm: '2026-09-01T10:00:00Z',
        fimEm: '2026-09-01T12:00:00Z',
        regionalId
      })
    })
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json.serieRecorrenciaId).toBeNull()
  })

  it('15. inativar uma ocorrência não inativa as demais', async () => {
    const regionalId = await createRegional()
    await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, regionalId }) // 5
    })
    const evs = db.select().from(eventos).all()
    const firstEvId = evs[0].id

    // Rota de evento normal atualizando pra ativo = false (SOMENTE ESTA)
    await req(`/api/v1/eventos/${firstEvId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ativo: false })
    })

    const updatedEvs = db.select().from(eventos).all()
    const ev = updatedEvs.find((e: any) => e.id === firstEvId)
    const others = updatedEvs.filter((e: any) => e.id !== firstEvId)
    
    expect(ev.ativo).toBe(false)
    expect(ev.recorrenciaExcecao).toBe(true)
    expect(others.every((o: any) => o.ativo === true)).toBe(true)
  })

  it('16, 17, 18. alterar ALL (não apaga, preserva exceção, evita duplicação)', async () => {
    const regionalId = await createRegional()
    const postRes = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, regionalId, dataInicio: '2099-09-01', dataFim: '2099-09-05' })
    })
    const serieId = (await postRes.json()).serie.id
    const evs = db.select().from(eventos).all()
    
    // SOMENTE ESTA -> via eventos PATCH, o que torna ela uma exceção
    const targetEv = evs[2] // dia 3
    await req(`/api/v1/eventos/${targetEv.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ titulo: 'Exceção' })
    })

    // TODA A SERIE -> via series PATCH, altera a série inteira (menos a exceção)
    const patchRes = await req(`/api/v1/series-recorrencia/${serieId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateMode: 'ALL',
        changes: { titulo: 'Novo ALL', ativo: true } 
      })
    })
    expect(patchRes.status).toBe(200)

    const updatedEvs = db.select().from(eventos).all()
    
    // Quantidade total de registros não diminui, aumenta! 
    // Tinhamos 5. 1 virou exceção. 4 normais (dias 1,2,4,5).
    // O ALL inativou (ativo=false) os 4 normais e criou 4 novos normais. 
    // Total no banco = 9 eventos agora (4 inativos + 4 ativos normais + 1 exceção).
    expect(updatedEvs.length).toBe(9)
    
    const excecao = updatedEvs.find((e: any) => e.id === targetEv.id)
    expect(excecao.titulo).toBe('Exceção')
    expect(excecao.ativo).toBe(true)
    
    const novosAtivos = updatedEvs.filter((e: any) => e.serieRecorrenciaId === serieId && e.ativo && !e.recorrenciaExcecao)
    expect(novosAtivos.length).toBe(4)
    expect(novosAtivos[0].titulo).toBe('Novo ALL')
    
    // Nenhuma ocorrência é apagada fisicamente
    const velhosInativos = updatedEvs.filter((e: any) => e.serieRecorrenciaId === serieId && !e.ativo && !e.recorrenciaExcecao)
    expect(velhosInativos.length).toBe(4)
    
    // Duplicação de slot lógico não pode acontecer (o dia da exceção não deve ter um "Novo ALL" ativo)
    const dia3HasNovoAll = novosAtivos.some((e: any) => e.inicioEm === targetEv.inicioEm)
    expect(dia3HasNovoAll).toBe(false)
  })

  it('19. ESTA E AS PRÓXIMAS divide a série corretamente e não apaga fisicamente', async () => {
    const regionalId = await createRegional()
    const postRes = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, regionalId, dataInicio: '2099-09-01', dataFim: '2099-09-10' })
    })
    const serieId = (await postRes.json()).serie.id
    
    const evs = db.select().from(eventos).all()
    const evTarget = evs.find((e: any) => e.inicioEm.includes('2099-09-06')) // Ocorrência do dia 06
    
    const patchRes = await req(`/api/v1/series-recorrencia/${serieId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateMode: 'THIS_AND_FUTURE',
        fromEventId: evTarget.id,
        changes: { titulo: 'Novo Título Futuro' }
      })
    })
    expect(patchRes.status).toBe(200)
    
    const json = await patchRes.json()
    const newSerieId = json.novaSerieId
    
    const series = db.select().from(seriesRecorrencia).all()
    expect(series.length).toBe(2)
    
    const allEvs = db.select().from(eventos).all()
    const oldEvs = allEvs.filter((e: any) => e.serieRecorrenciaId === serieId)
    const newEvs = allEvs.filter((e: any) => e.serieRecorrenciaId === newSerieId)
    
    // Dia 1 a 5 devem estar na velha
    expect(oldEvs.filter((e:any) => e.ativo).length).toBe(5)
    // Ocorrências normais do futuro (dia 6 a 10) que estavam na velha foram inativadas, e 5 novas ativas criadas
    const novasAtivas = newEvs.filter((e:any) => e.ativo)
    expect(novasAtivas.length).toBe(5)
    expect(novasAtivas[0].titulo).toBe('Novo Título Futuro')
    const velhasInativas = oldEvs.filter((e:any) => !e.ativo)
    expect(velhasInativas.length).toBe(5) // não apagou fisicamente
  })

  it('19.1 THIS_AND_FUTURE rejeita ocorrência pivô já encerrada', async () => {
    const regionalId = await createRegional()
    const postRes = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...basePayload,
        regionalId,
        dataInicio: '2020-09-01',
        dataFim: '2020-09-03',
      })
    })
    const { serie } = await postRes.json()
    const ocorrencias = db.select().from(eventos)
      .where(eq(eventos.serieRecorrenciaId, serie.id))
      .all()
    const pivot = ocorrencias[1]

    const res = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateMode: 'THIS_AND_FUTURE',
        fromEventId: pivot.id,
        changes: { titulo: 'Não deve reescrever histórico' }
      })
    })

    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'EVENTO_PASSADO_IMUTAVEL' })

    const persistidas = db.select().from(eventos)
      .where(eq(eventos.serieRecorrenciaId, serie.id))
      .all()
    expect(persistidas.every((item: any) => item.ativo)).toBe(true)
    expect(db.select().from(seriesRecorrencia).all()).toHaveLength(1)
  })

  describe('Regressivos THIS (via /api/v1/series-recorrencia)', () => {
    let regionalId: string
    let serieId: string
    let evId: string

    beforeEach(async () => {
      regionalId = await createRegional()
      const postRes = await req('/api/v1/series-recorrencia', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...basePayload, regionalId, dataInicio: '2099-09-01', dataFim: '2099-09-01' })
      })
      const json = await postRes.json()
      serieId = json.serie.id
      const evs = db.select().from(eventos).where(eq(eventos.serieRecorrenciaId, serieId)).all()
      evId = evs[0].id
    })

    it('20. THIS: alteração válida', async () => {
      const res = await req(`/api/v1/series-recorrencia/${serieId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ updateMode: 'THIS', fromEventId: evId, changes: { titulo: 'Novo Titulo Unico' } })
      })
      expect(res.status).toBe(200)
    })

    it('21. THIS: fim <= início falha', async () => {
      const res = await req(`/api/v1/series-recorrencia/${serieId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ updateMode: 'THIS', fromEventId: evId, changes: { fimEm: '2099-09-01T08:00:00Z' } })
      })
      expect(res.status).toBe(400)
    })

    it('22. THIS: segundo escopo falha', async () => {
      const adminId = crypto.randomUUID()
      await db.insert(administracoes).values({ id: adminId, nome: 'Adm', regionalId }).run()

      const res = await req(`/api/v1/series-recorrencia/${serieId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ updateMode: 'THIS', fromEventId: evId, changes: { administracaoId: adminId } })
      })
      expect(res.status).toBe(400) // Regra do Zod do EventoCreate veta dois escopos
    })

    it('22.1 THIS: ocorrência encerrada é imutável', async () => {
      const passadoId = crypto.randomUUID()
      await db.insert(eventos).values({
        id: passadoId,
        titulo: 'Ocorrência histórica',
        modalidade: 'ONLINE',
        inicioEm: '2020-01-01T10:00:00.000Z',
        fimEm: '2020-01-01T11:00:00.000Z',
        urlOnline: 'https://meet.google.com/historico',
        regionalId,
        serieRecorrenciaId: serieId,
        ativo: true,
      })

      const res = await req(`/api/v1/series-recorrencia/${serieId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          updateMode: 'THIS',
          fromEventId: passadoId,
          changes: { titulo: 'Não deve alterar' },
        }),
      })

      expect(res.status).toBe(409)
      expect(await res.json()).toMatchObject({ code: 'EVENTO_PASSADO_IMUTAVEL' })
    })

    it('23. THIS: ONLINE com local falha', async () => {
      const localId = crypto.randomUUID()
      await db.insert(locais).values({ id: localId, nome: 'L', endereco: 'E', numero: '1', cidade: 'SP', uf: 'SP' }).run()

      const res = await req(`/api/v1/series-recorrencia/${serieId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ updateMode: 'THIS', fromEventId: evId, changes: { localId } })
      })
      expect(res.status).toBe(400)
    })
  })

  it('24. constraint/FK de série validada diretamente no SQLite', () => {
    // A constraint check_serie_escopo_unico foi testada no it('13').
    // Para testar FK:
    expect(() => {
      db.insert(eventos).values({
        id: '123',
        titulo: 'T',
        modalidade: 'ONLINE',
        inicioEm: '2026-09-01T10:00:00Z',
        fimEm: '2026-09-01T11:00:00Z',
        urlOnline: 'https://a.com',
        regionalId: '123', // fk constraint falha pq nao existe regional 123
        serieRecorrenciaId: 'fake' // fk constraint
      }).run()
    }).toThrow(/FOREIGN KEY constraint failed/)
  })
  
  it('24.1 rejeita data inexistente no calendário', async () => {
    const regionalId = await createRegional()
    const res = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...basePayload,
        regionalId,
        dataInicio: '2026-02-30',
        dataFim: '2026-03-05',
      }),
    })

    expect(res.status).toBe(400)
  })

  it('24.2 ALL com ativo=false preserva outras alterações enviadas', async () => {
    const regionalId = await createRegional()
    const createRes = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...basePayload,
        titulo: 'Título Original',
        regionalId,
        dataInicio: '2099-01-01',
        dataFim: '2099-01-03',
      }),
    })
    const { serie } = await createRes.json()

    const patchRes = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateMode: 'ALL',
        changes: { ativo: false, titulo: 'Título Atualizado' },
      }),
    })
    expect(patchRes.status).toBe(200)

    const persistida = db.select().from(seriesRecorrencia)
      .where(eq(seriesRecorrencia.id, serie.id)).get()
    expect(persistida.ativo).toBe(false)
    expect(persistida.titulo).toBe('Título Atualizado')
  })

  it('24.3 ALL não recria o slot original de exceção movida', async () => {
    const regionalId = await createRegional()
    const createRes = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...basePayload,
        regionalId,
        dataInicio: '2099-09-01',
        dataFim: '2099-09-05',
      }),
    })
    const { serie } = await createRes.json()

    const ocorrencias = db.select().from(eventos)
      .where(eq(eventos.serieRecorrenciaId, serie.id)).all()
    const original = ocorrencias[2]
    const slotOriginal = original.inicioEm
    const novoInicio = '2099-09-10T12:00:00.000Z'
    const novoFim = '2099-09-10T13:00:00.000Z'

    const mover = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateMode: 'THIS',
        fromEventId: original.id,
        changes: { inicioEm: novoInicio, fimEm: novoFim },
      }),
    })
    expect(mover.status).toBe(200)

    const movida = db.select().from(eventos).where(eq(eventos.id, original.id)).get()
    expect(movida.recorrenciaExcecao).toBe(true)
    expect(movida.recorrenciaOrigemInicioEm).toBe(slotOriginal)
    expect(movida.inicioEm).toBe(novoInicio)

    const atualizar = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateMode: 'ALL',
        changes: { titulo: 'Série atualizada' },
      }),
    })
    expect(atualizar.status).toBe(200)

    const ativos = db.select().from(eventos)
      .where(eq(eventos.serieRecorrenciaId, serie.id)).all()
      .filter((item: any) => item.ativo)

    expect(ativos.filter((item: any) => item.inicioEm === slotOriginal)).toHaveLength(0)
    expect(ativos.find((item: any) => item.id === original.id)?.inicioEm).toBe(novoInicio)
  })

  it('24.4 dividir na primeira ocorrência inativa a série antiga sem intervalo inválido', async () => {
    const regionalId = await createRegional()
    const createRes = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...basePayload,
        regionalId,
        dataInicio: '2099-10-01',
        dataFim: '2099-10-05',
      }),
    })
    const { serie } = await createRes.json()

    const primeira = db.select().from(eventos)
      .where(eq(eventos.serieRecorrenciaId, serie.id)).all()[0]

    const split = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateMode: 'THIS_AND_FUTURE',
        fromEventId: primeira.id,
        changes: { titulo: 'Nova série desde o início' },
      }),
    })
    expect(split.status).toBe(200)

    const antiga = db.select().from(seriesRecorrencia)
      .where(eq(seriesRecorrencia.id, serie.id)).get()
    expect(antiga.ativo).toBe(false)
    expect(antiga.dataFim >= antiga.dataInicio).toBe(true)
  })


  it('486: ALL de horário atualiza normais e exceção movida sem alterar IDs, data ou convocações', async () => {
    const regionalId = await createRegional()
    const criado = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...basePayload,
        regionalId,
        dataInicio: '2099-09-01',
        dataFim: '2099-09-03',
      }),
    })
    expect(criado.status).toBe(201)
    const { serie } = await criado.json()
    const anteriores = db.select().from(eventos)
      .where(eq(eventos.serieRecorrenciaId, serie.id)).all()
      .sort((a: any, b: any) => a.inicioEm.localeCompare(b.inicioEm))
    const excecaoId = anteriores[1].id
    const dataMovida = '2099-09-10'
    const movida = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateMode: 'THIS',
        fromEventId: excecaoId,
        changes: {
          inicioEm: createUtcDateFromSaoPaulo(dataMovida, '14:00'),
          fimEm: createUtcDateFromSaoPaulo(dataMovida, '15:00'),
        },
      }),
    })
    expect(movida.status).toBe(200)

    const convocatoriaId = crypto.randomUUID()
    await db.insert(convocacoes).values({
      id: convocatoriaId,
      eventoId: anteriores[0].id,
      status: 'PUBLICADA',
      publicadaEm: new Date().toISOString(),
      ativo: true,
    })

    const atualizacao = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateMode: 'ALL',
        changes: { horarioInicio: '11:00', horarioFim: '12:00' },
      }),
    })
    expect(atualizacao.status).toBe(200)
    expect(await atualizacao.json()).toMatchObject({
      ocorrenciasAtualizadas: 3,
      reconfirmacaoSolicitada: true,
    })

    const posteriores = db.select().from(eventos)
      .where(eq(eventos.serieRecorrenciaId, serie.id)).all()
    expect(posteriores).toHaveLength(3)
    expect(posteriores.map((e: any) => e.id).sort())
      .toEqual(anteriores.map((e: any) => e.id).sort())
    expect(posteriores.every((e: any) => e.ativo)).toBe(true)
    for (const evento of posteriores) {
      const dataLocal = evento.id === excecaoId
        ? dataMovida
        : getLocalDateFromUtc(anteriores.find((e: any) => e.id === evento.id).inicioEm)
      expect(evento.inicioEm).toBe(createUtcDateFromSaoPaulo(dataLocal, '11:00'))
      expect(evento.fimEm).toBe(createUtcDateFromSaoPaulo(dataLocal, '12:00'))
      expect(evento.agendaAviso).toContain('11:00')
    }
    expect(posteriores.find((e: any) => e.id === excecaoId).recorrenciaExcecao).toBe(true)
    expect(db.select().from(convocacoes).where(eq(convocacoes.id, convocatoriaId)).get().eventoId)
      .toBe(anteriores[0].id)
    const persistida = db.select().from(seriesRecorrencia).where(eq(seriesRecorrencia.id, serie.id)).get()
    expect(persistida.horarioInicio).toBe('11:00')
    expect(persistida.horarioFim).toBe('12:00')
  })

  it('487: ALL antecipado seguido de THIS_AND_FUTURE não duplica o pivô', async () => {
    const regionalId = await createRegional()
    const criado = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...basePayload,
        regionalId,
        dataInicio: '2099-09-20',
        dataFim: '2099-09-22',
      }),
    })
    expect(criado.status).toBe(201)
    const { serie } = await criado.json()
    const originais = db.select().from(eventos)
      .where(eq(eventos.serieRecorrenciaId, serie.id)).all()
      .sort((a: any, b: any) => a.inicioEm.localeCompare(b.inicioEm))
    const pivôId = originais[1].id

    const antecipar = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateMode: 'ALL',
        changes: { horarioInicio: '08:00', horarioFim: '09:00' },
      }),
    })
    expect(antecipar.status).toBe(200)
    const aposAntecipacao = db.select().from(eventos)
      .where(eq(eventos.serieRecorrenciaId, serie.id)).all()
    for (const evento of aposAntecipacao) {
      expect(evento.recorrenciaExcecao).toBe(false)
      expect(evento.recorrenciaOrigemInicioEm).toBe(evento.inicioEm)
    }

    const dividir = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateMode: 'THIS_AND_FUTURE',
        fromEventId: pivôId,
        changes: { titulo: 'Título após antecipação' },
      }),
    })
    expect(dividir.status).toBe(200)

    const eventosAtivos = db.select().from(eventos).all()
      .filter((evento: any) => evento.ativo)
    const datas = eventosAtivos.map((evento: any) => getLocalDateFromUtc(evento.inicioEm))
    expect(datas.filter((data: string) => data === '2099-09-21')).toHaveLength(1)
    expect(datas.filter((data: string) => data === '2099-09-22')).toHaveLength(1)
    expect(eventosAtivos).toHaveLength(3)
  })

  it('486: ALL de horário não altera ocorrências passadas nem inativas', async () => {
    const regionalId = await createRegional()
    const criado = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...basePayload,
        regionalId,
        dataInicio: '2099-10-01',
        dataFim: '2099-10-03',
      }),
    })
    expect(criado.status).toBe(201)
    const { serie } = await criado.json()
    const anteriores = db.select().from(eventos)
      .where(eq(eventos.serieRecorrenciaId, serie.id)).all()
      .sort((a: any, b: any) => a.inicioEm.localeCompare(b.inicioEm))
    // Simula ocorrência histórica e registro inativo, sem apagar o histórico.
    db.update(eventos)
      .set({
        inicioEm: '2020-10-01T12:00:00.000Z',
        fimEm: '2020-10-01T13:00:00.000Z',
      }).where(eq(eventos.id, anteriores[0].id)).run()
    db.update(eventos).set({ ativo: false }).where(eq(eventos.id, anteriores[1].id)).run()

    const resposta = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateMode: 'ALL',
        changes: { horarioInicio: '13:00', horarioFim: '14:00' },
      }),
    })
    expect(resposta.status).toBe(200)
    expect((await resposta.json()).ocorrenciasAtualizadas).toBe(1)

    const historico = db.select().from(eventos).where(eq(eventos.id, anteriores[0].id)).get()
    const inativo = db.select().from(eventos).where(eq(eventos.id, anteriores[1].id)).get()
    const futuro = db.select().from(eventos).where(eq(eventos.id, anteriores[2].id)).get()
    expect(historico.inicioEm).toBe('2020-10-01T12:00:00.000Z')
    expect(inativo.inicioEm).toBe(anteriores[1].inicioEm)
    expect(futuro.inicioEm).toBe('2099-10-03T16:00:00.000Z')
  })


  it('489: PATCH ALL de horários aceita intervalo legado 2 sem alterar a cadência', async () => {
    const regionalId = await createRegional()
    const criado = await req('/api/v1/series-recorrencia', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, regionalId, dataInicio: '2099-11-01', dataFim: '2099-11-08' }),
    })
    expect(criado.status).toBe(201)
    const { serie } = await criado.json()
    await db.update(seriesRecorrencia).set({ intervalo: 2 }).where(eq(seriesRecorrencia.id, serie.id)).run()
    const resposta = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updateMode: 'ALL', changes: { horarioInicio: '11:00', horarioFim: '12:00' } }),
    })
    expect(resposta.status).toBe(200)
    expect(db.select().from(seriesRecorrencia).where(eq(seriesRecorrencia.id, serie.id)).get().intervalo).toBe(2)
  })

  it('487: autor da própria Casa mantém direito de mudar horário de ocorrências da mesma Casa', async () => {
    const casa = await db.select().from(casas).get()
    const criado = await req('/api/v1/series-recorrencia', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, casaId: casa.id, dataInicio: '2099-12-01', dataFim: '2099-12-02' }),
    })
    expect(criado.status).toBe(201)
    const { serie } = await criado.json()
    const conta = sqlite.prepare('SELECT conta_acesso_id FROM acessos_conta WHERE ativo=1 LIMIT 1').get() as any
    sqlite.prepare('UPDATE acessos_conta SET ativo = 0 WHERE conta_acesso_id = ?').run(conta.conta_acesso_id)
    sqlite.prepare("INSERT INTO acessos_conta (id, conta_acesso_id, perfil_codigo, escopo_tipo, escopo_id) VALUES (?, ?, 'USUARIO_COMUM', 'CASA', ?)")
      .run(crypto.randomUUID(), conta.conta_acesso_id, casa.id)
    const resposta = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updateMode: 'ALL', changes: { horarioInicio: '11:00', horarioFim: '12:00' } }),
    })
    expect(resposta.status).toBe(200)
  })

  it('487: ALL de horário não atravessa exceção transferida a Casa sem autorização', async () => {
    const casaA = await db.select().from(casas).get()
    const casaBId = crypto.randomUUID()
    await db.insert(casas).values({ id: casaBId, nome: 'Casa B', setorId: casaA.setorId })
    const criado = await req('/api/v1/series-recorrencia', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, casaId: casaA.id, dataInicio: '2099-11-01', dataFim: '2099-11-03' }),
    })
    expect(criado.status).toBe(201)
    const { serie } = await criado.json()
    const origem = db.select().from(eventos).where(eq(eventos.serieRecorrenciaId, serie.id)).all()
    await db.update(eventos).set({ casaId: casaBId, recorrenciaExcecao: true }).where(eq(eventos.id, origem[1].id)).run()
    const conta = sqlite.prepare('SELECT conta_acesso_id FROM acessos_conta WHERE ativo = 1 LIMIT 1').get() as any
    sqlite.prepare('UPDATE acessos_conta SET ativo = 0 WHERE conta_acesso_id = ?').run(conta.conta_acesso_id)
    sqlite.prepare("INSERT INTO acessos_conta (id, conta_acesso_id, perfil_codigo, escopo_tipo, escopo_id) VALUES (?, ?, 'GESTOR_AGENDA', 'CASA', ?)")
      .run(crypto.randomUUID(), conta.conta_acesso_id, casaA.id)
    const resposta = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updateMode: 'ALL', changes: { horarioInicio: '11:00', horarioFim: '12:00' } }),
    })
    expect(resposta.status).toBe(403)
    const apos = db.select().from(eventos).where(eq(eventos.serieRecorrenciaId, serie.id)).all()
    expect(apos.map((e: any) => e.inicioEm)).toEqual(origem.map((e: any) => e.inicioEm))
    expect(db.select().from(seriesRecorrencia).where(eq(seriesRecorrencia.id, serie.id)).get().horarioInicio).toBe('09:00')
  })

  it('487: ALL falha fechado quando THIS move ocorrência entre leitura e batch', async () => {
    const regionalId = await createRegional()
    const criado = await req('/api/v1/series-recorrencia', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, regionalId, dataInicio: '2099-11-01', dataFim: '2099-11-03' }),
    })
    expect(criado.status).toBe(201)
    const { serie } = await criado.json()
    const alvo = db.select().from(eventos).where(eq(eventos.serieRecorrenciaId, serie.id)).all()[1]
    const novoInicio = '2099-11-10T17:00:00.000Z'
    const novoFim = '2099-11-10T18:00:00.000Z'
    const transactionOriginal = db.transaction.bind(db)
    let injetado = false
    db.transaction = (callback: any) => {
      if (!injetado) {
        injetado = true
        sqlite.prepare('UPDATE eventos SET inicio_em=?, fim_em=?, updated_at=? WHERE id=?')
          .run(novoInicio, novoFim, '2099-10-10T00:00:00.000Z', alvo.id)
      }
      return transactionOriginal(callback)
    }
    const resposta = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updateMode: 'ALL', changes: { horarioInicio: '11:00', horarioFim: '12:00' } }),
    })
    expect(resposta.status).toBe(409)
    expect((await resposta.json()).code).toBe('SERIE_CONCORRENTE')
    const apos = db.select().from(eventos).where(eq(eventos.id, alvo.id)).get()
    expect(apos.inicioEm).toBe(novoInicio)
    expect(apos.fimEm).toBe(novoFim)
    expect(db.select().from(seriesRecorrencia).where(eq(seriesRecorrencia.id, serie.id)).get().horarioInicio).toBe('09:00')
  })

  it('501: ALL rejeita regra de série alterada após leitura sem gravar ocorrências ou auditoria', async () => {
    const regionalId = await createRegional()
    const criado = await req('/api/v1/series-recorrencia', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, regionalId, dataInicio: '2099-11-11', dataFim: '2099-11-12' }),
    })
    expect(criado.status).toBe(201)
    const { serie } = await criado.json()
    const originais = db.select().from(eventos).where(eq(eventos.serieRecorrenciaId, serie.id)).all()
    const originalTransaction = db.transaction.bind(db)
    let intercalou = false
    db.transaction = (callback: any) => {
      if (!intercalou) {
        intercalou = true
        // Uma operação B altera a regra após A ler existingSerie; o batch
        // de A precisa recusar inclusive quando as ocorrências não mudaram.
        sqlite.prepare('UPDATE series_recorrencia SET horario_fim = ?, updated_at = ? WHERE id = ?')
          .run('12:00', '2099-11-10T00:00:00.000Z', serie.id)
      }
      return originalTransaction(callback)
    }
    const resposta = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updateMode: 'ALL', changes: { horarioInicio: '08:00' } }),
    })
    expect(resposta.status).toBe(409)
    expect(await resposta.json()).toMatchObject({ code: 'SERIE_CONCORRENTE' })
    const serieApos = db.select().from(seriesRecorrencia).where(eq(seriesRecorrencia.id, serie.id)).get()
    expect(serieApos.horarioInicio).toBe(basePayload.horarioInicio)
    expect(serieApos.horarioFim).toBe('12:00')
    const eventosApos = db.select().from(eventos).where(eq(eventos.serieRecorrenciaId, serie.id)).all()
    expect(eventosApos).toEqual(originais)
  })

  it('487: ALL de horário repetido é idempotente e não renova avisos', async () => {
    const regionalId = await createRegional()
    const criado = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, regionalId, dataInicio: '2099-11-01', dataFim: '2099-11-02' }),
    })
    const { serie } = await criado.json()
    const payload = {
      updateMode: 'ALL',
      changes: { horarioInicio: '11:00', horarioFim: '12:00' },
    }
    const primeiro = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    expect(primeiro.status).toBe(200)
    expect((await primeiro.json()).ocorrenciasAtualizadas).toBe(2)
    const antes = db.select().from(eventos).where(eq(eventos.serieRecorrenciaId, serie.id)).all()
      .map((evento: any) => ({ id: evento.id, revisao: evento.agendaRevisao, aviso: evento.agendaAviso }))

    const segundo = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    expect(segundo.status).toBe(200)
    expect(await segundo.json()).toMatchObject({
      ocorrenciasAtualizadas: 0,
      reconfirmacaoSolicitada: false,
    })
    const depois = db.select().from(eventos).where(eq(eventos.serieRecorrenciaId, serie.id)).all()
      .map((evento: any) => ({ id: evento.id, revisao: evento.agendaRevisao, aviso: evento.agendaAviso }))
    expect(depois).toEqual(antes)
  })

  it('487: ALL com horário final inválido retorna 400 e preserva série e eventos', async () => {
    const regionalId = await createRegional()
    const criado = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, regionalId, dataInicio: '2099-11-04', dataFim: '2099-11-05' }),
    })
    const { serie } = await criado.json()
    const antes = db.select().from(eventos).where(eq(eventos.serieRecorrenciaId, serie.id)).all()
    const resposta = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updateMode: 'ALL', changes: { horarioInicio: '15:00', horarioFim: '14:00' } }),
    })
    expect(resposta.status).toBe(400)
    const depois = db.select().from(eventos).where(eq(eventos.serieRecorrenciaId, serie.id)).all()
    expect(depois).toEqual(antes)
    expect(db.select().from(seriesRecorrencia).where(eq(seriesRecorrencia.id, serie.id)).get().horarioInicio)
      .toBe(basePayload.horarioInicio)
  })

  it('487: ALL não move reunião ainda futura para início já passado', async () => {
    const regionalId = await createRegional()
    const criado = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, regionalId, dataInicio: '2099-11-06', dataFim: '2099-11-07' }),
    })
    const { serie } = await criado.json()
    const futuro = db.select().from(eventos).where(eq(eventos.serieRecorrenciaId, serie.id)).all()[0]
    const dataLocal = getLocalDateFromUtc(new Date().toISOString())
    // Hora local atual simulada: 12h de hoje, sem depender do relógio do CI.
    const agoraFixo = createUtcDateFromSaoPaulo(dataLocal, '12:00')
    const inicioOriginal = createUtcDateFromSaoPaulo(dataLocal, '18:00')
    const fimOriginal = createUtcDateFromSaoPaulo(dataLocal, '19:00')
    db.update(eventos).set({
      inicioEm: inicioOriginal,
      fimEm: fimOriginal,
      recorrenciaOrigemInicioEm: inicioOriginal,
    }).where(eq(eventos.id, futuro.id)).run()
    const antes = db.select().from(eventos).where(eq(eventos.serieRecorrenciaId, serie.id)).all()
    // Controla apenas o relógio usado pelo handler, preservando o restante do fixture.
    vi.useFakeTimers()
    vi.setSystemTime(new Date(agoraFixo))
    try {
      const resposta = await req(`/api/v1/series-recorrencia/${serie.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ updateMode: 'ALL', changes: { horarioInicio: '08:00', horarioFim: '09:00' } }),
      })
      expect(resposta.status).toBe(409)
      expect(await resposta.json()).toMatchObject({ code: 'HORARIO_REAGENDADO_PASSADO' })
      expect(db.select().from(eventos).where(eq(eventos.serieRecorrenciaId, serie.id)).all()).toEqual(antes)
      expect(db.select().from(seriesRecorrencia).where(eq(seriesRecorrencia.id, serie.id)).get().horarioInicio)
        .toBe(basePayload.horarioInicio)
    } finally {
      vi.useRealTimers()
    }
  })

  it('487: ator sem acesso ao escopo não altera horário da série', async () => {
    const regionalId = await createRegional()
    const criado = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, regionalId, dataInicio: '2099-11-08', dataFim: '2099-11-09' }),
    })
    const { serie } = await criado.json()
    const anteriores = db.select().from(eventos).where(eq(eventos.serieRecorrenciaId, serie.id)).all()
    const outroId = crypto.randomUUID()
    const casaBase = db.select().from(casas).get()
    const casaOutroId = crypto.randomUUID()
    await db.insert(casas).values({ id: casaOutroId, nome: 'Casa sem escopo', setorId: casaBase.setorId })
    await db.insert(membros).values({ id: outroId, nome: 'Visitante sem escopo', casaId: casaOutroId, ativo: true, autenticacaoAtiva: true })
    const outroToken = crypto.randomUUID()
    await db.insert(sessoes).values({
      id: crypto.randomUUID(),
      membroId: outroId,
      tokenHash: await hashToken(outroToken),
      expiraEm: new Date(Date.now() + 86400000).toISOString(),
      createdAt: new Date().toISOString(),
    })
    const resposta = await app.request(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${outroToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ updateMode: 'ALL', changes: { horarioInicio: '12:00', horarioFim: '13:00' } }),
    })
    expect(resposta.status).toBe(403)
    expect(db.select().from(eventos).where(eq(eventos.serieRecorrenciaId, serie.id)).all()).toEqual(anteriores)
  })

  it('24.5 ALL rejeita regeneração quando ocorrência futura possui convocação ativa', async () => {
    const regionalId = await createRegional()
    const createRes = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...basePayload,
        titulo: 'Série com convocação',
        regionalId,
        dataInicio: '2099-11-01',
        dataFim: '2099-11-03',
      }),
    })
    expect(createRes.status).toBe(201)
    const { serie } = await createRes.json()

    const original = db.select().from(eventos)
      .where(eq(eventos.serieRecorrenciaId, serie.id))
      .all()[0]

    await db.insert(convocacoes).values({
      id: crypto.randomUUID(),
      eventoId: original.id,
      status: 'PUBLICADA',
      publicadaEm: new Date().toISOString(),
      ativo: true,
    })

    const atualizar = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateMode: 'ALL',
        changes: { titulo: 'Não deve regenerar' },
      }),
    })

    expect(atualizar.status).toBe(409)
    expect(await atualizar.json()).toMatchObject({ code: 'SERIE_COM_CONVOCACAO' })

    const persistido = db.select().from(eventos).where(eq(eventos.id, original.id)).get()
    expect(persistido.ativo).toBe(true)
    expect(persistido.titulo).toBe(original.titulo)
  })

  it('24.5a ALL altera Local sem regenerar ocorrência com convocação PUBLICADA', async () => {
    const regionalId = await createRegional()
    const localAnteriorId = crypto.randomUUID()
    const localNovoId = crypto.randomUUID()

    await db.insert(locais).values({
      id: localAnteriorId,
      nome: 'Local Anterior',
      endereco: 'Rua A',
      numero: '10',
      cidade: 'São Paulo',
      uf: 'SP',
      ativo: true,
    }).run()
    await db.insert(locais).values({
      id: localNovoId,
      nome: 'Local Novo',
      endereco: 'Rua B',
      numero: '20',
      cidade: 'São Paulo',
      uf: 'SP',
      ativo: true,
    }).run()

    const createRes = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...basePayload,
        titulo: 'Série operacional',
        modalidade: 'PRESENCIAL',
        urlOnline: null,
        localId: localAnteriorId,
        regionalId,
        dataInicio: '2099-12-01',
        dataFim: '2099-12-03',
      }),
    })
    expect(createRes.status).toBe(201)
    const { serie } = await createRes.json()

    const antes = db.select().from(eventos)
      .where(eq(eventos.serieRecorrenciaId, serie.id))
      .all()
    const idsAntes = antes.map((item: any) => item.id).sort()
    const original = antes[0]

    await db.insert(convocacoes).values({
      id: crypto.randomUUID(),
      eventoId: original.id,
      status: 'PUBLICADA',
      publicadaEm: new Date().toISOString(),
      ativo: true,
    })

    const atualizar = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateMode: 'ALL',
        changes: { localId: localNovoId },
      }),
    })

    expect(atualizar.status).toBe(200)
    expect(await atualizar.json()).toMatchObject({ reconfirmacaoSolicitada: true })

    const depois = db.select().from(eventos)
      .where(eq(eventos.serieRecorrenciaId, serie.id))
      .all()
    expect(depois.map((item: any) => item.id).sort()).toEqual(idsAntes)
    expect(depois.filter((item: any) => item.ativo)).toHaveLength(3)

    const persistido = depois.find((item: any) => item.id === original.id)
    expect(persistido.localId).toBe(localNovoId)
    expect(persistido.agendaAviso).toContain('Local Anterior')
    expect(persistido.agendaAviso).toContain('Local Novo')

    const convocacaoPersistida = db.select().from(convocacoes)
      .where(eq(convocacoes.eventoId, original.id))
      .get()
    expect(convocacaoPersistida.status).toBe('PUBLICADA')
  })

  it('24.5b THIS_AND_FUTURE altera Local sem recriar eventos com convocação PUBLICADA', async () => {
    const regionalId = await createRegional()
    const localAnteriorId = crypto.randomUUID()
    const localNovoId = crypto.randomUUID()

    await db.insert(locais).values({
      id: localAnteriorId,
      nome: 'Local TF Anterior',
      endereco: 'Rua A',
      numero: '10',
      cidade: 'São Paulo',
      uf: 'SP',
      ativo: true,
    }).run()
    await db.insert(locais).values({
      id: localNovoId,
      nome: 'Local TF Novo',
      endereco: 'Rua B',
      numero: '20',
      cidade: 'São Paulo',
      uf: 'SP',
      ativo: true,
    }).run()

    const createRes = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...basePayload,
        titulo: 'Série este e próximos',
        modalidade: 'PRESENCIAL',
        urlOnline: null,
        localId: localAnteriorId,
        regionalId,
        dataInicio: '2099-12-10',
        dataFim: '2099-12-14',
      }),
    })
    expect(createRes.status).toBe(201)
    const { serie } = await createRes.json()

    const antes = db.select().from(eventos)
      .where(eq(eventos.serieRecorrenciaId, serie.id))
      .all()
    const pivot = antes[2]
    const idsFuturos = antes
      .filter((item: any) => item.inicioEm >= pivot.inicioEm)
      .map((item: any) => item.id)
      .sort()

    await db.insert(convocacoes).values({
      id: crypto.randomUUID(),
      eventoId: pivot.id,
      status: 'PUBLICADA',
      publicadaEm: new Date().toISOString(),
      ativo: true,
    })

    const atualizar = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateMode: 'THIS_AND_FUTURE',
        fromEventId: pivot.id,
        changes: { localId: localNovoId },
      }),
    })

    expect(atualizar.status).toBe(200)
    const resposta = await atualizar.json()
    expect(resposta).toMatchObject({ reconfirmacaoSolicitada: true })
    expect(resposta.novaSerieId).toBeTruthy()

    const futurosDepois = db.select().from(eventos)
      .where(eq(eventos.serieRecorrenciaId, resposta.novaSerieId))
      .all()
      .filter((item: any) => item.ativo)

    expect(futurosDepois.map((item: any) => item.id).sort()).toEqual(idsFuturos)
    expect(futurosDepois.every((item: any) => item.localId === localNovoId)).toBe(true)
    expect(futurosDepois.every((item: any) => item.agendaAviso?.includes('Local TF Novo'))).toBe(true)

    const convocacaoPersistida = db.select().from(convocacoes)
      .where(eq(convocacoes.eventoId, pivot.id))
      .get()
    expect(convocacaoPersistida).toMatchObject({ status: 'PUBLICADA', ativo: true })
  })

  it('24.5b.1 THIS_AND_FUTURE operacional preserva intervalo legado diferente de 1', async () => {
    const regionalId = await createRegional()
    const localAnteriorId = crypto.randomUUID()
    const localNovoId = crypto.randomUUID()

    await db.insert(locais).values({
      id: localAnteriorId,
      nome: 'Local Legado Anterior',
      endereco: 'Rua A',
      numero: '10',
      cidade: 'São Paulo',
      uf: 'SP',
      ativo: true,
    }).run()
    await db.insert(locais).values({
      id: localNovoId,
      nome: 'Local Legado Novo',
      endereco: 'Rua B',
      numero: '20',
      cidade: 'São Paulo',
      uf: 'SP',
      ativo: true,
    }).run()

    const createRes = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...basePayload,
        titulo: 'Série legado operacional',
        modalidade: 'PRESENCIAL',
        urlOnline: null,
        localId: localAnteriorId,
        regionalId,
        dataInicio: '2099-12-15',
        dataFim: '2099-12-19',
      }),
    })
    expect(createRes.status).toBe(201)
    const { serie } = await createRes.json()

    // Simula série histórica criada antes do contrato atual intervalo=1.
    await db.update(seriesRecorrencia)
      .set({ intervalo: 2 })
      .where(eq(seriesRecorrencia.id, serie.id))
      .run()

    const antes = db.select().from(eventos)
      .where(eq(eventos.serieRecorrenciaId, serie.id))
      .all()
    const pivot = antes[1]

    await db.insert(convocacoes).values({
      id: crypto.randomUUID(),
      eventoId: pivot.id,
      status: 'PUBLICADA',
      publicadaEm: new Date().toISOString(),
      ativo: true,
    })

    const atualizar = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateMode: 'THIS_AND_FUTURE',
        fromEventId: pivot.id,
        changes: { localId: localNovoId },
      }),
    })

    expect(atualizar.status).toBe(200)
    const resposta = await atualizar.json()
    expect(resposta).toMatchObject({ reconfirmacaoSolicitada: true })
    expect(resposta.novaSerieId).toBeTruthy()

    const novaSerie = db.select().from(seriesRecorrencia)
      .where(eq(seriesRecorrencia.id, resposta.novaSerieId))
      .get()
    expect(novaSerie.intervalo).toBe(2)

    const convocacaoPersistida = db.select().from(convocacoes)
      .where(eq(convocacoes.eventoId, pivot.id))
      .get()
    expect(convocacaoPersistida).toMatchObject({ status: 'PUBLICADA', ativo: true })
  })

  it('24.5c THIS_AND_FUTURE no-op operacional não divide série nem força reconfirmação', async () => {
    const regionalId = await createRegional()
    const localId = crypto.randomUUID()

    await db.insert(locais).values({
      id: localId,
      nome: 'Local sem mudança',
      endereco: 'Rua A',
      numero: '10',
      cidade: 'São Paulo',
      uf: 'SP',
      ativo: true,
    }).run()

    const createRes = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...basePayload,
        titulo: 'Série no-op',
        modalidade: 'PRESENCIAL',
        urlOnline: null,
        localId,
        regionalId,
        dataInicio: '2099-12-20',
        dataFim: '2099-12-22',
      }),
    })
    expect(createRes.status).toBe(201)
    const { serie } = await createRes.json()

    const antes = db.select().from(eventos)
      .where(eq(eventos.serieRecorrenciaId, serie.id))
      .all()
    const pivot = antes[1]
    const idsAntes = antes.map((item: any) => item.id).sort()
    const revisoesAntes = Object.fromEntries(
      antes.map((item: any) => [item.id, item.agendaRevisao])
    )

    const atualizar = await req(`/api/v1/series-recorrencia/${serie.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateMode: 'THIS_AND_FUTURE',
        fromEventId: pivot.id,
        changes: { localId },
      }),
    })

    expect(atualizar.status).toBe(200)
    expect(await atualizar.json()).toMatchObject({
      novaSerieId: null,
      reconfirmacaoSolicitada: false,
    })

    expect(db.select().from(seriesRecorrencia).all()).toHaveLength(1)
    const depois = db.select().from(eventos)
      .where(eq(eventos.serieRecorrenciaId, serie.id))
      .all()
    expect(depois.map((item: any) => item.id).sort()).toEqual(idsAntes)
    expect(
      Object.fromEntries(depois.map((item: any) => [item.id, item.agendaRevisao]))
    ).toEqual(revisoesAntes)
  })

  it('24.5.1 impede criar convocação ativa para ocorrência inativada', async () => {
    const regionalId = await createRegional()
    const createRes = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...basePayload,
        regionalId,
        dataInicio: '2099-11-10',
        dataFim: '2099-11-10',
      }),
    })
    const { serie } = await createRes.json()
    const original = db.select().from(eventos)
      .where(eq(eventos.serieRecorrenciaId, serie.id))
      .get()

    await db.update(eventos).set({ ativo: false }).where(eq(eventos.id, original.id))

    expect(() => db.insert(convocacoes).values({
      id: crypto.randomUUID(),
      eventoId: original.id,
      status: 'RASCUNHO',
      ativo: true,
    }).run()).toThrow(/CONVOCACAO_EM_EVENTO_INATIVO/)
  })

  it('25. ALL com ativo=false inativa série e eventos futuros sem apagar ou regenerar', async () => {
    // 1. Criar série futura distante para isolar do relógio (2099)
    const regionalId = await createRegional()
    const createRes = await req('/api/v1/series-recorrencia', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        titulo: 'Série Inativação Teste',
        modalidade: 'ONLINE',
        urlOnline: 'https://meet.google.com/test',
        horarioInicio: '09:00',
        horarioFim: '10:00',
        dataInicio: '2099-01-01',
        dataFim: '2099-01-05',
        frequencia: 'DIARIA',
        intervalo: 1,
        regionalId
      })
    })
    expect(createRes.status).toBe(201)
    const { serie } = await createRes.json()
    const serieId = serie.id

    // 2. Obter as ocorrências materializadas
    let ocorrencias = db.select().from(eventos).where(eq(eventos.serieRecorrenciaId, serieId)).all()
    expect(ocorrencias.length).toBe(5)

    // 3. Escolher uma ocorrência e transformá-la em exceção via PATCH THIS
    const evParaExcecao = ocorrencias[2]
    const patchThisRes = await req(`/api/v1/series-recorrencia/${serieId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateMode: 'THIS',
        fromEventId: evParaExcecao.id,
        changes: { titulo: 'Exceção Modificada' }
      })
    })
    expect(patchThisRes.status).toBe(200)

    // 4. Capturar estado ANTES da inativação
    ocorrencias = db.select().from(eventos).where(eq(eventos.serieRecorrenciaId, serieId)).all()
    const totalAntes = ocorrencias.length
    const idsAntes = ocorrencias.map((o: any) => o.id).sort()
    
    // Verifica se a exceção foi criada
    const excecaoCriada = ocorrencias.find((o: any) => o.id === evParaExcecao.id)
    expect(excecaoCriada.recorrenciaExcecao).toBe(true)
    expect(excecaoCriada.ativo).toBe(true)

    // 5. Executar PATCH ALL com ativo = false
    const patchAllRes = await req(`/api/v1/series-recorrencia/${serieId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateMode: 'ALL',
        changes: { ativo: false }
      })
    })
    expect(patchAllRes.status).toBe(200)

    // 6. Afirmar resultados PÓS inativação
    const seriePos = db.select().from(seriesRecorrencia).where(eq(seriesRecorrencia.id, serieId)).get()
    expect(seriePos.ativo).toBe(false)

    const ocorrenciasPos = db.select().from(eventos).where(eq(eventos.serieRecorrenciaId, serieId)).all()
    const totalPos = ocorrenciasPos.length
    const idsPos = ocorrenciasPos.map((o: any) => o.id).sort()

    // - Quantidade total não mudou, conjunto de IDs não mudou
    expect(totalPos).toBe(totalAntes)
    expect(idsPos).toEqual(idsAntes)

    // - TODOS os eventos estão inativos, inclusive a exceção
    for (const o of ocorrenciasPos) {
      expect(o.ativo).toBe(false)
    }

    // A exceção ainda deve existir e estar como exceção (embora inativa)
    const excecaoPos = ocorrenciasPos.find((o: any) => o.id === evParaExcecao.id)
    expect(excecaoPos.recorrenciaExcecao).toBe(true)
  })
})
