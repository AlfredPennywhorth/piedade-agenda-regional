import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { authMiddleware, type Variables } from '../middleware/auth'
import { CABECALHO_AGENDA_2027, validarLinhasAgenda2027 } from '@piedade/shared'
import { carregarCompromissosImportacao, LimiteCompromissosExistentes } from '../services/importacao-agenda-existentes'
import { carregarCatalogoImportacao } from '../services/importacao-agenda-catalogo'
import { LimitePublicoImportacao, LimiteAnaliseImportacao } from '../services/importacao-agenda-conflitos'
import { prepararPreviaAgenda2027ComPublico, validarEntradaPrevia } from '../services/importacao-agenda-previa'

export const importacaoAgendaRouter = new Hono<{ Variables: Variables }>()
importacaoAgendaRouter.use('*', authMiddleware)
importacaoAgendaRouter.post('/previa', bodyLimit({
  maxSize: 4 * 1024 * 1024,
  onError: c => c.json({ error: 'Arquivo de entrada excede limite' }, 413),
}), async c => {
  let entrada: ReturnType<typeof validarEntradaPrevia>
  try {
    entrada = validarEntradaPrevia(await c.req.json())
  } catch {
    return c.json({ error: 'Entrada de importação inválida' }, 400)
  }
  const estrutural = validarLinhasAgenda2027(entrada.cabecalho, entrada.linhas)
  if (estrutural.erros.length) return c.json({ erros: estrutural.erros, confirmacaoDisponivel: false }, 400)
  const tipos = ['REGIONAL', 'ADMINISTRACAO', 'SETOR', 'CASA', 'GRUPO_TRABALHO'] as const
  const pedidos = estrutural.registros.flatMap(r => {
    const escopo = r.campos['Escopo tipo']
    const tipo = typeof escopo === 'string' ? tipos.find(t => t === escopo.trim()) : undefined
    const valor = r.campos['Escopo nome / caminho']
    return tipo && typeof valor === 'string' ? [{ tipo, valor }] : []
  })
  try {
    const contexto = await carregarCatalogoImportacao(c.get('db'), c.get('membroId'), pedidos)
    const existentes = await carregarCompromissosImportacao(c.get('db'), c.get('contextoPermissoes'))
    // Consulta limitada aos eventos visíveis; não certifica ausência global de conflitos.
    // Eventos sem convocação publicada continuam com público desconhecido.
    const previa = await prepararPreviaAgenda2027ComPublico(c.get('db'), { cabecalho: [...CABECALHO_AGENDA_2027], linhas: entrada.linhas }, contexto, existentes)
    return c.json({ ...previa, conflitosExistentesVerificados: false, compromissosVisiveisConsultados: true, publicoIncompleto: true })
  } catch (e) {
    if (e instanceof LimiteCompromissosExistentes) return c.json({ error: e.message, code: e.code, confirmacaoDisponivel: false }, 400)
    if (e instanceof LimitePublicoImportacao) return c.json({ error: e.message, code: 'LIMITE_PUBLICO_IMPORTACAO', confirmacaoDisponivel: false }, 400)
    if (e instanceof LimiteAnaliseImportacao) return c.json({ error: e.message, code: 'LIMITE_ANALISE_IMPORTACAO', confirmacaoDisponivel: false }, 400)
    return c.json({ error: 'Não foi possível preparar a importação', confirmacaoDisponivel: false }, 500)
  }
})
