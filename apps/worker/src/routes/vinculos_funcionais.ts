import { Hono } from 'hono'
import { and, eq, gt, inArray, sql } from 'drizzle-orm'
import {
  administracoes,
  casas,
  convocacaoDestinatarioEvidencias,
  convocacaoDestinatarios,
  convocacaoFuncoes,
  convocacoes,
  eventos,
  funcoes,
  gruposTrabalho,
  participacoesGruposTrabalho,
  preCadastrosMinisteriais,
  membros,
  regionais,
  setores,
  vinculosFuncionais,
} from '../db/schema'
import { CreateVinculoFuncionalSchema, UpdateVinculoFuncionalSchema } from '@piedade/shared'
import { authMiddleware } from '../middleware/auth'
import { eMasterSistema, obterRegionalDoEscopo, regionaisAdministradas } from '../security/permissoes'
import { executarOperacaoComAudit, executarOperacaoComAudits } from '../services/auditoria'
import { queriesSincronizacaoGtAtual } from '../services/sincronizacao-gt'

export const vinculosFuncionaisRouter = new Hono<any>()

vinculosFuncionaisRouter.use('*', authMiddleware)

const vinculoDetalhadoSelect = {
  id: vinculosFuncionais.id,
  membroId: vinculosFuncionais.membroId,
  funcaoId: vinculosFuncionais.funcaoId,
  regionalId: vinculosFuncionais.regionalId,
  administracaoId: vinculosFuncionais.administracaoId,
  setorId: vinculosFuncionais.setorId,
  casaId: vinculosFuncionais.casaId,
  grupoTrabalhoId: vinculosFuncionais.grupoTrabalhoId,
  ativo: vinculosFuncionais.ativo,
  createdAt: vinculosFuncionais.createdAt,
  updatedAt: vinculosFuncionais.updatedAt,
  membro: {
    nome: membros.nome,
  },
  funcao: {
    nome: funcoes.nome,
  },
  regional: {
    nome: regionais.nome,
  },
  administracao: {
    nome: administracoes.nome,
  },
  setor: {
    nome: setores.nome,
  },
  casa: {
    nome: casas.nome,
  },
  grupoTrabalho: {
    nome: gruposTrabalho.nome,
  },
}

function selecionarVinculosDetalhados(db: any) {
  return db
    .select(vinculoDetalhadoSelect)
    .from(vinculosFuncionais)
    .leftJoin(membros, eq(vinculosFuncionais.membroId, membros.id))
    .leftJoin(funcoes, eq(vinculosFuncionais.funcaoId, funcoes.id))
    .leftJoin(regionais, eq(vinculosFuncionais.regionalId, regionais.id))
    .leftJoin(administracoes, eq(vinculosFuncionais.administracaoId, administracoes.id))
    .leftJoin(setores, eq(vinculosFuncionais.setorId, setores.id))
    .leftJoin(casas, eq(vinculosFuncionais.casaId, casas.id))
    .leftJoin(gruposTrabalho, eq(vinculosFuncionais.grupoTrabalhoId, gruposTrabalho.id))
}

async function regionalIdDoMembro(db: any, membroId: string): Promise<string | null> {
  const row = await db
    .select({ regionalId: administracoes.regionalId })
    .from(membros)
    .innerJoin(casas, eq(membros.casaId, casas.id))
    .innerJoin(setores, eq(casas.setorId, setores.id))
    .innerJoin(administracoes, eq(setores.administracaoId, administracoes.id))
    .where(eq(membros.id, membroId))
    .get()

  return row?.regionalId ?? null
}

function escopoDoVinculo(vinculo: any): {
  tipo: 'REGIONAL' | 'ADMINISTRACAO' | 'SETOR' | 'CASA' | 'GRUPO_TRABALHO'
  id: string
} | null {
  if (vinculo.regionalId) return { tipo: 'REGIONAL', id: vinculo.regionalId }
  if (vinculo.administracaoId) return { tipo: 'ADMINISTRACAO', id: vinculo.administracaoId }
  if (vinculo.setorId) return { tipo: 'SETOR', id: vinculo.setorId }
  if (vinculo.casaId) return { tipo: 'CASA', id: vinculo.casaId }
  if (vinculo.grupoTrabalhoId) return { tipo: 'GRUPO_TRABALHO', id: vinculo.grupoTrabalhoId }
  return null
}

