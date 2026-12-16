import { validarLinhasAgenda2027 } from '@piedade/shared'
import { validarEntradaPrevia } from './importacao-agenda-previa'
import { indexarCatalogoImportacao, resolverRegistroAgenda2027, type ContextoResolucao } from './importacao-agenda-resolver'
import { expandirImportacao, detectarAchadosImportacao, type OcorrenciaImportacao } from './importacao-agenda-conflitos'
import { planejarPersistenciaAgenda2027 } from './importacao-agenda-plano'
import { digestIdentidadeImportacao } from './importacao-agenda-identidade'

type Resolvido = NonNullable<ReturnType<typeof resolverRegistroAgenda2027>['registro']>
type ContextoAtual = {
  atorId: string
  namespace: string
  resolucao: ContextoResolucao
  existentes: readonly OcorrenciaImportacao[]
  projetarPublico: (r: Resolvido) => Promise<readonly string[] | null>
  // Apenas uma fonte institucional completa pode afirmar esta condição.
  coberturaIntegral: boolean
}

// Ensaio sem escrita: não recebe autorização ou catálogo do corpo HTTP.
// O chamador deverá obter contexto atual no servidor e proteger a mesma
// versão do estado no batch atômico. Ainda não existe esse gate de produção.
export async function revalidarPlanoInterno(entrada: unknown, contexto: ContextoAtual, digestEsperado: string,
  modo: 'NOVA_GRAVACAO' | 'RECUPERAR_RECIBO' = 'NOVA_GRAVACAO') {
  const negar = (motivo: string) => ({ aptoParaEnsaio: false as const, motivo, confirmacaoDisponivel: false as const })
  try {
    if (!/^[a-f0-9]{64}$/.test(digestEsperado)) return negar('DIGEST_INVALIDO')
    const celulas = validarEntradaPrevia(entrada)
    const estrutural = validarLinhasAgenda2027(celulas.cabecalho, celulas.linhas)
    if (estrutural.erros.length || !estrutural.registros.length) return negar('ESTRUTURA_INVALIDA')
    const resolvidos: Resolvido[] = []
    const publicos = new Map<number, string[]>()
    let total = 0
    const indice = indexarCatalogoImportacao(contexto.resolucao.catalogo)
    for (const linha of estrutural.registros) {
      const r = resolverRegistroAgenda2027(linha, contexto.resolucao, indice)
      if (!r.registro || r.erros.length) return negar('REFERENCIA_OU_PERMISSAO_INVALIDA')
      resolvidos.push(r.registro)
      const publico = await contexto.projetarPublico(r.registro)
      if (publico === null) return negar('PUBLICO_INCOMPLETO')
      const ids = [...new Set(publico)].sort()
      total += ids.length
      if (total > 100000) return negar('LIMITE_PUBLICO')
      publicos.set(linha.linha, ids)
    }
    // Um recibo confirmado não é uma nova gravação. O chamador de laboratório
    // deve validar a existência e o digest do recibo e a versão antes de retorná-lo.
    if (modo === 'NOVA_GRAVACAO') {
      if (!contexto.coberturaIntegral) return negar('COBERTURA_INCOMPLETA')
      const ocorrencias = expandirImportacao(resolvidos).map(o => ({ ...o, membrosIds: publicos.get(o.linha!) }))
      const conflitos = detectarAchadosImportacao(ocorrencias, contexto.existentes)
      if (conflitos.publicoIncompleto) return negar('PUBLICO_INCOMPLETO')
      if (conflitos.achados.length) return negar('CONFLITOS_PENDENTES')
    }
    const plano = planejarPersistenciaAgenda2027(resolvidos, contexto.atorId)
    const digest = await digestIdentidadeImportacao({
      atorId: contexto.atorId, namespace: contexto.namespace,
      celulas,
      plano: JSON.parse(JSON.stringify({ plano, publicos: [...publicos] })),
    })
    if (digest !== digestEsperado) return negar('PREVIA_DESATUALIZADA')
    return { aptoParaEnsaio: true as const, confirmacaoDisponivel: false as const, resolvidos }
  } catch {
    return negar('REVALIDACAO_INDISPONIVEL')
  }
}

// A resposta pública de ensaio não expõe os registros internos.
export async function revalidarPlanoImportacao(entrada: unknown, contexto: ContextoAtual, digestEsperado: string) {
  const resultado = await revalidarPlanoInterno(entrada, contexto, digestEsperado)
  if (!resultado.aptoParaEnsaio) return resultado
  return { aptoParaEnsaio: true as const, confirmacaoDisponivel: false as const }
}
