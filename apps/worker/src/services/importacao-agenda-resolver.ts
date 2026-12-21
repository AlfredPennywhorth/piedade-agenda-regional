import { EventoCreate, SerieCreate, validarLinhasAgenda2027 } from '@piedade/shared'

type Registro = ReturnType<typeof validarLinhasAgenda2027>['registros'][number]
type Escopo = 'REGIONAL' | 'ADMINISTRACAO' | 'SETOR' | 'CASA' | 'GRUPO_TRABALHO'
type Tipo = Escopo | 'LOCAL' | 'ESPACO' | 'PA' | 'TIPO_REUNIAO' | 'MEMBRO' | 'FUNCAO'
export type ReferenciaImportacao = {
  id: string
  tipo: Tipo
  nome: string
  codigo?: string | null
  caminho?: string | null
  ativo: boolean
  paiId?: string | null
}
export type ContextoResolucao = {
  // O catálogo e os callbacks devem ser construídos exclusivamente no servidor.
  catalogo: readonly ReferenciaImportacao[]
  podeUsarReferencia: (ref: ReferenciaImportacao) => boolean
  podeOrganizar?: (membroId: string, escopo: Escopo | null, escopoId: string | null, abrangencia: string) => boolean
  podeCriar: (escopo: Escopo | null, id: string | null, abrangencia: string) => boolean
}
type Erro = { linha: number; campo: string; mensagem: string }
const LIMITE_FUNCOES_POR_LINHA = 80 // mesmo teto da projeção de público
const LIMITE_DIAGNOSTICOS_POR_LINHA = 10

const camposEscopo = {
  REGIONAL: 'regionalId', ADMINISTRACAO: 'administracaoId', SETOR: 'setorId',
  CASA: 'casaId', GRUPO_TRABALHO: 'grupoTrabalhoId',
} as const

const normalizar = (s: string) => s.normalize('NFC').trim().toLocaleLowerCase('pt-BR')
// Preserva a ordem e todos os candidatos, inclusive homônimos e aliases.
export function indexarCatalogoImportacao(catalogo: readonly ReferenciaImportacao[]) {
  const indice = new Map<Tipo, Map<string, ReferenciaImportacao[]>>()
  for (const ref of catalogo) {
    let tipo = indice.get(ref.tipo)
    if (!tipo) { tipo = new Map(); indice.set(ref.tipo, tipo) }
    const chaves = new Set([ref.id, ref.nome, ref.codigo, ref.caminho]
      .filter((v): v is string => typeof v === 'string').map(normalizar))
    for (const chave of chaves) {
      const candidatos = tipo.get(chave)
      if (candidatos) candidatos.push(ref)
      else tipo.set(chave, [ref])
    }
  }
  return indice
}
type IndiceCatalogo = ReturnType<typeof indexarCatalogoImportacao>

const texto = (r: Registro, campo: string) => {
  const v = r.campos[campo]
  return typeof v === 'string' ? v.trim() : ''
}