function eventoCorrespondeAoVinculo(evento: any, vinculo: any, hierarquiaDco: {
  casaId: string; pontoAtendimentoId: string | null; setorId: string; administracaoId: string; regionalId: string
  casaAtiva: boolean; setorAtivo: boolean; administracaoAtiva: boolean; regionalAtiva: boolean
} | null, dcoAutomatico: boolean, escopoGrupo: {
  regionalId: string | null; administracaoId: string | null; setorId: string | null
} | null = null): boolean {
  // Apenas o DCO automático segue a hierarquia da Casa, respeitando os níveis ativos.
  // O evento de Setor não exige Administração ativa; o de Casa exige Casa ativa.
  if (dcoAutomatico) {
    if (!hierarquiaDco || evento.abrangencia !== 'TERRITORIAL' || evento.grupoTrabalhoId) return false
    // Ao cadastrar um DCO após a publicação, só sincronizar convocações do seu PA.
    // Sem PA no evento, mantém a herança territorial normal (Casa/Setor/Regional).
    if (evento.pontoAtendimentoId && evento.pontoAtendimentoId !== hierarquiaDco.pontoAtendimentoId) return false
    if (evento.casaId) return hierarquiaDco.casaAtiva && evento.casaId === hierarquiaDco.casaId
    if (evento.setorId) return hierarquiaDco.casaAtiva && hierarquiaDco.setorAtivo
      && (evento.pontoAtendimentoId
        ? evento.pontoAtendimentoId === hierarquiaDco.pontoAtendimentoId
        : evento.setorId === hierarquiaDco.setorId)
    if (evento.administracaoId) return hierarquiaDco.casaAtiva && hierarquiaDco.setorAtivo
      && hierarquiaDco.administracaoAtiva && evento.administracaoId === hierarquiaDco.administracaoId
    if (evento.regionalId) return hierarquiaDco.casaAtiva && hierarquiaDco.setorAtivo
      && hierarquiaDco.administracaoAtiva && hierarquiaDco.regionalAtiva
      && evento.regionalId === hierarquiaDco.regionalId
    return false
  }
  if (evento.grupoTrabalhoId) {
    if (vinculo.grupoTrabalhoId) return evento.grupoTrabalhoId === vinculo.grupoTrabalhoId
    if (vinculo.regionalId) return escopoGrupo?.regionalId === vinculo.regionalId
    if (vinculo.administracaoId) return escopoGrupo?.administracaoId === vinculo.administracaoId
    if (vinculo.setorId) return escopoGrupo?.setorId === vinculo.setorId
    return false
  }
  if (vinculo.regionalId) return evento.regionalId === vinculo.regionalId
  if (vinculo.administracaoId) return evento.administracaoId === vinculo.administracaoId
  if (vinculo.setorId) return evento.setorId === vinculo.setorId
  if (vinculo.casaId) return evento.casaId === vinculo.casaId
  if (vinculo.grupoTrabalhoId) return false
  return false
}

type SincronizacaoConvocacao = {
  convocacaoId: string
  destinatarioId: string
  destinatarioNovo: boolean
}

