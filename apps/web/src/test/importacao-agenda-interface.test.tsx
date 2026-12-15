import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ImportacaoAgenda2027 } from '../components/eventos/ImportacaoAgenda2027'
import { CABECALHO_AGENDA_2027 } from '@piedade/shared'
import { ApiError, fetchWithAuth } from '../api/apiClient'
import { extrairCelulasAgenda2027Xlsx } from '../services/importacao-agenda-xlsx'

vi.mock('../api/apiClient', async importOriginal => ({
  ...await importOriginal<typeof import('../api/apiClient')>(),
  fetchWithAuth: vi.fn(),
}))
vi.mock('../services/importacao-agenda-xlsx', () => ({
  extrairCelulasAgenda2027Xlsx: vi.fn(),
}))

const entrada = () => {
  const row: (string | null)[] = Array(29).fill(null)
  Object.entries({0:'Reunião teste',1:'09/01/2027',2:'19:00',3:'21:00',4:'Local',6:'PRESENCIAL',7:'TERRITORIAL',8:'SETOR',9:'Setor',14:'UNICA',28:'TESTE-01'}).forEach(([i,v]) => { row[Number(i)] = v })
  return { cabecalho: [...CABECALHO_AGENDA_2027], linhas: [row] }
}
const resultado = {
  erros: [], linhasValidas: [{ linha: 5, tipo: 'EVENTO', possuiConvocacao: true }],
  totalOcorrencias: 1, achados: [{ linha: 5, outraLinha: null, tipo: 'SOBREPOSICAO', inicioEm: '2027-01-09T22:00:00Z' }],
  confirmacaoDisponivel: false,
}
function selecionar(nome = 'agenda.xlsx') {
  const file = new File(['teste'], nome)
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new ArrayBuffer(5) })
  fireEvent.change(screen.getByLabelText('Planilha da agenda'), { target: { files: [file] } })
  fireEvent.click(screen.getByRole('button', { name: 'Analisar planilha' }))
}
describe('Interface de pré-validação XLSX', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(extrairCelulasAgenda2027Xlsx).mockReturnValue(entrada())
    vi.mocked(fetchWithAuth).mockResolvedValue(resultado)
  })
  it('bloqueia confirmação antes e depois da prévia, apresenta conflito sem gravação', async () => {
    render(<ImportacaoAgenda2027 />)
    expect(screen.getByRole('button', { name: 'Analisar planilha' })).toBeDisabled()
    expect(screen.getByRole('button', { name: /Confirmar importação/ })).toBeDisabled()
    selecionar()
    expect(await screen.findByText(/Sobreposição de público/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Confirmar importação/ })).toBeDisabled()
    expect(fetchWithAuth).toHaveBeenCalledTimes(1)
    expect(fetchWithAuth).toHaveBeenCalledWith('/importacao-agenda/previa', expect.objectContaining({
      method: 'POST', body: JSON.stringify(entrada()), cache: 'no-store',
    }))
  })
  it('distingue ocorrências recorrentes por data e horário de São Paulo', async () => {
    vi.mocked(fetchWithAuth).mockResolvedValue({ ...resultado, achados: [
      resultado.achados[0], { ...resultado.achados[0], inicioEm: '2027-01-17T01:30:00Z' },
    ] })
    render(<ImportacaoAgenda2027 />)
    selecionar()
    expect(await screen.findByText(/09\/01\/2027.*19:00/)).toBeInTheDocument()
    expect(screen.getByText(/16\/01\/2027.*22:30/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Confirmar importação/ })).toBeDisabled()
  })
  it('rejeita extensão inválida sem consultar API', async () => {
    render(<ImportacaoAgenda2027 />)
    selecionar('agenda.csv')
    expect(await screen.findByText(/Selecione um arquivo XLSX/)).toBeInTheDocument()
    expect(fetchWithAuth).not.toHaveBeenCalled()
  })
  it('mostra erros estruturais sem enviar planilha', async () => {
    const invalid = entrada()
    invalid.linhas[0][0] = null
    vi.mocked(extrairCelulasAgenda2027Xlsx).mockReturnValue(invalid)
    render(<ImportacaoAgenda2027 />)
    selecionar()
    expect(await screen.findByText(/Linha 5 — Título/)).toBeInTheDocument()
    expect(fetchWithAuth).not.toHaveBeenCalled()
  })
  it('apresenta erros controlados da API', async () => {
    vi.mocked(fetchWithAuth).mockRejectedValue(new ApiError(400, 'Inválido', {
      erros: [{ linha: 5, campo: 'Local', mensagem: 'Referência indisponível' }],
    }))
    render(<ImportacaoAgenda2027 />)
    selecionar()
    expect(await screen.findByText(/Linha 5 — Local: Referência indisponível/)).toBeInTheDocument()
  })
  it('orienta divisão do lote ao exceder orçamento de público e mantém confirmação bloqueada', async () => {
    vi.mocked(fetchWithAuth).mockRejectedValue(new ApiError(400, 'Limite', {code:'LIMITE_PUBLICO_IMPORTACAO',confirmacaoDisponivel:false}))
    render(<ImportacaoAgenda2027 />)
    selecionar()
    expect(await screen.findByText(/Divida a planilha e analise novamente/)).toBeInTheDocument()
    expect(screen.queryByText(/Alertas de conflitos/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Confirmar importação/ })).toBeDisabled()
  })
  it('cancela requisição ao fechar painel', async () => {
    vi.mocked(fetchWithAuth).mockImplementation(() => new Promise(() => {}))
    const { unmount } = render(<ImportacaoAgenda2027 />)
    selecionar()
    await waitFor(() => expect(fetchWithAuth).toHaveBeenCalledTimes(1))
    const signal = vi.mocked(fetchWithAuth).mock.calls[0][1]?.signal
    expect(signal?.aborted).toBe(false)
    unmount()
    expect(signal?.aborted).toBe(true)
  })
})
