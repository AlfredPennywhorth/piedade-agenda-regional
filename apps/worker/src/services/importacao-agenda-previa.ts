import { CABECALHO_AGENDA_2027, LIMITE_LINHAS_AGENDA_2027, excedeLimiteTextoAgenda2027, validarLinhasAgenda2027 } from '@piedade/shared'
import { indexarCatalogoImportacao, resolverRegistroAgenda2027, type ContextoResolucao } from './importacao-agenda-resolver'
import { expandirImportacao, detectarAchadosImportacao, LIMITE_OCORRENCIAS_IMPORTACAO, LimitePublicoImportacao, LimiteAnaliseImportacao, SerieSemOcorrencias, type OcorrenciaImportacao } from './importacao-agenda-conflitos'

import { projetarDestinatariosImportacao, ErroProjecaoImportacao, PaIndisponivelImportacao } from './importacao-agenda-elegibilidade'

type Resolvido = NonNullable<ReturnType<typeof resolverRegistroAgenda2027>['registro']>

type Celula = string | number | null

// Somente dados de células. Nenhuma permissão, ID resolvido ou projeção
// de público recebida do cliente é aceita como contexto de confiança.
export function validarEntradaPrevia(entrada: unknown): { cabecalho: Celula[]; linhas: Celula[][] } {
  if (!entrada || typeof entrada !== 'object' || Array.isArray(entrada)) throw new Error('Entrada de importação inválida')
  const obj = entrada as Record<string, unknown>
  if (Object.keys(obj).some(k => k !== 'cabecalho' && k !== 'linhas')) throw new Error('Campos de entrada não permitidos')
  const { cabecalho, linhas } = obj
  const largura = CABECALHO_AGENDA_2027.length
  if (!Array.isArray(cabecalho) || cabecalho.length !== largura ||
      !Array.isArray(linhas) || linhas.length > LIMITE_LINHAS_AGENDA_2027) throw new Error('Dimensões de importação inválidas')
  function linha(v: unknown): Celula[] {
    if (!Array.isArray(v) || v.length > largura) throw new Error('Linha de importação inválida')
    return Array.from(v, (c: unknown) => {
      if (c === null || (typeof c === 'number' && Number.isFinite(c))) return c
      if (typeof c !== 'string' || c.length > 10000) throw new Error('Célula de importação inválida')
      return c
    })
  }
  const resultado = { cabecalho: linha(cabecalho), linhas: linhas.map(linha) }
  if (excedeLimiteTextoAgenda2027(resultado.cabecalho, resultado.linhas)) throw new Error('Limite de texto da importação excedido')
  return resultado
}

// Serviço puro, não é uma rota HTTP. O chamador autenticado deverá construir
// contexto e compromissos autorizados no servidor e limitar o corpo HTTP
// antes de decodificar JSON. Não retorna payloads resolvidos ou IDs privados.
export function prepararPreviaAgenda2027(entrada: unknown, contexto: ContextoResolucao,
  existentes: readonly OcorrenciaImportacao[]) {
  return montarPrevia(resolverEntrada(entrada, contexto), existentes)
}

function resolverEntrada(entrada: unknown, contexto: ContextoResolucao) {
  const { cabecalho, linhas } = validarEntradaPrevia(entrada)
  const estrutural = validarLinhasAgenda2027(cabecalho, linhas)
  const erros = [...estrutural.erros]
  const resolvidos: Resolvido[] = []
  const indice = indexarCatalogoImportacao(contexto.catalogo)
  for (const r of estrutural.registros) {
    const resultado = resolverRegistroAgenda2027(r, contexto, indice)
    erros.push(...resultado.erros)
    if (resultado.registro) resolvidos.push(resultado.registro)
  }
  return { erros, resolvidos }
}

// Projeta uma vez por linha, não por ocorrência de série. Identificadores
// ficam no servidor. Sem convocação, não presumir público inexistente.
export async function prepararPreviaAgenda2027ComPublico(db: any, entrada: unknown, contexto: ContextoResolucao,
  existentes: readonly OcorrenciaImportacao[]) {
  const dados = resolverEntrada(entrada, contexto)
  const publicos = new Map<number, string[]>()
  const validos: Resolvido[] = []
  let total = 0
  for (const r of dados.resolvidos) {
    if (r.convocacao) {
      let publico: string[]
      try {
        publico = await projetarDestinatariosImportacao(db, r.payload, r.convocacao.funcaoIds)
      } catch (e) {
        if (!(e instanceof ErroProjecaoImportacao)) throw e
        dados.erros.push(e instanceof PaIndisponivelImportacao
          ? { linha: r.linha, campo: 'Ponto de atendimento', mensagem: e.message }
          : { linha: r.linha, campo: 'Funções convocadas', mensagem: 'Não foi possível projetar os destinatários elegíveis' })
        continue
      }
      // O orçamento agregado é do lote inteiro, não um erro localizado.
      if (total + publico.length > 100000) throw new LimitePublicoImportacao()
      total += publico.length
      publicos.set(r.linha, publico)
    }
    validos.push(r)
  }
  return montarPrevia({ erros: dados.erros, resolvidos: validos }, existentes, publicos)
}

function montarPrevia({ erros, resolvidos }: ReturnType<typeof resolverEntrada>, existentes: readonly OcorrenciaImportacao[],
  publicos = new Map<number, string[]>()) {
  const ocorrencias: OcorrenciaImportacao[] = []
  const validos: Resolvido[] = []
  for (const r of resolvidos) {
    let expandidas: OcorrenciaImportacao[]
    try {
      expandidas = expandirImportacao([r])
    } catch (e) {
      if (!(e instanceof SerieSemOcorrencias)) throw e
      erros.push({ linha: r.linha, campo: 'Recorrência', mensagem: 'Série sem ocorrências no período informado' })
      continue
    }
    if (ocorrencias.length + expandidas.length > LIMITE_OCORRENCIAS_IMPORTACAO) throw new LimiteAnaliseImportacao('Limite de ocorrências da importação excedido')
    for (const o of expandidas) ocorrencias.push({ ...o, membrosIds: publicos.get(r.linha) })
    validos.push(r)
  }
  const conflitos = detectarAchadosImportacao(ocorrencias, existentes)
  return {
    erros,
    linhasValidas: validos.map(r => ({ linha: r.linha, tipo: r.tipo, possuiConvocacao: r.convocacao !== null })),
    totalOcorrencias: ocorrencias.length,
    achados: conflitos.achados,
    publicoIncompleto: conflitos.publicoIncompleto,
    // A prévia não é autorização de gravação. Mesmo sem erros,
    // confirmação, projeção de público e revalidação são etapas separadas.
    confirmacaoDisponivel: false as const,
  }
}