export async function prepararSincronizacaoConvocacoes(db: any, vinculo: any, assumirMembroAtivo = false, casaDestinoId?: string, excluirGt = false): Promise<SincronizacaoConvocacao[]> {
  if (!vinculo?.ativo) return []

  if (!assumirMembroAtivo) {
    const membro = await db
      .select({ ativo: membros.ativo })
      .from(membros)
      .where(eq(membros.id, vinculo.membroId))
      .get()
    if (!membro?.ativo) return []
  }

  // Para membros novos ou transferidos, o vínculo ainda não existe no banco.
  // Resolve a Casa de destino diretamente para aplicar a mesma hierarquia da reativação.
  const membroAtual = vinculo.casaId
    ? await db.select({ casaId: membros.casaId }).from(membros)
        .where(eq(membros.id, vinculo.membroId)).get()
    : null
  // Em criação/transferência automática, a Casa de destino ainda pode não estar persistida.
  // Para legado manual, só há herança quando a Casa do vínculo é a Casa atual do membro.
  const dcoElegivel = !!vinculo.casaId && (
    vinculo.origem === 'MEMBRO_AUTOMATICO'
    || ((casaDestinoId ?? membroAtual?.casaId) != null && (casaDestinoId ?? membroAtual?.casaId) === vinculo.casaId)
  )
  const funcaoDco = dcoElegivel
    ? await db.select({ codigo: funcoes.codigo, ativo: funcoes.ativo })
        .from(funcoes).where(eq(funcoes.id, vinculo.funcaoId)).get()
    : null
  const dcoAutomatico = funcaoDco?.codigo === 'DCO' && funcaoDco.ativo
  const casaDco = dcoAutomatico
    ? await db.select({
        casaId: casas.id, pontoAtendimentoId: casas.pontoAtendimentoId, setorId: setores.id,
        administracaoId: administracoes.id, regionalId: administracoes.regionalId,
        casaAtiva: casas.ativo, setorAtivo: setores.ativo, administracaoAtiva: administracoes.ativo,
        regionalAtiva: regionais.ativo,
      }).from(casas)
        .innerJoin(setores, eq(setores.id, casas.setorId))
        .innerJoin(administracoes, eq(administracoes.id, setores.administracaoId))
        .innerJoin(regionais, eq(regionais.id, administracoes.regionalId))
        .where(eq(casas.id, vinculo.casaId)).get()
    : null
  const hierarquiaDco = casaDco ?? null

  const agoraIso = new Date().toISOString()
  const candidatas = await db
    .select({
      convocacaoId: convocacoes.id,
      evento: eventos,
    })
    .from(convocacoes)
    .innerJoin(
      convocacaoFuncoes,
      and(
        eq(convocacaoFuncoes.convocacaoId, convocacoes.id),
        eq(convocacaoFuncoes.funcaoId, vinculo.funcaoId)
      )
    )
    .innerJoin(eventos, eq(convocacoes.eventoId, eventos.id))
    .where(
      and(
        eq(convocacoes.status, 'PUBLICADA'),
        eq(convocacoes.ativo, true),
        eq(eventos.ativo, true),
        gt(eventos.fimEm, agoraIso)
      )
    )
    .all()

  const resultado: SincronizacaoConvocacao[] = []
  const escoposGrupos = new Map<string, {
    regionalId: string | null; administracaoId: string | null; setorId: string | null
  } | null>()
  for (const candidata of candidatas) {
    if (excluirGt && candidata.evento.grupoTrabalhoId) continue
    let escopoGrupo = null
    if (candidata.evento.grupoTrabalhoId) {
      const grupoId = candidata.evento.grupoTrabalhoId
      if (!escoposGrupos.has(grupoId)) {
        const grupo = await db.select({
          regionalId: gruposTrabalho.regionalId,
          administracaoId: gruposTrabalho.administracaoId,
          setorId: gruposTrabalho.setorId,
        }).from(gruposTrabalho).where(and(
          eq(gruposTrabalho.id, grupoId),
          eq(gruposTrabalho.ativo, true),
        )).get()
        escoposGrupos.set(grupoId, grupo ?? null)
      }
      escopoGrupo = escoposGrupos.get(grupoId) ?? null
    }
    if (!eventoCorrespondeAoVinculo(candidata.evento, vinculo, hierarquiaDco, !!dcoAutomatico, escopoGrupo)) continue

    const existente = await db
      .select({ id: convocacaoDestinatarios.id })
      .from(convocacaoDestinatarios)
      .where(
        and(
          eq(convocacaoDestinatarios.convocacaoId, candidata.convocacaoId),
          eq(convocacaoDestinatarios.membroId, vinculo.membroId)
        )
      )
      .get()

    resultado.push({
      convocacaoId: candidata.convocacaoId,
      destinatarioId: existente?.id ?? crypto.randomUUID(),
      destinatarioNovo: !existente,
    })
  }

  return resultado
}

