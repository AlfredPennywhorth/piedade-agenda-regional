// Database errors may contain SQL and bound values. Never return those messages to clients.
export function causaErro(err: unknown): string {
  const visited = new Set<object>()
  let current: unknown = err
  while (typeof current === 'object' && current !== null && !visited.has(current)) {
    visited.add(current)
    const { message, cause } = current as { message?: unknown; cause?: unknown }
    if (cause == null) {
      return typeof message === 'string' && !/^Failed query:/i.test(message) ? message : ''
    }
    current = cause
  }
  return ''
}

// Only use this for internal classification, never as a public error message.
export function erroContem(err: unknown, marker: string): boolean {
  return causaErro(err).includes(marker)
}

export function erroPublico(err: unknown, fallback = 'Não foi possível concluir a operação'): string {
  return err instanceof SyntaxError ? 'JSON inválido' : fallback
}
