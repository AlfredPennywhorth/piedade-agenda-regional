import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { eq, sql } from 'drizzle-orm'
import { readFileSync } from 'node:fs'
import { URL as NodeURL } from 'node:url'
import { createApp } from '../index'
import * as s from '../db/schema'
import { setupDb } from './setup'
import { hashToken } from '../security/tokens'
import { registrarCienciaPmo } from './responsabilidade-pmo-test-helper'
import { carregarContextoPermissoes } from '../security/permissoes'
import { condicaoEventosGerenciaveis, condicaoEventosVisiveis } from '../security/eventos'
const uuid = () => crypto.randomUUID()

describe('Eventos pessoais e segregação', () => {
  let sqlite: Database.Database, db: any, app: ReturnType<typeof createApp>
  let reg: string, outraReg: string, adm: string, outraAdm: string, setor: string
  let casa: string,
    irma: string,
    outroSetor: string,
    casaOutraAdm: string,
    casaOutraReg: string,
    gt: string
  let autor: { id: string; token: string }, colega: typeof autor, master: typeof autor
  const horario = { inicioEm: '2099-10-10T10:00:00.000Z', fimEm: '2099-10-10T12:00:00.000Z' }
  async function usuario(
    casaId: string,
    perfil = 'USUARIO_COMUM',
    tipo = 'CASA',
    escopoId: string | null = casaId
  ) {
    const id = uuid(),
      contaId = uuid(),
      token = uuid(),
      acessoId = uuid()
    await db.insert(s.membros).values({ id, nome: id, casaId, ativo: true })
    await db.insert(s.contasAcesso).values({ id: contaId, membroId: id, status: 'ATIVA' })
    await db.insert(s.acessosConta).values({
      id: acessoId,
      contaAcessoId: contaId,
      perfilCodigo: perfil,
      escopoTipo: tipo,
      escopoId,
    })
    if (perfil === 'ADMINISTRADOR_SISTEMA') registrarCienciaPmo(sqlite, contaId, acessoId)
    await db.insert(s.sessoes).values({
      id: uuid(),
      contaAcessoId: contaId,
      membroId: id,
      tokenHash: await hashToken(token),
      expiraEm: '2099-12-31T00:00:00Z',
    })
    return { id, token }
  }
  function req(u: typeof autor, path: string, method = 'GET', body?: unknown) {
    return app.request(`/api/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${u.token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  }
  async function evento(escopo: Record<string, string>, overrides: Record<string, unknown> = {}) {
    const id = uuid()
    await db.insert(s.eventos).values({
      id,
      titulo: id,
      modalidade: 'ONLINE',
      urlOnline: 'https://example.org/reuniao',
      ...horario,
      criadorMembroId: colega.id,
      ...escopo,
      ...overrides,
    })
    return id
  }
  const visiveis = async (u: typeof autor) =>
    ((await (await req(u, '/eventos')).json()) as Array<{ id: string }>).map(e => e.id)
  it('mantém parâmetros da listagem limitados mesmo com múltiplos grants Regionais', async () => {
    const gestor = await usuario(casa, 'GESTOR_AGENDA', 'REGIONAL', reg)
    const conta = await db.select({ id: s.contasAcesso.id })
      .from(s.contasAcesso)
      .where(eq(s.contasAcesso.membroId, gestor.id))
      .get()

    await db.insert(s.acessosConta).values(
      Array.from({ length: 9 }, () => ({
        id: uuid(),
        contaAcessoId: conta.id,
        perfilCodigo: 'GESTOR_AGENDA',
        escopoTipo: 'REGIONAL',
        escopoId: uuid(),
      }))
    )

    const contexto = await carregarContextoPermissoes(db, gestor.id)
    const visivel = await condicaoEventosVisiveis(db, contexto)
    const gerenciavel = condicaoEventosGerenciaveis(contexto)
    const consulta = db.select({
      id: s.eventos.id,
      podeGerenciar: sql<number>`CASE WHEN ${gerenciavel} THEN 1 ELSE 0 END`,
    }).from(s.eventos).where(visivel).toSQL()

    expect(consulta.params.length).toBeLessThan(100)

    await evento({ casaId: casa })
    expect((await req(gestor, '/eventos')).status).toBe(200)
  })

  it('Master filtra por pessoa sem permitir o filtro a usuários comuns', async () => {
    const proprio = await evento({ casaId: casa }, { pessoal: true, criadorMembroId: autor.id })
    await evento({ casaId: casa })
    expect((await req(colega, `/eventos?pessoaId=${autor.id}`)).status).toBe(403)
    const res = await req(master, `/eventos?pessoaId=${autor.id}`)
    expect(res.status).toBe(200)
    expect((await res.json() as any[]).map(e => e.id)).toEqual([proprio])
    const comum = await (await req(colega, '/eventos/filtros')).json() as any
    expect(comum).toEqual({ master: false, filtrarEscopo: false, pessoas: [] })
    const filtros = await (await req(master, '/eventos/filtros')).json() as any
    expect(filtros.master).toBe(true)
    expect(filtros.pessoas.some((p: any) => p.id === autor.id)).toBe(true)
  })

  it.each(['REGIONAL', 'ADMINISTRACAO', 'SETOR'])('relator %s consulta destinatários descendentes sem acessar pessoais', async tipo => {
    const relator = await usuario(casa, 'GESTOR_RELATORIOS', tipo, tipo === 'REGIONAL' ? reg : tipo === 'ADMINISTRACAO' ? adm : setor)
    const id = await evento({ casaId: casa })
    const convocacaoId = uuid()
    await db.insert(s.convocacoes).values({ id: convocacaoId, eventoId: id, status: 'RASCUNHO' })
    expect((await req(relator, `/convocacoes/${convocacaoId}/destinatarios`)).status).toBe(200)
    const fora = await evento({ casaId: casaOutraReg })
    const foraConv = uuid()
    await db.insert(s.convocacoes).values({ id: foraConv, eventoId: fora, status: 'RASCUNHO' })
    expect((await req(relator, `/convocacoes/${foraConv}/destinatarios`)).status).toBe(403)
  })

  it('gestão Regional resolve a Regional dos GTs legados sem delegar ao Setor', async () => {
    const legado = uuid()
    await db.insert(s.gruposTrabalho).values({ id: legado, nome: 'GT legado', setorId: setor })
    const id = await evento({ grupoTrabalhoId: legado })
    const regional = await usuario(casa, 'GESTOR_AGENDA', 'REGIONAL', reg)
    const gestorSetor = await usuario(casa, 'GESTOR_AGENDA', 'SETOR', setor)
    expect(await visiveis(regional)).toContain(id)
    expect(await visiveis(gestorSetor)).not.toContain(id)
    expect((await req(regional, `/eventos/${id}`, 'PATCH', { titulo: 'GT Regional' })).status).toBe(200)
  })

  it.each(['GESTOR_RELATORIOS', 'OPERADOR_PORTARIA', 'AUDITOR_SISTEMA'])('filtro de escopo respeita vínculo legado %s ativo', async codigo => {
    const funcaoId = uuid(), vinculoId = uuid()
    await db.insert(s.funcoes).values({ id: funcaoId, nome: codigo, codigo, ativo: true })
    await db.insert(s.vinculosFuncionais).values({ id: vinculoId, membroId: autor.id, funcaoId, regionalId: reg, ativo: true })
    const filtros = await (await req(autor, '/eventos/filtros')).json() as any
    expect(filtros).toEqual({ master: false, filtrarEscopo: true, pessoas: [] })
    const id = await evento({ casaId: casa })
    expect(await visiveis(autor)).toContain(id)
    const listagem = await (await req(autor, '/eventos')).json() as any[]
    expect(listagem.find((item: any) => item.id === id)).toMatchObject({
      filtroRegionalId: reg,
      filtroAdministracaoId: adm,
      filtroSetorId: setor,
    })
    await db.update(s.vinculosFuncionais).set({ ativo: false }).where(eq(s.vinculosFuncionais.id, vinculoId))
    expect(await (await req(autor, '/eventos/filtros')).json()).toEqual({ master: false, filtrarEscopo: false, pessoas: [] })
    expect(await visiveis(autor)).not.toContain(id)
  })

  beforeEach(async () => {
    sqlite = new Database(':memory:')
    sqlite.pragma('foreign_keys = ON')
    setupDb(sqlite)
    db = drizzle(sqlite)
    app = createApp(db)
    reg = uuid()
    outraReg = uuid()
    adm = uuid()
    outraAdm = uuid()
    setor = uuid()
    casa = uuid()
    irma = uuid()
    outroSetor = uuid()
    casaOutraAdm = uuid()
    casaOutraReg = uuid()
    gt = uuid()
    await db.insert(s.regionais).values([
      { id: reg, nome: 'Reg' },
      { id: outraReg, nome: 'Outra' },
    ])
    const admOutraReg = uuid(),
      setorIrmao = uuid(),
      setorOutraAdm = uuid(),
      setorOutraReg = uuid()
    await db.insert(s.administracoes).values([
      { id: adm, regionalId: reg, nome: 'Adm' },
      { id: outraAdm, regionalId: reg, nome: 'Outra' },
      { id: admOutraReg, regionalId: outraReg, nome: 'Outra Reg' },
    ])
    await db.insert(s.setores).values([
      { id: setor, administracaoId: adm, nome: 'Setor' },
      { id: setorIrmao, administracaoId: adm, nome: 'Irmao' },
      { id: setorOutraAdm, administracaoId: outraAdm, nome: 'Outra Adm' },
      { id: setorOutraReg, administracaoId: admOutraReg, nome: 'Outra Reg' },
    ])
    await db.insert(s.casas).values([
      { id: casa, setorId: setor, nome: 'Casa' },
      { id: irma, setorId: setor, nome: 'Irma' },
      { id: outroSetor, setorId: setorIrmao, nome: 'Outro Setor' },
      { id: casaOutraAdm, setorId: setorOutraAdm, nome: 'Outra Adm' },
      { id: casaOutraReg, setorId: setorOutraReg, nome: 'Outra Reg' },
    ])
    await db.insert(s.gruposTrabalho).values({ id: gt, regionalId: reg, nome: 'GT' })
    autor = await usuario(casa)
    colega = await usuario(casa)
    master = await usuario(casa, 'MASTER_SISTEMA', 'GLOBAL', null)
  })
  afterEach(() => sqlite.close())
  it('viajante pode criar eventos institucionais nacionais, mas não regionais', async () => {
    const viajante = await usuario(casa, 'GESTOR_EVENTOS_EXTERNOS', 'REGIONAL', reg)
    const body = {
      titulo: 'Atendimento viajante',
      modalidade: 'ONLINE',
      urlOnline: 'https://example.org/meeting',
      ...horario,
      abrangencia: 'NACIONAL',
      destinoUf: 'RJ',
      destinoCidadeLocal: 'Rio de Janeiro',
      pessoal: false,
    }
    expect((await req(autor, '/eventos', 'POST', body)).status).toBe(403)
    const gestorSemCredencial = await usuario(casa, 'GESTOR_AGENDA', 'REGIONAL', reg)
    expect((await req(gestorSemCredencial, '/eventos', 'POST', body)).status).toBe(403)

    const criado = await req(viajante, '/eventos', 'POST', body)
    expect(criado.status).toBe(201)
    const registro = await criado.json() as { id: string }
    expect((await req(viajante, `/eventos/${registro.id}`)).status).toBe(200)
    const conversao = await req(viajante, `/eventos/${registro.id}`, 'PATCH', {
      abrangencia: 'TERRITORIAL',
      destinoUf: null,
      destinoCidadeLocal: null,
      casaId: casa,
    })
    expect(conversao.status).toBe(409)
    expect((await conversao.json() as { code: string }).code).toBe('EVENTO_ABRANGENCIA_CONVERSAO_NAO_PERMITIDA')
    expect((await req(viajante, '/eventos', 'POST', {
      ...body, abrangencia: 'TERRITORIAL', destinoUf: null, destinoCidadeLocal: null, casaId: irma,
    })).status).toBe(403)
  })

  it('restringe organizador de evento externo institucional à Regional gestora no POST e PATCH', async () => {
    const viajante = await usuario(casa, 'GESTOR_EVENTOS_EXTERNOS', 'REGIONAL', reg)
    const organizadorLocal = await usuario(casa)
    const organizadorFora = await usuario(casaOutraReg)
    const body = {
      titulo: 'Atendimento com organizador',
      modalidade: 'ONLINE',
      urlOnline: 'https://example.org/meeting',
      ...horario,
      abrangencia: 'NACIONAL',
      destinoUf: 'RJ',
      destinoCidadeLocal: 'Rio de Janeiro',
      pessoal: false,
    }

    const postFora = await req(viajante, '/eventos', 'POST', {
      ...body,
      organizadorMembroId: organizadorFora.id,
    })
    expect(postFora.status).toBe(400)
    expect(await postFora.json()).toMatchObject({ code: 'ORGANIZADOR_FORA_REGIONAL' })

    const criado = await req(viajante, '/eventos', 'POST', {
      ...body,
      organizadorMembroId: organizadorLocal.id,
    })
    expect(criado.status).toBe(201)
    const eventoCriado = await criado.json() as { id: string }

    const patchFora = await req(viajante, `/eventos/${eventoCriado.id}`, 'PATCH', {
      organizadorMembroId: organizadorFora.id,
    })
    expect(patchFora.status).toBe(400)
    expect(await patchFora.json()).toMatchObject({ code: 'ORGANIZADOR_FORA_REGIONAL' })
  })

  it('busca nominal de viajante retorna apenas id/nome da própria Regional', async () => {
    const viajante = await usuario(casa, 'GESTOR_EVENTOS_EXTERNOS', 'REGIONAL', reg)
    const outro = await usuario(casa, 'GESTOR_EVENTOS_EXTERNOS', 'REGIONAL', reg)
    const fora = await usuario(casaOutraReg)
    await db.update(s.membros).set({ nome: 'Diacono Jose Regional' }).where(eq(s.membros.id, autor.id))
    await db.update(s.membros).set({ nome: 'Diacono Jose Fora' }).where(eq(s.membros.id, fora.id))
    const id = await evento({ regionalId: reg }, {
      abrangencia: 'NACIONAL', regionalGestaoId: reg, destinoUf: 'RJ',
      destinoCidadeLocal: 'Rio de Janeiro', criadorMembroId: viajante.id,
    })
    const busca = await req(viajante, `/eventos/${id}/candidatos-externos?q=Jose`)
    expect(busca.status).toBe(200)
    expect(await busca.json()).toEqual([{ id: autor.id, nome: 'Diacono Jose Regional' }])
    expect((await req(outro, `/eventos/${id}/candidatos-externos?q=Jose`)).status).toBe(403)
    expect((await req(viajante, `/eventos/${id}/candidatos-externos?q=Jo`)).status).toBe(400)
  })

  it('não permite conversão territorial para externo sem credencial de viajante', async () => {
    const gestor = await usuario(casa, 'GESTOR_AGENDA', 'REGIONAL', reg)
    const territorial = await evento({ regionalId: reg }, {
      criadorMembroId: gestor.id, organizadorMembroId: gestor.id,
    })
    const resposta = await req(gestor, `/eventos/${territorial}`, 'PATCH', {
      abrangencia: 'NACIONAL', destinoUf: 'RJ', destinoCidadeLocal: 'Rio de Janeiro',
    })
    expect(resposta.status).toBe(403)
  })

  it('rejeita convite e atribuição nominal fora da Regional mesmo com UUID conhecido', async () => {
    const viajante = await usuario(casa, 'GESTOR_EVENTOS_EXTERNOS', 'REGIONAL', reg)
    const fora = await usuario(casaOutraReg)
    const externo = await evento({ regionalId: reg }, {
      abrangencia: 'NACIONAL', regionalGestaoId: reg,
      destinoUf: 'RJ', destinoCidadeLocal: 'Rio de Janeiro',
      criadorMembroId: viajante.id,
    })
    for (const tipo of ['CONVIDADO', 'ATRIBUIDO']) {
      const resposta = await req(viajante, `/eventos/${externo}/participantes-externos`, 'POST', { membroId: fora.id, tipo })
      expect(resposta.status).toBe(404)
    }
    const valido = await req(viajante, `/eventos/${externo}/participantes-externos`, 'POST', { membroId: autor.id, tipo: 'CONVIDADO' })
    expect(valido.status).toBe(201)
    const lista = await req(viajante, `/eventos/${externo}/participantes-externos`)
    expect(lista.status).toBe(200)
    expect(await lista.json()).toEqual([
      expect.objectContaining({ membroId: autor.id, membroNome: autor.id, status: 'CONVIDADO' }),
    ])
  })

  it('eventos pessoais não disponibilizam pesquisa nem inclusão nominal', async () => {
    const pessoal = await evento({ casaId: casa }, {
      pessoal: true, criadorMembroId: autor.id,
    })
    expect((await req(autor, `/eventos/${pessoal}/candidatos-externos?q=Maria`)).status).toBe(404)
    for (const tipo of ['CONVIDADO', 'ATRIBUIDO']) {
      expect((await req(autor, `/eventos/${pessoal}/participantes-externos`, 'POST', {
        membroId: colega.id, tipo,
      })).status).toBe(404)
    }
  })

  it('viajante tem gestão somente sobre eventos externos que criou', async () => {
    const viajante = await usuario(casa, 'GESTOR_EVENTOS_EXTERNOS', 'REGIONAL', reg)
    const outro = await usuario(casa, 'GESTOR_EVENTOS_EXTERNOS', 'REGIONAL', reg)
    const externo = await evento({ regionalId: reg }, {
      abrangencia: 'NACIONAL', regionalGestaoId: reg,
      destinoUf: 'MG', destinoCidadeLocal: 'Belo Horizonte', criadorMembroId: viajante.id,
    })
    const territorial = await evento({ regionalId: reg })
    expect((await req(viajante, '/eventos')).status).toBe(200)
    expect((await req(viajante, `/eventos/${externo}`, 'PATCH', { titulo: 'Atualizado' })).status).toBe(200)
    expect((await req(outro, `/eventos/${externo}`, 'PATCH', { titulo: 'Bloqueado' })).status).toBe(403)
    expect((await req(viajante, `/eventos/${territorial}`, 'PATCH', { titulo: 'Bloqueado' })).status).toBe(403)
  })

  it('cria Próprio com autor da sessão e agenda sem convocação ou RSVP', async () => {
    const res = await req(autor, '/eventos', 'POST', {
      titulo: 'Meu compromisso',
      modalidade: 'ONLINE',
      ...horario,
      urlOnline: 'https://example.org',
      casaId: casa,
      pessoal: true,
      criadorMembroId: colega.id,
    })
    expect(res.status).toBe(201)
    const e = (await res.json()) as any
    expect(e).toMatchObject({
      criadorMembroId: autor.id,
      organizadorMembroId: autor.id,
      pessoal: true,
    })
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM convocacoes').get()).toEqual({ n: 0 })
    const agenda = (await (await req(autor, '/minha-agenda')).json()) as any[]
    expect(agenda).toHaveLength(1)
    expect(agenda[0]).toMatchObject({
      evento: { id: e.id },
      convocacao: null,
      destinatarioId: null,
      rsvp: null,
    })
    expect(await (await req(colega, '/minha-agenda')).json()).toEqual([])
    expect(await (await req(master, '/minha-agenda')).json()).toEqual([])
  })
  it('convocação não revela evento pessoal antes de autorizar o solicitante', async () => {
    const privado = await evento(
      { casaId: casa },
      { pessoal: true, criadorMembroId: autor.id, organizadorMembroId: autor.id }
    )

    const intruso = await req(colega, '/convocacoes', 'POST', { eventoId: privado })
    expect(intruso.status).toBe(403)

    const dono = await req(autor, '/convocacoes', 'POST', { eventoId: privado })
    expect(dono.status).toBe(409)
    expect((await dono.json() as any).code).toBe('EVENTO_PESSOAL_SEM_CONVOCACAO')
  })

  it('gestor delegado não move série alheia para a própria Casa fora da delegação', async () => {
    const donoOutraReg = await usuario(casaOutraReg)
    const gestorOutraReg = await usuario(casa, 'GESTOR_AGENDA', 'REGIONAL', outraReg)

    const criada = await req(donoOutraReg, '/series-recorrencia', 'POST', {
      titulo: 'Série da outra Regional',
      modalidade: 'ONLINE',
      urlOnline: 'https://example.org',
      casaId: casaOutraReg,
      dataInicio: '2099-10-10',
      dataFim: '2099-10-12',
      horarioInicio: '09:00',
      horarioFim: '10:00',
      frequencia: 'DIARIA',
      intervalo: 1,
    })
    expect(criada.status).toBe(201)
    const serieId = ((await criada.json()) as any).serie.id
    const ocorrencias = sqlite.prepare(
      'SELECT id FROM eventos WHERE serie_recorrencia_id = ? ORDER BY inicio_em'
    ).all(serieId) as Array<{ id: string }>
    expect(ocorrencias.length).toBeGreaterThan(1)

    for (const payload of [
      { updateMode: 'THIS', fromEventId: ocorrencias[0].id, changes: { casaId: casa } },
      { updateMode: 'ALL', changes: { casaId: casa } },
      {
        updateMode: 'THIS_AND_FUTURE',
        fromEventId: ocorrencias[1].id,
        changes: { casaId: casa },
      },
    ]) {
      const res = await req(gestorOutraReg, `/series-recorrencia/${serieId}`, 'PATCH', payload)
      expect(res.status).toBe(403)
    }
  })

  it('colega da mesma Casa não lista, lê nem altera série alheia', async () => {
    const res = await req(autor, '/series-recorrencia', 'POST', {
      titulo: 'Série particular do autor',
      modalidade: 'ONLINE',
      urlOnline: 'https://example.org',
      casaId: casa,
      dataInicio: '2099-10-10',
      dataFim: '2099-10-12',
      horarioInicio: '09:00',
      horarioFim: '10:00',
      frequencia: 'DIARIA',
      intervalo: 1,
    })
    expect(res.status).toBe(201)
    const serieId = ((await res.json()) as any).serie.id

    const listaColega = (await (await req(colega, '/series-recorrencia')).json()) as any[]
    expect(listaColega.map(item => item.id)).not.toContain(serieId)
    expect((await req(colega, `/series-recorrencia/${serieId}`)).status).toBe(403)
    expect(
      (
        await req(colega, `/series-recorrencia/${serieId}`, 'PATCH', {
          updateMode: 'ALL',
          changes: { titulo: 'Intrusão' },
        })
      ).status
    ).toBe(403)

    expect(((await (await req(autor, '/series-recorrencia')).json()) as any[]).map(item => item.id)).toContain(serieId)
  })

  it('auditoria territorial não revela evento pessoal de terceiro; Master preserva trilha', async () => {
    const privadoRes = await req(autor, '/eventos', 'POST', {
      titulo: 'Compromisso privado',
      modalidade: 'ONLINE',
      ...horario,
      urlOnline: 'https://example.org/privado',
      casaId: casa,
      pessoal: true,
    })
    expect(privadoRes.status).toBe(201)
    const privado = (await privadoRes.json()) as any

    const publicoRes = await req(autor, '/eventos', 'POST', {
      titulo: 'Compromisso institucional',
      modalidade: 'ONLINE',
      ...horario,
      urlOnline: 'https://example.org/publico',
      casaId: casa,
    })
    expect(publicoRes.status).toBe(201)
    const publico = (await publicoRes.json()) as any

    const auditor = await usuario(casa, 'AUDITOR', 'REGIONAL', reg)
    const trilhaAuditor = (await (await req(auditor, '/auditoria?recursoTipo=EVENTO&limit=100')).json()) as any
    const idsAuditor = trilhaAuditor.items.map((item: any) => item.recursoId)
    expect(idsAuditor).toContain(publico.id)
    expect(idsAuditor).not.toContain(privado.id)

    const trilhaMaster = (await (await req(master, '/auditoria?recursoTipo=EVENTO&limit=100')).json()) as any
    expect(trilhaMaster.items.map((item: any) => item.recursoId)).toContain(privado.id)
  })

  it.each([['auditoria', 'ALL'], ['ocorrencia', 'ALL'], ['auditoria', 'THIS_AND_FUTURE'], ['ocorrencia', 'THIS_AND_FUTURE']])('regenerar série preserva autor por %s em %s e seus acessos', async (fonte, modo) => {
    const gestor = await usuario(casa, 'GESTOR_AGENDA', 'CASA', casa)
    const res = await req(autor, '/series-recorrencia', 'POST', {
      titulo: 'Série original', modalidade: 'ONLINE', urlOnline: 'https://example.org',
      casaId: casa, dataInicio: '2099-10-10', dataFim: '2099-10-12',
      horarioInicio: '09:00', horarioFim: '10:00', frequencia: 'DIARIA', intervalo: 1,
    })
    expect(res.status).toBe(201)
    const serie = await res.json() as any
    const serieId = serie.serie.id
    if (fonte === 'auditoria')
      sqlite.prepare('UPDATE eventos SET criador_membro_id = NULL WHERE serie_recorrencia_id = ?').run(serieId)
    else
      sqlite.prepare("DELETE FROM auditoria_logs WHERE acao = 'SERIE_RECORRENCIA_CRIADA' AND recurso_id = ?").run(serieId)
    const origem = sqlite.prepare('SELECT id FROM eventos WHERE serie_recorrencia_id = ? ORDER BY inicio_em LIMIT 1 OFFSET 1').get(serieId) as { id: string }
    const alteracao = await req(gestor, `/series-recorrencia/${serieId}`, 'PATCH', {
      updateMode: modo, fromEventId: modo === 'THIS_AND_FUTURE' ? origem.id : undefined, changes: { dataFim: '2099-10-13' },
    })
    expect(alteracao.status).toBe(200)
    const resultado = await alteracao.json() as { novaSerieId?: string }
    const futuros = sqlite.prepare('SELECT id, criador_membro_id FROM eventos WHERE serie_recorrencia_id = ? AND ativo = 1').all(resultado.novaSerieId || serieId) as any[]
    expect(futuros).toHaveLength(modo === 'ALL' ? 4 : 3)
    for (const e of futuros) {
      expect(e.criador_membro_id).toBe(autor.id)
      expect(await visiveis(autor)).toContain(e.id)
      expect((await req(autor, `/eventos/${e.id}`, 'PATCH', { titulo: 'Autor preservado' })).status).toBe(200)
    }
  })
  it('488: autor vê evento territorial próprio em preparação sem convocação ou RSVP', async () => {
    const id = await evento({ casaId: casa }, { criadorMembroId: autor.id })
    const agendaAutor = (await (await req(autor, '/minha-agenda')).json()) as any[]
    expect(agendaAutor).toHaveLength(1)
    expect(agendaAutor[0]).toMatchObject({
      evento: { id }, emPreparacao: true,
      convocacao: null, destinatarioId: null, rsvp: null, checkin: null,
    })
    expect((await (await req(colega, '/minha-agenda')).json()) as any[]).toEqual([])
    expect((await (await req(master, '/minha-agenda')).json()) as any[]).toEqual([])
  })

  it('488: convocação publicada e cancelada não reaparece como preparação do autor', async () => {
    const id = await evento({ casaId: casa }, { criadorMembroId: autor.id })
    const cid = uuid()
    await db.insert(s.convocacoes).values({ id: cid, eventoId: id, status: 'RASCUNHO' })
    const agenda = async () => (await (await req(autor, '/minha-agenda')).json() as any[])
    expect((await agenda()).find(item => item.evento.id === id)?.emPreparacao).toBe(true)
    await db.update(s.convocacoes).set({ status: 'PUBLICADA' }).where(eq(s.convocacoes.id, cid))
    expect((await agenda()).some(item => item.evento.id === id && item.emPreparacao)).toBe(false)
    await db.update(s.convocacoes).set({ status: 'CANCELADA', ativo: false }).where(eq(s.convocacoes.id, cid))
    expect((await agenda()).some(item => item.evento.id === id)).toBe(false)
  })

  it('488: prévia de membro ativo não exibe eventos de Casa inativa', async () => {
    const id = await evento({ casaId: casa }, { criadorMembroId: autor.id })
    expect((await (await req(autor, '/minha-agenda')).json() as any[])
      .map(item => item.evento.id)).toContain(id)

    // Inativar a Casa não inativa automaticamente o membro.
    await db.update(s.casas).set({ ativo: false }).where(eq(s.casas.id, casa))
    const membro = await db.select({ ativo: s.membros.ativo })
      .from(s.membros).where(eq(s.membros.id, autor.id)).get()
    expect(membro?.ativo).toBe(true)
    expect(await (await req(autor, '/minha-agenda')).json()).toEqual([])
  })

  it('488: prévia de série própria não equivale a convocação e desaparece para não destinatário após publicação', async () => {
    const criado = await req(autor, '/series-recorrencia', 'POST', {
      titulo: 'Ensaio da Casa', modalidade: 'ONLINE', urlOnline: 'https://example.org',
      casaId: casa, dataInicio: '2099-10-10', dataFim: '2099-10-11',
      horarioInicio: '09:00', horarioFim: '10:00', frequencia: 'DIARIA', intervalo: 1,
    })
    expect(criado.status).toBe(201)
    const { serie } = await criado.json() as any
    const ocorrencias = sqlite.prepare('SELECT id FROM eventos WHERE serie_recorrencia_id = ?').all(serie.id) as Array<{ id: string }>
    expect(ocorrencias).toHaveLength(2)
    const antes = (await (await req(autor, '/minha-agenda')).json()) as any[]
    expect(antes.map(item => item.evento.id).sort()).toEqual(ocorrencias.map(e => e.id).sort())
    expect(antes.every(item => item.emPreparacao === true && item.destinatarioId === null)).toBe(true)
    expect(await (await req(colega, '/minha-agenda')).json()).toEqual([])

    const convocacaoId = uuid()
    await db.insert(s.convocacoes).values({ id: convocacaoId, eventoId: ocorrencias[0].id, status: 'RASCUNHO' })
    const comRascunho = (await (await req(autor, '/minha-agenda')).json()) as any[]
    expect(comRascunho.find(item => item.evento.id === ocorrencias[0].id)).toMatchObject({
      emPreparacao: true, convocacao: null, destinatarioId: null, rsvp: null,
    })

    await db.insert(s.convocacaoDestinatarios).values({ id: uuid(), convocacaoId, membroId: colega.id })
    await db.update(s.convocacoes).set({ status: 'PUBLICADA', publicadaEm: new Date().toISOString() })
      .where(eq(s.convocacoes.id, convocacaoId))
    const aposAutor = (await (await req(autor, '/minha-agenda')).json()) as any[]
    expect(aposAutor.map(item => item.evento.id)).not.toContain(ocorrencias[0].id)
    expect(aposAutor).toHaveLength(1)
    const aposColega = (await (await req(colega, '/minha-agenda')).json()) as any[]
    expect(aposColega).toHaveLength(1)
    expect(aposColega[0]).toMatchObject({
      evento: { id: ocorrencias[0].id }, emPreparacao: false,
      convocacao: { id: convocacaoId }, rsvp: null,
    })
    expect(aposColega[0].destinatarioId).not.toBeNull()
  })

  it('488: prévia não expõe eventos de outra Casa, nem eventos externos', async () => {
    const outraCasa = await usuario(irma)
    await evento({ casaId: irma }, { criadorMembroId: autor.id })
    await evento({ regionalId: reg }, {
      criadorMembroId: autor.id,
      abrangencia: 'NACIONAL', regionalGestaoId: reg,
      destinoUf: 'RJ', destinoCidadeLocal: 'Rio de Janeiro',
    })
    const agenda = (await (await req(autor, '/minha-agenda')).json()) as any[]
    expect(agenda).toEqual([])
    expect(await (await req(outraCasa, '/minha-agenda')).json()).toEqual([])
  })
  it('pessoal só é acessível ao autor e Master, inclusive recursos auxiliares', async () => {
    const id = await evento(
      { casaId: casa },
      { pessoal: true, criadorMembroId: autor.id, organizadorMembroId: autor.id }
    )
    const gestor = await usuario(casa, 'GESTOR_AGENDA', 'REGIONAL', reg),
      relator = await usuario(casa, 'GESTOR_RELATORIOS', 'CASA', casa)
    for (const u of [colega, gestor, relator]) {
      expect(await visiveis(u)).not.toContain(id)
      for (const path of [
        `/eventos/${id}`,
        `/eventos/${id}/refeicoes`,
        `/relatorios/eventos/${id}`,
      ])
        expect((await req(u, path)).status).toBe(403)
      expect((await req(u, `/eventos/${id}`, 'PATCH', { titulo: 'Intrusão' })).status).toBe(403)
      expect((await req(u, `/eventos/${id}/cancelar`, 'POST', {})).status).toBe(403)
      expect(
        (await req(u, `/portaria/eventos/${id}/credenciais-operador`, 'POST', {})).status
      ).toBe(403)
    }
    expect(await visiveis(autor)).toContain(id)
    expect(await visiveis(master)).toContain(id)
    for (const u of [autor, master])
      expect((await req(u, `/eventos/${id}`, 'PATCH', { titulo: 'Alterado' })).status).toBe(200)
  })
  it('relatório agregado preserva privacidade de pessoais, inclusive totais', async () => {
    const relator = await usuario(casa, 'GESTOR_RELATORIOS', 'CASA', casa)
    const privado = await evento({ casaId: casa }, { pessoal: true, criadorMembroId: autor.id })
    const proprio = await evento({ casaId: casa }, { pessoal: true, criadorMembroId: relator.id })
    const publico = await evento({ casaId: casa })
    for (const [u, ids] of [[relator, [proprio, publico]], [master, [privado, proprio, publico]]] as const) {
      const res = await req(u, `/relatorios/agregado?escopoTipo=CASA&escopoId=${casa}`)
      expect(res.status).toBe(200)
      const body = await res.json() as any
      expect(body.eventos.map((e: any) => e.id).sort()).toEqual([...ids].sort())
      expect(body.totalEventos).toBe(ids.length)
    }
  })
  it('credenciais de portaria exigem gestão do evento mesmo na própria Casa', async () => {
    const id = await evento({ casaId: casa }, { organizadorMembroId: colega.id })
    for (const method of ['GET', 'POST'])
      expect((await req(autor, `/portaria/eventos/${id}/credenciais-operador`, method, method === 'POST' ? {} : undefined)).status).toBe(403)
    const gestor = await usuario(casa, 'GESTOR_AGENDA', 'CASA', casa)
    for (const u of [colega, gestor, master])
      expect((await req(u, `/portaria/eventos/${id}/credenciais-operador`, 'POST', {})).status).toBe(201)
  })
  it('usuário comum não vê eventos dos colegas nem rascunhos ancestrais', async () => {
    await evento({ casaId: casa })
    await evento({ regionalId: reg })
    await evento({ setorId: setor })
    const meu = await evento({ casaId: casa }, { criadorMembroId: autor.id })
    expect(await visiveis(autor)).toEqual([meu])
  })
  it.each(['CASA', 'SETOR', 'ADMINISTRACAO', 'REGIONAL', 'GRUPO_TRABALHO'])(
    'gestor %s vê só seu escopo e descendentes',
    async tipo => {
      const gestor = await usuario(
        casa,
        'GESTOR_AGENDA',
        tipo,
        (
          {
            CASA: casa,
            SETOR: setor,
            ADMINISTRACAO: adm,
            REGIONAL: reg,
            GRUPO_TRABALHO: gt,
          } as Record<string, string>
        )[tipo]
      )
      const eventos = {
        casa: await evento({ casaId: casa }),
        irma: await evento({ casaId: irma }),
        outroSetor: await evento({ casaId: outroSetor }),
        outraAdm: await evento({ casaId: casaOutraAdm }),
        outraReg: await evento({ casaId: casaOutraReg }),
        setor: await evento({ setorId: setor }),
        adm: await evento({ administracaoId: adm }),
        regional: await evento({ regionalId: reg }),
        gt: await evento({ grupoTrabalhoId: gt }),
      }
      const esperados = (
        {
          CASA: ['casa'],
          SETOR: ['casa', 'irma', 'setor'],
          ADMINISTRACAO: ['casa', 'irma', 'outroSetor', 'setor', 'adm'],
          REGIONAL: ['casa', 'irma', 'outroSetor', 'outraAdm', 'setor', 'adm', 'regional', 'gt'],
          GRUPO_TRABALHO: ['gt'],
        } as Record<string, Array<keyof typeof eventos>>
      )[tipo].map(k => eventos[k])
      const pessoal = await evento({ casaId: casa }, { pessoal: true })
      expect((await visiveis(gestor)).sort()).toEqual(esperados.sort())
      expect(await visiveis(master)).toHaveLength(10)
      expect(await visiveis(master)).toContain(pessoal)
    }
  )
  it('administrador regional respeita a regional concedida', async () => {
    const admin = await usuario(casa, 'ADMINISTRADOR_SISTEMA', 'REGIONAL', reg)
    const dentro = await evento({ casaId: casaOutraAdm })
    await evento({ casaId: casaOutraReg })
    expect(await visiveis(admin)).toEqual([dentro])
  })
  it('destinatário vê evento publicado fora do território e perde acesso ao cancelar convocação', async () => {
    const id = await evento({ casaId: casaOutraReg }),
      convocacaoId = uuid()
    await db.insert(s.convocacoes).values({ id: convocacaoId, eventoId: id, status: 'RASCUNHO' })
    await db
      .insert(s.convocacaoDestinatarios)
      .values({ id: uuid(), convocacaoId, membroId: autor.id })
    expect(await visiveis(autor)).not.toContain(id)
    sqlite.prepare("UPDATE convocacoes SET status = 'PUBLICADA' WHERE id = ?").run(convocacaoId)
    expect(await visiveis(autor)).toContain(id)
    expect((await req(autor, `/eventos/${id}`)).status).toBe(200)
    sqlite.prepare("UPDATE convocacoes SET status = 'CANCELADA' WHERE id = ?").run(convocacaoId)
    expect((await req(autor, `/eventos/${id}`)).status).toBe(403)
  })
  it('própria Casa ou delegação em outra Regional não autoriza editar evento alheio', async () => {
    const id = await evento({ casaId: casa }),
      outroGestor = await usuario(casa, 'GESTOR_AGENDA', 'REGIONAL', outraReg)
    for (const u of [autor, outroGestor])
      expect((await req(u, `/eventos/${id}`, 'PATCH', { titulo: 'Intrusão' })).status).toBe(403)
    const gestor = await usuario(casa, 'GESTOR_AGENDA', 'SETOR', setor)
    expect((await req(gestor, `/eventos/${id}`, 'PATCH', { titulo: 'Autorizado' })).status).toBe(
      200
    )
  })
  it('gestor não usa a própria Casa para mover evento alheio para fora da delegação', async () => {
    const gestor = await usuario(casa, 'GESTOR_AGENDA', 'REGIONAL', outraReg)
    const id = await evento({ casaId: casaOutraReg })
    expect((await req(gestor, `/eventos/${id}`, 'PATCH', { casaId: casa })).status).toBe(403)
    expect(
      (await req(gestor, `/eventos/${id}`, 'PATCH', { titulo: 'Dentro da delegação' })).status
    ).toBe(200)
  })

  it('autor mantém gestão do evento pessoal original quando muda de Casa', async () => {
    const id = await evento(
      { casaId: casa },
      { pessoal: true, criadorMembroId: autor.id, organizadorMembroId: autor.id }
    )
    sqlite.prepare('UPDATE membros SET casa_id = ? WHERE id = ?').run(casaOutraReg, autor.id)
    expect(
      (await req(autor, `/eventos/${id}`, 'PATCH', { titulo: 'Pessoal preservado' })).status
    ).toBe(200)
    expect((await req(autor, `/eventos/${id}`, 'PATCH', { casaId: casaOutraAdm })).status).toBe(403)
  })

  it('convocação não permite contornar a restrição de gestão de evento alheio', async () => {
    const id = await evento({ casaId: casa })
    expect((await req(autor, '/convocacoes', 'POST', { eventoId: id })).status).toBe(403)
    const convocacaoId = uuid()
    await db.insert(s.convocacoes).values({ id: convocacaoId, eventoId: id, status: 'RASCUNHO' })
    for (const path of [
      `/convocacoes/${convocacaoId}`,
      `/convocacoes/${convocacaoId}/funcoes`,
      `/convocacoes/${convocacaoId}/destinatarios`,
    ])
      expect((await req(autor, path)).status).toBe(403)
    expect(await (await req(autor, '/convocacoes')).json()).toEqual([])
  })
  it('API distingue consulta de gestão para destinatários', async () => {
    const id = await evento({ casaId: casa }),
      convocacaoId = uuid()
    await db.insert(s.convocacoes).values({ id: convocacaoId, eventoId: id, status: 'PUBLICADA' })
    await db
      .insert(s.convocacaoDestinatarios)
      .values({ id: uuid(), convocacaoId, membroId: autor.id })
    const data = (await (await req(autor, '/eventos')).json()) as any[]
    expect(data[0]).toMatchObject({ id, podeGerenciar: false })
    expect(await (await req(colega, `/eventos/${id}`)).json()).toMatchObject({
      podeGerenciar: true,
    })
  })
  it('rejeita pessoal fora de Casa, transferência e conversão; cancelar remove da agenda', async () => {
    const base = {
      titulo: 'Pessoal',
      modalidade: 'ONLINE',
      ...horario,
      urlOnline: 'https://example.org',
      pessoal: true,
    }
    expect((await req(master, '/eventos', 'POST', { ...base, regionalId: reg })).status).toBe(400)
    expect(
      (
        await req(autor, '/eventos', 'POST', {
          ...base,
          casaId: casa,
          organizadorMembroId: colega.id,
        })
      ).status
    ).toBe(403)
    const id = await evento(
      { casaId: casa },
      { pessoal: true, criadorMembroId: autor.id, organizadorMembroId: autor.id }
    )
    expect((await req(autor, `/eventos/${id}`, 'PATCH', { pessoal: false })).status).toBe(409)
    expect(
      (await req(autor, `/eventos/${id}`, 'PATCH', { organizadorMembroId: colega.id })).status
    ).toBe(403)
    expect((await req(master, '/convocacoes', 'POST', { eventoId: id })).status).toBe(409)
    expect((await req(autor, `/eventos/${id}/cancelar`, 'POST', { expectedInicioEm: horario.inicioEm })).status).toBe(200)
    expect(await (await req(autor, '/minha-agenda')).json()).toEqual([])
  })
  it('pessoal participa dos conflitos e priorização sem RSVP', async () => {
    const id = await evento({ casaId: casa }, { pessoal: true, criadorMembroId: autor.id })
    await evento({ casaId: casa }, { pessoal: true, criadorMembroId: autor.id })
    const agenda = (await (await req(autor, '/minha-agenda')).json()) as any[]
    expect(agenda.every(e => e.conflito?.tipo === 'SOBREPOSICAO')).toBe(true)
    expect((await req(autor, `/minha-agenda/prioridade/${id}`, 'POST', {})).status).toBe(200)
  })
})

it('migração preserva público, recupera autoria e impede pessoal inválido ou convocação', () => {
  const sqlite = new Database(':memory:')
  try {
    sqlite.exec(
      `CREATE TABLE membros (id text PRIMARY KEY); CREATE TABLE eventos (id text PRIMARY KEY, organizador_membro_id text, serie_recorrencia_id text, casa_id text, ativo integer); CREATE TABLE auditoria_logs (recurso_tipo text, recurso_id text, acao text, ator_membro_id text, criado_em text, id text); CREATE TABLE convocacoes (id text PRIMARY KEY, evento_id text); INSERT INTO membros VALUES ('autor'), ('organizador'); INSERT INTO eventos VALUES ('antigo', 'organizador', NULL, 'casa', 1), ('serie', NULL, 's1', 'casa', 1); INSERT INTO auditoria_logs VALUES ('EVENTO', 'antigo', 'EVENTO_CRIADO', 'autor', '2026-01-01', 'a1'), ('SERIE_RECORRENCIA', 's1', 'SERIE_RECORRENCIA_CRIADA', 'autor', '2026-01-01', 'a2');`
    )
    sqlite.exec(
      readFileSync(new NodeURL('../../drizzle/0042_eventos_pessoais.sql', import.meta.url), 'utf8')
    )
    expect(
      sqlite.prepare('SELECT id, pessoal, criador_membro_id FROM eventos ORDER BY id').all()
    ).toEqual([
      { id: 'antigo', pessoal: 0, criador_membro_id: 'autor' },
      { id: 'serie', pessoal: 0, criador_membro_id: 'autor' },
    ])
    expect(() => sqlite.exec("INSERT INTO eventos (id, pessoal) VALUES ('invalido', 1)")).toThrow(
      'EVENTO_PESSOAL_INVALIDO'
    )
    sqlite.exec("UPDATE eventos SET pessoal = 1 WHERE id = 'antigo'")
    expect(() => sqlite.exec("INSERT INTO convocacoes VALUES ('c1', 'antigo')")).toThrow(
      'EVENTO_PESSOAL_SEM_CONVOCACAO'
    )
  } finally {
    sqlite.close()
  }
})