export function queriesSincronizacaoConvocacoes(
  qdb: any,
  vinculo: any,
  sincronizacoes: SincronizacaoConvocacao[],
  agoraIso: string
) {
  const queries: any[] = []

  for (const item of sincronizacoes) {
    if (item.destinatarioNovo) {
      queries.push(
        qdb.insert(convocacaoDestinatarios).values({
          id: item.destinatarioId,
          convocacaoId: item.convocacaoId,
          membroId: vinculo.membroId,
          createdAt: agoraIso,
        })
      )
    }

    queries.push(
      qdb
        .insert(convocacaoDestinatarioEvidencias)
        .values({
          id: crypto.randomUUID(),
          convocacaoDestinatarioId: item.destinatarioId,
          funcaoId: vinculo.funcaoId,
          vinculoFuncionalId: vinculo.id,
          createdAt: agoraIso,
        })
        .onConflictDoNothing()
    )
  }

  return queries
}

function podeEscreverVinculos(contexto: any): boolean {
  return eMasterSistema(contexto) || regionaisAdministradas(contexto).size > 0
}

async function podeAdministrarVinculo(db: any, contexto: any, vinculo: any): Promise<boolean> {
  if (eMasterSistema(contexto)) return true

  const administradas = regionaisAdministradas(contexto)
  if (administradas.size === 0) return false

  const regionalMembro = await regionalIdDoMembro(db, vinculo.membroId)
  if (!regionalMembro || !administradas.has(regionalMembro)) return false

  const escopo = escopoDoVinculo(vinculo)
  if (!escopo) return false

  const regionalEscopo = await obterRegionalDoEscopo(db, escopo.tipo, escopo.id)
  return !!regionalEscopo && administradas.has(regionalEscopo) && regionalEscopo === regionalMembro
}

async function idsEscoposDasRegionaisAdministradas(db: any, contexto: any) {
  const regionaisIds = Array.from(regionaisAdministradas(contexto))
  const administracoesIds: string[] = []
  const setoresIds: string[] = []
  const casasIds: string[] = []
  const gruposTrabalhoIds: string[] = []
  const LIMITE_IDS_D1 = 90

  for (let i = 0; i < regionaisIds.length; i += LIMITE_IDS_D1) {
    const lote = regionaisIds.slice(i, i + LIMITE_IDS_D1)
    if (lote.length === 0) continue

    const adms = await db
      .select({ id: administracoes.id })
      .from(administracoes)
      .where(inArray(administracoes.regionalId, lote))
      .all()
    administracoesIds.push(...adms.map((item: any) => item.id))

    const gts = await db
      .select({ id: gruposTrabalho.id })
      .from(gruposTrabalho)
      .where(inArray(gruposTrabalho.regionalId, lote))
      .all()
    gruposTrabalhoIds.push(...gts.map((item: any) => item.id))
  }

  for (let i = 0; i < administracoesIds.length; i += LIMITE_IDS_D1) {
    const lote = administracoesIds.slice(i, i + LIMITE_IDS_D1)
    const itens = await db
      .select({ id: setores.id })
      .from(setores)
      .where(inArray(setores.administracaoId, lote))
      .all()
    setoresIds.push(...itens.map((item: any) => item.id))
  }

  for (let i = 0; i < setoresIds.length; i += LIMITE_IDS_D1) {
    const lote = setoresIds.slice(i, i + LIMITE_IDS_D1)
    const itens = await db
      .select({ id: casas.id })
      .from(casas)
      .where(inArray(casas.setorId, lote))
      .all()
    casasIds.push(...itens.map((item: any) => item.id))
  }

  return { regionaisIds, administracoesIds, setoresIds, casasIds, gruposTrabalhoIds }
}

