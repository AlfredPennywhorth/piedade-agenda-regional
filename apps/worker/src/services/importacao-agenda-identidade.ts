// Contrato experimental, não utilizado por rotas de confirmação.
// O digest identifica conteúdo, não concede autorização.
export const VERSAO_IDENTIDADE_IMPORTACAO = 'agenda-2027/v1' as const
type Valor = null | boolean | string | number | readonly Valor[] | { readonly [key: string]: Valor }

export function serializarIdentidade(valor: Valor): string {
  if (valor === null || typeof valor === 'boolean' || typeof valor === 'string') return JSON.stringify(valor)
  if (typeof valor === 'number') {
    if (!Number.isFinite(valor)) throw new Error('Número inválido na identidade')
    return JSON.stringify(valor)
  }
  if (Array.isArray(valor)) return '[' + valor.map(serializarIdentidade).join(',') + ']'
  const obj = valor as { readonly [key: string]: Valor }
  return '{' + Object.keys(obj).sort().map(k => JSON.stringify(k) + ':' + serializarIdentidade(obj[k])).join(',') + '}'
}

export async function digestIdentidadeImportacao(dados: {
  namespace: string
  atorId: string
  celulas: Valor
  plano: Valor
}): Promise<string> {
  if (!dados.namespace.trim() || !dados.atorId.trim()) throw new Error('Identidade incompleta')
  const bytes = new TextEncoder().encode(serializarIdentidade({
    versao: VERSAO_IDENTIDADE_IMPORTACAO,
    namespace: dados.namespace,
    atorId: dados.atorId,
    celulas: dados.celulas,
    plano: dados.plano,
  }))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}
