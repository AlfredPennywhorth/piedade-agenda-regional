import { useEffect, useRef, useState } from 'react'
import { excedeLimiteTextoAgenda2027, validarLinhasAgenda2027 } from '@piedade/shared'
import { ApiError, fetchWithAuth } from '../../api/apiClient'
import { ErroLeituraAgenda2027Xlsx, extrairCelulasAgenda2027Xlsx } from '../../services/importacao-agenda-xlsx'

type Erro = { linha: number; campo: string; mensagem: string }
type Achado = { linha: number; outraLinha: number | null; tipo: 'DUPLICIDADE' | 'OCUPACAO_LOCAL' | 'SOBREPOSICAO' | 'PROXIMIDADE'; inicioEm: string }
type Previa = {
  erros: Erro[]
  linhasValidas: { linha: number; tipo: string; possuiConvocacao: boolean }[]
  totalOcorrencias: number
  achados: Achado[]
  confirmacaoDisponivel: false
}
const formatoConflito = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const rotulos: Record<Achado['tipo'], string> = {
  DUPLICIDADE: 'Possível duplicidade',
  OCUPACAO_LOCAL: 'Ocupação do local',
  SOBREPOSICAO: 'Sobreposição de público',
  PROXIMIDADE: 'Proximidade de horários',
}

export function ImportacaoAgenda2027() {
  const [arquivo, setArquivo] = useState<File | null>(null)
  const [ocupado, setOcupado] = useState(false)
  const [erro, setErro] = useState('')
  const [erros, setErros] = useState<Erro[]>([])
  const [previa, setPrevia] = useState<Previa | null>(null)
  const emExecucao = useRef(false)
  const requisicao = useRef<AbortController | null>(null)
  useEffect(() => () => requisicao.current?.abort(), [])

  async function analisar() {
    if (!arquivo || emExecucao.current) return
    const controller = new AbortController()
    requisicao.current = controller
    emExecucao.current = true
    setOcupado(true)
    setErro('')
    setErros([])
    setPrevia(null)
    try {
      if (!/\.xlsx$/i.test(arquivo.name) || arquivo.size > 5 * 1024 * 1024) {
        setErro('Selecione um arquivo XLSX de até 5 MiB.')
        return
      }
      const entrada = extrairCelulasAgenda2027Xlsx(new Uint8Array(await arquivo.arrayBuffer()))
      if (controller.signal.aborted) return
      const local = validarLinhasAgenda2027(entrada.cabecalho, entrada.linhas)
      if (local.erros.length) {
        setErros(local.erros)
        return
      }
      if (!local.registros.length) {
        setErro('A planilha não contém reuniões para analisar.')
        return
      }
      if (excedeLimiteTextoAgenda2027(entrada.cabecalho, entrada.linhas)) {
        setErro('Limite de texto da importação excedido (2 MiB). Divida a planilha.')
        return
      }
      const body = JSON.stringify(entrada)
      if (new TextEncoder().encode(body).length > 4 * 1024 * 1024) {
        setErro('Entrada excede o limite de 4 MiB. Divida a planilha.')
        return
      }
      const resultado = await fetchWithAuth<Previa>('/importacao-agenda/previa', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body, cache: 'no-store', signal: controller.signal,
      })
      if (controller.signal.aborted) return
      setPrevia(resultado)
      setErros(resultado.erros)
    } catch (e) {
      if (controller.signal.aborted) return
      if (e instanceof ErroLeituraAgenda2027Xlsx) setErro(e.message)
      else if (e instanceof ApiError && Array.isArray(e.body?.erros)) setErros(e.body.erros)
      else if (e instanceof ApiError && (e.body?.code === 'LIMITE_EVENTOS_EXISTENTES' || e.body?.code === 'LIMITE_DESTINATARIOS_EXISTENTES') && typeof e.body?.error === 'string') setErro(e.body.error)
      else if (e instanceof ApiError && e.body?.code === 'LIMITE_ANALISE_IMPORTACAO' && typeof e.body?.error === 'string') setErro(e.body.error)
      else if (e instanceof ApiError && e.body?.code === 'LIMITE_PUBLICO_IMPORTACAO') setErro('Limite de análise de público excedido. Divida a planilha e analise novamente.')
      else setErro('Não foi possível analisar a planilha. Verifique o formato, os limites e sua sessão.')
    } finally {
      if (requisicao.current === controller) {
        requisicao.current = null
        emExecucao.current = false
        if (!controller.signal.aborted) setOcupado(false)
      }
    }
  }

  return (
    <section aria-labelledby="importacao-agenda-titulo" className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
      <h3 id="importacao-agenda-titulo" className="text-lg font-semibold text-slate-900">Pré-validação da Agenda 2027</h3>
      <p className="text-sm text-slate-700">Selecione a planilha XLSX com a aba Agenda 2027, cabeçalho na linha 4 e até 1.000 linhas de dados. Nenhum evento será gravado.</p>
      <label className="block text-sm font-medium text-slate-800">
        Planilha da agenda
        <input type="file" accept=".xlsx" disabled={ocupado} className="mt-2 block w-full text-sm"
          onChange={e => {
            setArquivo(e.target.files?.[0] ?? null)
            setErro('')
            setErros([])
            setPrevia(null)
          }} />
      </label>
      <button type="button" disabled={!arquivo || ocupado} onClick={() => void analisar()}
        className="rounded-lg bg-brand-900 text-white px-4 py-2 disabled:opacity-50">
        {ocupado ? 'Analisando…' : 'Analisar planilha'}
      </button>
      <div role="status" aria-live="polite">
        {ocupado && <p>Validando estrutura e compromissos autorizados.</p>}
        {erro && <p className="text-red-800">{erro}</p>}
        {!ocupado && erros.length > 0 && <p className="text-red-800">Análise concluída com {erros.length} {erros.length === 1 ? 'erro' : 'erros'}. Consulte a lista de erros da planilha.</p>}
        {previa && <p className="text-sm">{previa.linhasValidas.length} linhas válidas · {previa.totalOcorrencias} ocorrências · {previa.achados.length} alertas</p>}
      </div>
      {erros.length > 0 && <div className="space-y-2">
        <h4 className="font-semibold text-red-800">Erros ({erros.length})</h4>
        <ul className="max-h-80 overflow-auto break-words text-sm space-y-2" tabIndex={0} aria-label="Erros da planilha">
          {erros.map((item, i) => <li key={i}>Linha {item.linha} — {item.campo}: {item.mensagem}</li>)}
        </ul>
      </div>}
      {previa && <>
        <h4 className="font-semibold">Alertas de conflitos ({previa.achados.length})</h4>
        <ul className="max-h-80 overflow-auto break-words text-sm space-y-2" tabIndex={0} aria-label="Alertas de conflitos">
          {previa.achados.map((item, i) => <li key={i}>
            Linha {item.linha} — {rotulos[item.tipo]} — {item.outraLinha === null ? 'Compromisso existente' : 'Linha ' + item.outraLinha} — {formatoConflito.format(new Date(item.inicioEm))}
          </li>)}
        </ul>
        <p className="text-sm text-amber-900">A análise considera compromissos visíveis e público parcialmente conhecido. Ausência de alertas não comprova ausência de conflitos.</p>
      </>}
      <button type="button" disabled className="rounded-lg border border-slate-300 px-4 py-2 text-slate-500">Confirmar importação (indisponível)</button>
    </section>
  )
}