export async function listarVinculosVisiveis(
  db: any,
  contexto: any,
  membroId?: string,
  escoposPrecalculados?: Awaited<ReturnType<typeof idsEscoposDasRegionaisAdministradas>>
) {
  if (eMasterSistema(contexto)) {
    const query = selecionarVinculosDetalhados(db)
    return membroId
      ? await query.where(eq(vinculosFuncionais.membroId, membroId)).all()
      : await query.all()
  }

  const porId = new Map<string, any>()
  const incluir = (itens: any[]) => {
    for (const item of itens) porId.set(item.id, item)
  }

  // Usuário comum: somente os próprios vínculos.
  if (!membroId || membroId === contexto.membroId) {
    incluir(
      await selecionarVinculosDetalhados(db)
        .where(eq(vinculosFuncionais.membroId, contexto.membroId))
        .all()
    )
  }

  const administradas = regionaisAdministradas(contexto)
  if (administradas.size === 0) {
    return Array.from(porId.values())
  }

  const escopos = escoposPrecalculados ?? await idsEscoposDasRegionaisAdministradas(db, contexto)
  const LIMITE_IDS_D1 = 90

  const consultarEmLotes = async (coluna: any, ids: string[]) => {
    for (let i = 0; i < ids.length; i += LIMITE_IDS_D1) {
      const lote = ids.slice(i, i + LIMITE_IDS_D1)
      if (lote.length === 0) continue

      const itens = await selecionarVinculosDetalhados(db)
        .where(inArray(coluna, lote))
        .all()

      incluir(
        membroId
          ? itens.filter((item: any) => item.membroId === membroId)
          : itens
      )
    }
  }

  await consultarEmLotes(vinculosFuncionais.regionalId, escopos.regionaisIds)
  await consultarEmLotes(vinculosFuncionais.administracaoId, escopos.administracoesIds)
  await consultarEmLotes(vinculosFuncionais.setorId, escopos.setoresIds)
  await consultarEmLotes(vinculosFuncionais.casaId, escopos.casasIds)
  await consultarEmLotes(vinculosFuncionais.grupoTrabalhoId, escopos.gruposTrabalhoIds)

  return Array.from(porId.values())
}

async function vinculoVisivelParaContexto(db: any, contexto: any, vinculoId: string): Promise<boolean> {
  if (eMasterSistema(contexto)) return true
  const visiveis = await listarVinculosVisiveis(db, contexto)
  return visiveis.some((item: any) => item.id === vinculoId)
}

vinculosFuncionaisRouter.get('/', async (c) => {
  const db = c.get('db')
  const contexto = c.get('contextoPermissoes')
  return c.json(await listarVinculosVisiveis(db, contexto))
})

// Participação canônica em GT; limitar resultado aos membros cujos vínculos já são visíveis.
vinculosFuncionaisRouter.get('/participantes-gt', async (c) => {
  const db = c.get('db')
  const contexto = c.get('contextoPermissoes')
  // Primeiro consultar exatamente os vínculos autorizados pela mesma regra da listagem.
  // Assim, acessos adicionais e GTs indiretos não ampliam a visibilidade.
  const vinculosVisiveis = await listarVinculosVisiveis(db, contexto)
  if (vinculosVisiveis.length === 0) return c.json([])
  // Apenas IDs dos GTs autorizados: evita expandir Casas e Setores por acesso.
  // Mantém a semântica de obterEscoposTerritoriaisVisiveis para GTs.
  const tudo = eMasterSistema(contexto)
  const acessos = contexto.acessosAtivos.filter((acesso: any) => acesso.escopoId)
  const gtsDiretos = new Set<string>(acessos.filter((a: any) => a.escopoTipo === 'GRUPO_TRABALHO').map((a: any) => a.escopoId))
  const regionaisComAcesso = new Set<string>(acessos.filter((a: any) => a.escopoTipo === 'REGIONAL').map((a: any) => a.escopoId))
  const gestores = acessos.filter((a: any) =>
    ['ADMINISTRADOR_SISTEMA', 'GESTOR_AGENDA'].includes(a.perfilCodigo))
  const regionaisGeridas = new Set<string>(gestores.filter((a: any) => a.escopoTipo === 'REGIONAL').map((a: any) => a.escopoId))
  const admsGeridas = new Set<string>(gestores.filter((a: any) => a.escopoTipo === 'ADMINISTRACAO').map((a: any) => a.escopoId))
  const setoresGeridos = new Set<string>(gestores.filter((a: any) => a.escopoTipo === 'SETOR').map((a: any) => a.escopoId))
  const idsGt = new Set<string>(gtsDiretos)
  if (!tudo && (regionaisComAcesso.size || admsGeridas.size || setoresGeridos.size)) {
    const [gts, adms, setoresRows] = await Promise.all([
      db.select({ id: gruposTrabalho.id, regionalId: gruposTrabalho.regionalId,
        administracaoId: gruposTrabalho.administracaoId, setorId: gruposTrabalho.setorId }).from(gruposTrabalho).all(),
      db.select({ id: administracoes.id, regionalId: administracoes.regionalId }).from(administracoes).all(),
      db.select({ id: setores.id, administracaoId: setores.administracaoId }).from(setores).all(),
    ])
    const regionalPorAdm = new Map<string, string>(adms.map((a: any) => [a.id, a.regionalId]))
    const admPorSetor = new Map<string, string>(setoresRows.map((a: any) => [a.id, a.administracaoId]))
    for (const gt of gts) {
      const admId = gt.administracaoId || (gt.setorId ? admPorSetor.get(gt.setorId) : null)
      const regionalId = gt.regionalId || (admId ? regionalPorAdm.get(admId) : null)
      if ((gt.regionalId && regionaisComAcesso.has(gt.regionalId)) ||
          (regionalId && regionaisGeridas.has(regionalId)) ||
          (admId && admsGeridas.has(admId)) ||
          (gt.setorId && setoresGeridos.has(gt.setorId))) idsGt.add(gt.id)
    }
  }
  const membrosVisiveis = new Set<string>(vinculosVisiveis.map((v: any) => v.membroId))
  if (membrosVisiveis.size === 0) return c.json([])
  if (!tudo && idsGt.size === 0) return c.json([])
  // JSON1 oferece um único parâmetro, sem N consultas ou IN com milhares de binds.
  // A autorização de membros permanece a da listagem funcional.
  const participacoes = await db.select({
    grupoTrabalhoId: participacoesGruposTrabalho.grupoTrabalhoId,
    membroId: preCadastrosMinisteriais.membroId,
  }).from(participacoesGruposTrabalho)
    .innerJoin(preCadastrosMinisteriais, eq(participacoesGruposTrabalho.preCadastroMinisterialId, preCadastrosMinisteriais.id))
    .where(and(
      eq(participacoesGruposTrabalho.ativo, true),
      eq(preCadastrosMinisteriais.ativo, true),
      tudo ? undefined : sql`${participacoesGruposTrabalho.grupoTrabalhoId} IN
        (SELECT value FROM json_each(${JSON.stringify([...idsGt])}))`,
    )).all()
  return c.json(participacoes.filter((p: any) => p.membroId && membrosVisiveis.has(p.membroId) &&
    (tudo || idsGt.has(p.grupoTrabalhoId))))
})