// Resolução pura, sem I/O. Não é uma autorização HTTP nem substitui a
// revalidação server-side dos cadastros, permissões e conflitos na confirmação.
export function resolverRegistroAgenda2027(r: Registro, ctx: ContextoResolucao, indice?: IndiceCatalogo) {
  const erros: Erro[] = []
  const erro = (campo: string, mensagem: string) => {
    if (erros.length >= LIMITE_DIAGNOSTICOS_POR_LINHA) return
    erros.push({ linha: r.linha, campo, mensagem: erros.length === LIMITE_DIAGNOSTICOS_POR_LINHA - 1
      ? 'Limite de diagnósticos da linha atingido; corrija os erros e analise novamente' : mensagem })
  }
  if (r.funcoes.length > LIMITE_FUNCOES_POR_LINHA) {
    erro('Funções convocadas', 'Limite de 80 funções por linha excedido')
    return { registro: null, erros }
  }
  const indiceAtual = indice ?? indexarCatalogoImportacao(ctx.catalogo)
  function resolver(tipo: Tipo, valor: string, campo: string, paiId?: string) {
    if (!valor) return null
    const chave = normalizar(valor)
    const candidatos = (indiceAtual.get(tipo)?.get(chave) ?? []).filter(ref =>
      ref.ativo && (paiId === undefined || ref.paiId === paiId)
    )
    const unicos = [...new Map(candidatos.map(ref => [ref.id, ref])).values()]
    if (unicos.length !== 1 || !ctx.podeUsarReferencia(unicos[0])) {
      // Não distinguir inexistência, ambiguidade ou falta de acesso na resposta.
      erro(campo, 'Referência indisponível ou não inequívoca; confira o código ou caminho autorizado')
      return null
    }
    return unicos[0].id
  }
  const abrangencia = texto(r, 'Abrangência')
  const escopoTexto = texto(r, 'Escopo tipo')
  const escopo = abrangencia === 'TERRITORIAL' && Object.prototype.hasOwnProperty.call(camposEscopo, escopoTexto)
    ? escopoTexto as Escopo : null
  const escopoId = escopo ? resolver(escopo, texto(r, 'Escopo nome / caminho'), 'Escopo nome / caminho') : null
  if ((abrangencia === 'TERRITORIAL' && !escopoId) || !ctx.podeCriar(escopo, escopoId, abrangencia)) {
    erro('Escopo nome / caminho', 'Evento não autorizado ou escopo inválido')
    return { registro: null, erros }
  }
  const localId = resolver('LOCAL', texto(r, 'Local'), 'Local')
  const espacoId = localId ? resolver('ESPACO', texto(r, 'Espaço'), 'Espaço', localId) : null
  if (!localId && texto(r, 'Espaço')) erro('Espaço', 'Local válido obrigatório')
  const paId = escopo === 'SETOR' && escopoId
    ? resolver('PA', texto(r, 'Ponto de atendimento'), 'Ponto de atendimento', escopoId) : null
  if (texto(r, 'Ponto de atendimento') && !paId && escopo !== 'SETOR') erro('Ponto de atendimento', 'PA exige Setor')
  const tipoId = resolver('TIPO_REUNIAO', texto(r, 'Tipo reunião'), 'Tipo reunião')
  const organizadorId = resolver('MEMBRO', texto(r, 'Organizador'), 'Organizador')
  if (organizadorId && ctx.podeOrganizar && !ctx.podeOrganizar(organizadorId, escopo, escopoId, abrangencia)) {
    erro('Organizador', 'Referência indisponível ou não inequívoca; confira o código ou caminho autorizado')
  }
  const idsFuncoes = new Set<string>()
  for (const f of r.funcoes) {
    if (erros.length >= LIMITE_DIAGNOSTICOS_POR_LINHA - 1) {
      erro('Funções convocadas', 'Limite de diagnósticos')
      break
    }
    const id = resolver('FUNCAO', f, 'Funções convocadas')
    if (id !== null) idsFuncoes.add(id)
  }
  const funcaoIds = [...idsFuncoes]
  if (erros.length) return { registro: null, erros }
  const base = {
    titulo: texto(r, 'Título'), descricao: texto(r, 'Descrição') || null,
    pauta: texto(r, 'Pauta') || null, observacoes: texto(r, 'Observações evento') || null,
    modalidade: texto(r, 'Modalidade'), localId, espacoId,
    urlOnline: texto(r, 'URL online') || null, organizadorMembroId: organizadorId,
    ...(escopo && escopoId ? { [camposEscopo[escopo]]: escopoId } : {}),
  }
  const unica = texto(r, 'Recorrência') === 'UNICA'
  // O modelo é restrito ao calendário civil de 2027 em São Paulo (UTC-03).
  const iso = (h: string) => new Date(r.dataInicio + 'T' + h + ':00-03:00').toISOString()
  const resultado = unica ? EventoCreate.safeParse({
    ...base, inicioEm: iso(r.horarioInicio), fimEm: iso(r.horarioFim),
    abrangencia, pontoAtendimentoId: paId, tipoReuniaoId: tipoId,
    destinoUf: texto(r, 'UF destino') || null, destinoPaisCodigo: texto(r, 'País ISO2') || null,
    destinoCidadeLocal: texto(r, 'Cidade / local destino') || null,
  }) : SerieCreate.safeParse({
    ...base, frequencia: texto(r, 'Recorrência'), intervalo: 1,
    dataInicio: r.dataInicio, dataFim: r.dataFimSerie,
    horarioInicio: r.horarioInicio, horarioFim: r.horarioFim,
    diaSemana: r.diaSemana, diaMes: r.diaMes, posicaoSemanaMes: r.posicaoSemanaMes,
  })
  if (!resultado.success) {
    for (const issue of resultado.error.issues) erro(issue.path.join('.') || 'Evento', issue.message)
    return { registro: null, erros }
  }
  return { registro: { linha: r.linha, codigo: r.codigo, tipo: unica ? 'EVENTO' : 'SERIE',
    payload: resultado.data, grupoAlternativo: texto(r, 'Grupo alternativo') || null,
    convocacao: funcaoIds.length ? { status: 'RASCUNHO' as const, funcaoIds, observacoes: texto(r, 'Observações convocação') || null } : null,
  }, erros }
}