vinculosFuncionaisRouter.get('/:id', async (c) => {
  const db = c.get('db')
  const id = c.req.param('id')
  const data = await selecionarVinculosDetalhados(db)
    .where(eq(vinculosFuncionais.id, id))
    .get()
  
  if (!data) return c.json({ error: 'Vínculo funcional não encontrado' }, 404)

  const contexto = c.get('contextoPermissoes')
  if (!(await vinculoVisivelParaContexto(db, contexto, data.id))) {
    return c.json({ error: 'Acesso não autorizado para este vínculo', code: 'FORBIDDEN' }, 403)
  }

  return c.json(data)
})

vinculosFuncionaisRouter.post('/', async (c) => {
  const db = c.get('db')
  if (!podeEscreverVinculos(c.get('contextoPermissoes'))) {
    return c.json({ error: 'Acesso não autorizado para administrar vínculos', code: 'FORBIDDEN' }, 403)
  }

  try {
    const body = await c.req.json()
    const parsed = CreateVinculoFuncionalSchema.parse(body)

    if (!(await podeAdministrarVinculo(db, c.get('contextoPermissoes'), parsed))) {
      return c.json({ error: 'Acesso não autorizado para administrar vínculo neste escopo', code: 'FORBIDDEN' }, 403)
    }
    
    const id = crypto.randomUUID()
    const escopo = escopoDoVinculo(parsed)
    if (!escopo) {
      return c.json({ error: 'O vínculo funcional deve possuir exatamente um escopo institucional.' }, 400)
    }

    const vinculoNovo = { id, ...parsed }
    const agoraIso = new Date().toISOString()
    const sincronizacoes = await prepararSincronizacaoConvocacoes(db, vinculoNovo, false, undefined, true)

    await executarOperacaoComAudit(
      db,
      (qdb) => [
        qdb.insert(vinculosFuncionais).values(vinculoNovo),
        ...queriesSincronizacaoConvocacoes(qdb, vinculoNovo, sincronizacoes, agoraIso),
        ...queriesSincronizacaoGtAtual(qdb, agoraIso, { vinculoId: id }),
      ],
      {
        acao: 'VINCULO_FUNCIONAL_CRIADO',
        atorMembroId: c.get('membroId') || null,
        recursoTipo: 'VINCULO_FUNCIONAL',
        recursoId: id,
        escopoTipo: escopo.tipo,
        escopoId: escopo.id,
        contexto: sql`json_object(
          'membroId', ${parsed.membroId},
          'funcaoId', ${parsed.funcaoId},
          'convocacoesSincronizadas', (SELECT count(DISTINCT d.convocacao_id) FROM ${convocacaoDestinatarioEvidencias} ev
            JOIN ${convocacaoDestinatarios} d ON d.id = ev.convocacao_destinatario_id
            WHERE ev.vinculo_funcional_id = ${id})
        )` as any,
      }
    )
    const result = await db.select().from(vinculosFuncionais).where(eq(vinculosFuncionais.id, id)).get()
    return c.json(result, 201)
  } catch (err: any) {
    if (err.message && err.message.includes('FOREIGN KEY constraint failed')) {
      return c.json({ error: 'Membro, função ou escopo vinculado não existe' }, 400)
    }
    if (err.message && err.message.includes('UNIQUE constraint failed')) {
      return c.json({ error: 'Este vínculo já existe e está ativo neste escopo' }, 400)
    }
    return c.json({ error: err.issues || err.message }, 400)
  }
})

vinculosFuncionaisRouter.patch('/:id', async (c) => {
  const db = c.get('db')
  const id = c.req.param('id')
  if (!podeEscreverVinculos(c.get('contextoPermissoes'))) {
    return c.json({ error: 'Acesso não autorizado para administrar vínculos', code: 'FORBIDDEN' }, 403)
  }

  try {
    const body = await c.req.json()
    const parsed = UpdateVinculoFuncionalSchema.parse(body)
    
    const existing = await db.select().from(vinculosFuncionais).where(eq(vinculosFuncionais.id, id)).get()
    if (!existing) return c.json({ error: 'Vínculo funcional não encontrado' }, 404)

    if (!(await podeAdministrarVinculo(db, c.get('contextoPermissoes'), existing))) {
      return c.json({ error: 'Acesso não autorizado para administrar este vínculo', code: 'FORBIDDEN' }, 403)
    }

    // Validar se o estado resultante possui exatamente um escopo
    // O fallback é explícito com null para que as propriedades undefined no PATCH não preservem
    // valores anteriores de escopo caso outro seja enviado?
    // Exemplo: se eu enviei `regionalId: '...'`, eu quero substituir o escopo atual,
    // então os outros escopos devem virar nulos.
    // O Zod não faz isso automaticamente, então se enviou qualquer escopo, devemos
    // contar como o novo escopo, mas...
    // O usuário instruiu: "validar que o estado RESULTANTE possui exatamente um"
    
    const estadoResultante = {
      regionalId: parsed.regionalId !== undefined ? parsed.regionalId : existing.regionalId,
      administracaoId: parsed.administracaoId !== undefined ? parsed.administracaoId : existing.administracaoId,
      setorId: parsed.setorId !== undefined ? parsed.setorId : existing.setorId,
      casaId: parsed.casaId !== undefined ? parsed.casaId : existing.casaId,
      grupoTrabalhoId: parsed.grupoTrabalhoId !== undefined ? parsed.grupoTrabalhoId : existing.grupoTrabalhoId,
    }

    let preenchidos = 0
    if (estadoResultante.regionalId) preenchidos++
    if (estadoResultante.administracaoId) preenchidos++
    if (estadoResultante.setorId) preenchidos++
    if (estadoResultante.casaId) preenchidos++
    if (estadoResultante.grupoTrabalhoId) preenchidos++

    if (preenchidos !== 1) {
      return c.json({ error: 'O vínculo funcional resultante deve possuir exatamente um escopo institucional.' }, 400)
    }

    const vinculoResultante = {
      ...existing,
      ...parsed,
      membroId: parsed.membroId !== undefined ? parsed.membroId : existing.membroId,
      ...estadoResultante,
    }

    if (!(await podeAdministrarVinculo(db, c.get('contextoPermissoes'), vinculoResultante))) {
      return c.json({ error: 'Acesso não autorizado para mover vínculo para outro escopo', code: 'FORBIDDEN' }, 403)
    }

    const escopoOrigem = escopoDoVinculo(existing)
    const escopoFinal = escopoDoVinculo(vinculoResultante)
    if (!escopoOrigem || !escopoFinal) {
      return c.json({ error: 'O vínculo funcional resultante deve possuir exatamente um escopo institucional.' }, 400)
    }

    const atorMembroId = c.get('membroId') || null
    const camposAlterados = Object.keys(parsed)
    const moveuEscopo = escopoOrigem.tipo !== escopoFinal.tipo || escopoOrigem.id !== escopoFinal.id
    const agoraAtualizacao = new Date().toISOString()

    // Qualquer alteração pelo endpoint administrativo genérico transfere a
    // propriedade do vínculo para o fluxo manual. Assim, um DCO originalmente
    // criado pelo cadastro de Membro deixa de ser descartável na exclusão.
    const atualizacaoManual = {
      ...parsed,
      origem: null,
      updatedAt: agoraAtualizacao,
    }
    const vinculoResultanteManual = {
      ...vinculoResultante,
      origem: null,
    }
    const sincronizacoes = await prepararSincronizacaoConvocacoes(db, vinculoResultanteManual, false, undefined, true)

    if (moveuEscopo) {
      await executarOperacaoComAudits(
        db,
        (qdb) => [
          qdb.update(vinculosFuncionais)
            .set(atualizacaoManual)
            .where(eq(vinculosFuncionais.id, id)),
          ...queriesSincronizacaoConvocacoes(qdb, vinculoResultanteManual, sincronizacoes, agoraAtualizacao),
          ...queriesSincronizacaoGtAtual(qdb, agoraAtualizacao, { vinculoId: id }),
        ],
        [
          {
            acao: 'VINCULO_FUNCIONAL_ATUALIZADO',
            atorMembroId,
            recursoTipo: 'VINCULO_FUNCIONAL',
            recursoId: id,
            escopoTipo: escopoOrigem.tipo,
            escopoId: escopoOrigem.id,
            contexto: {
              camposAlterados,
              movimentoEscopo: 'ORIGEM',
              escopoDestinoTipo: escopoFinal.tipo,
              escopoDestinoId: escopoFinal.id,
            },
          },
          {
            acao: 'VINCULO_FUNCIONAL_ATUALIZADO',
            atorMembroId,
            recursoTipo: 'VINCULO_FUNCIONAL',
            recursoId: id,
            escopoTipo: escopoFinal.tipo,
            escopoId: escopoFinal.id,
            contexto: {
              camposAlterados,
              movimentoEscopo: 'DESTINO',
              escopoOrigemTipo: escopoOrigem.tipo,
              escopoOrigemId: escopoOrigem.id,
            },
          },
        ]
      )
    } else {
      await executarOperacaoComAudit(
        db,
        (qdb) => [
          qdb.update(vinculosFuncionais)
            .set(atualizacaoManual)
            .where(eq(vinculosFuncionais.id, id)),
          ...queriesSincronizacaoConvocacoes(qdb, vinculoResultanteManual, sincronizacoes, agoraAtualizacao),
          ...queriesSincronizacaoGtAtual(qdb, agoraAtualizacao, { vinculoId: id }),
        ],
        {
          acao: 'VINCULO_FUNCIONAL_ATUALIZADO',
          atorMembroId,
          recursoTipo: 'VINCULO_FUNCIONAL',
          recursoId: id,
          escopoTipo: escopoFinal.tipo,
          escopoId: escopoFinal.id,
          contexto: { camposAlterados },
        }
      )
    }
    const updated = await db.select().from(vinculosFuncionais).where(eq(vinculosFuncionais.id, id)).get()
    return c.json(updated)
  } catch (err: any) {
    if (err.message && err.message.includes('FOREIGN KEY constraint failed')) {
      return c.json({ error: 'Membro, função ou escopo vinculado não existe' }, 400)
    }
    if (err.message && err.message.includes('UNIQUE constraint failed')) {
      return c.json({ error: 'Este vínculo já existe e está ativo neste escopo' }, 400)
    }
    return c.json({ error: err.issues || err.message }, 400)
  }
})
