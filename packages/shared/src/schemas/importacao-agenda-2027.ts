import { AbrangenciaEvento, ModalidadeEvento, UfBrasil, CodigoPaisISO2 } from './eventos'
import { FrequenciaSerie } from './series'

// Contrato v0.1: valores de células já extraídos por um leitor XLSX seguro.
// Não recebe arquivos binários, não resolve cadastros e não grava dados.
export const CABECALHO_AGENDA_2027 = [
  'Título', 'Data início', 'Hora início', 'Hora fim', 'Local', 'Tipo reunião',
  'Modalidade', 'Abrangência', 'Escopo tipo', 'Escopo nome / caminho',
  'Ponto de atendimento', 'Espaço', 'Organizador', 'Funções convocadas',
  'Recorrência', 'Data fim série', 'Dia semana', 'Dia mês', 'Posição semana',
  'Grupo alternativo', 'URL online', 'UF destino', 'País ISO2', 'Cidade / local destino',
  'Descrição', 'Pauta', 'Observações evento', 'Observações convocação', 'Código linha',
] as const

export const LIMITE_LINHAS_AGENDA_2027 = 1000
export const LIMITE_TEXTO_TOTAL_AGENDA_2027 = 2 * 1024 * 1024

// Mesmo orçamento em unidades UTF-16 para cliente e servidor; inclui cabeçalho.
export function excedeLimiteTextoAgenda2027(cabecalho: readonly Celula[], linhas: readonly (readonly Celula[])[]) {
  let total = 0
  for (const linha of [cabecalho, ...linhas]) {
    for (const celula of linha) {
      if (typeof celula === 'string') total += celula.length
      if (total > LIMITE_TEXTO_TOTAL_AGENDA_2027) return true
    }
  }
  return false
}
const escopos = ['REGIONAL', 'ADMINISTRACAO', 'SETOR', 'CASA', 'GRUPO_TRABALHO']
const dias = ['DOMINGO', 'SEGUNDA', 'TERCA', 'QUARTA', 'QUINTA', 'SEXTA', 'SABADO']
const diaMs = 86400000
type Celula = string | number | null | undefined
type Erro = { linha: number; campo: string; mensagem: string }

function texto(valor: Celula) {
  return typeof valor === 'string' ? valor.trim() : ''
}

function data2027(valor: Celula): string | null {
  let iso: string
  if (typeof valor === 'number' && Number.isInteger(valor) && valor >= 46388 && valor <= 46752) {
    iso = new Date(Date.UTC(1899, 11, 30) + valor * diaMs).toISOString().slice(0, 10)
  } else {
    const s = texto(valor)
    const br = /^(\d{2})\/(\d{2})\/(2027)$/.exec(s)
    iso = br ? br[3] + '-' + br[2] + '-' + br[1] : s
  }
  if (!/^2027-\d{2}-\d{2}$/.test(iso)) return null
  const d = new Date(iso + 'T00:00:00Z')
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null
}

function hora(valor: Celula): string | null {
  if (typeof valor === 'number' && valor >= 0 && valor < 1) {
    const m = Math.round(valor * 1440)
    if (m >= 1440 || Math.abs(valor * 1440 - m) > 1e-7) return null
    return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0')
  }
  const s = texto(valor)
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s) ? s : null
}

function inteiro(valor: Celula): number | null {
  if (typeof valor === 'number') return Number.isInteger(valor) ? valor : null
  const s = texto(valor)
  return /^-?\d+$/.test(s) && Number.isSafeInteger(Number(s)) ? Number(s) : null
}

function vazio(valor: Celula) {
  return valor == null || (typeof valor === 'string' && valor.trim() === '')
}

export function validarLinhasAgenda2027(cabecalho: readonly Celula[], linhas: readonly (readonly Celula[])[]) {
  const erros: Erro[] = []
  const registros: { linha: number; codigo: string; campos: Record<string, Celula>; dataInicio: string; horarioInicio: string; horarioFim: string; dataFimSerie: string | null; diaSemana: number | null; diaMes: number | null; posicaoSemanaMes: number | null; funcoes: string[] }[] = []
  if (cabecalho.length !== CABECALHO_AGENDA_2027.length || CABECALHO_AGENDA_2027.some((nome, i) => cabecalho[i] !== nome)) {
    return { registros, erros: [{ linha: 4, campo: 'Cabeçalho', mensagem: 'Cabeçalho incompatível com modelo v0.1' }] }
  }
  if (linhas.length > LIMITE_LINHAS_AGENDA_2027) {
    return { registros, erros: [{ linha: 4, campo: 'Arquivo', mensagem: 'Limite de 1000 linhas de entrada excedido' }] }
  }
  const codigos = new Map<string, number>()
  linhas.forEach((cells, indice) => {
    const linha = indice + 5
    if (cells.every(vazio)) return
    const antes = erros.length
    const erro = (i: number, mensagem: string) => erros.push({ linha, campo: CABECALHO_AGENDA_2027[i] ?? 'Linha', mensagem })
    if (cells.length > CABECALHO_AGENDA_2027.length && cells.slice(CABECALHO_AGENDA_2027.length).some(v => !vazio(v))) erro(29, 'Colunas adicionais não permitidas')
    const s = (i: number) => texto(cells[i])
    for (let i = 0; i < CABECALHO_AGENDA_2027.length; i++) {
      if (vazio(cells[i])) continue
      if (![1, 2, 3, 15, 16, 17, 18].includes(i) && typeof cells[i] !== 'string') erro(i, 'Valor deve ser texto')
      if (s(i).startsWith('=')) erro(i, 'Fórmulas não permitidas')
      if (s(i).length > 10000) erro(i, 'Texto excede limite de 10000 caracteres')
    }
    for (const i of [0, 6, 7, 14, 28]) if (!s(i)) erro(i, 'Campo obrigatório')
    const inicio = data2027(cells[1]), hi = hora(cells[2]), hf = hora(cells[3])
    if (!inicio) erro(1, 'Data válida de 2027 obrigatória')
    if (!hi) erro(2, 'Horário HH:MM obrigatório')
    if (!hf) erro(3, 'Horário HH:MM obrigatório')
    if (hi && hf && hf <= hi) erro(3, 'Fim deve ser posterior ao início no mesmo dia')
    const modalidade = s(6), abrangencia = s(7), escopo = s(8), rec = s(14)
    if (!ModalidadeEvento.safeParse(modalidade).success) erro(6, 'Modalidade inválida')
    if (!AbrangenciaEvento.safeParse(abrangencia).success) erro(7, 'Abrangência inválida')
    if (rec !== 'UNICA' && !FrequenciaSerie.safeParse(rec).success) erro(14, 'Recorrência inválida')
    const territorial = abrangencia === 'TERRITORIAL'
    const externo = abrangencia === 'NACIONAL' || abrangencia === 'INTERNACIONAL'
    if (territorial) {
      if (!escopos.includes(escopo)) erro(8, 'Escopo territorial inválido')
      if (!s(9)) erro(9, 'Referência de escopo obrigatória')
      for (const i of [21, 22, 23]) if (s(i)) erro(i, 'Destino externo não permitido')
      if (modalidade !== 'ONLINE' && !s(4)) erro(4, 'Local obrigatório')
    }
    if (externo) {
      for (const i of [4, 8, 9, 10, 11, 13, 19, 27]) if (s(i)) erro(i, 'Campo incompatível com evento externo')
      if (s(23).length < 2 || s(23).length > 180) erro(23, 'Cidade/local de destino obrigatório (2–180 caracteres)')
      if (abrangencia === 'NACIONAL') {
        if (!UfBrasil.safeParse(s(21)).success) erro(21, 'UF válida obrigatória')
        if (s(22)) erro(22, 'País não permitido em evento nacional')
      } else {
        if (!CodigoPaisISO2.safeParse(s(22)).success) erro(22, 'País ISO2 válido obrigatório')
        if (s(21)) erro(21, 'UF não permitida em evento internacional')
      }
    }
    if (modalidade === 'ONLINE') {
      if (s(4)) erro(4, 'Local não permitido para evento online')
      if (s(11)) erro(11, 'Espaço não permitido para evento online')
    }
    if (s(11) && !s(4)) erro(11, 'Espaço exige local')
    if (modalidade === 'ONLINE' || modalidade === 'HIBRIDO' || s(20)) {
      try {
        const url = new URL(s(20))
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Protocolo')
      } catch { erro(20, 'URL HTTP/HTTPS válida obrigatória') }
    }
    if (s(10) && (!territorial || escopo !== 'SETOR')) erro(10, 'PA exige escopo SETOR territorial')
    if (s(19) && (!s(10) || !s(5))) erro(19, 'Grupo alternativo exige PA e tipo de reunião')
    const fim = data2027(cells[15])
    const dia = vazio(cells[16]) ? null : typeof cells[16] === 'string' && dias.includes(s(16)) ? dias.indexOf(s(16)) : inteiro(cells[16])
    const mes = inteiro(cells[17]), pos = inteiro(cells[18])
    if (rec === 'UNICA') {
      for (const i of [15, 16, 17, 18]) if (!vazio(cells[i])) erro(i, 'Campo de série não permitido em evento único')
    } else {
      if (!fim || (inicio && fim < inicio)) erro(15, 'Data final da série inválida')
      if (!territorial || s(5) || s(10) || s(19)) erro(14, 'Série com abrangência externa, tipo, PA ou alternativa ainda não suportada; informar ocorrências únicas')
      if (['SEMANAL', 'QUINZENAL', 'MENSAL_POSICAO_SEMANA'].includes(rec)) {
        if (dia === null || dia < 0 || dia > 6) erro(16, 'Dia da semana inválido')
      } else if (!vazio(cells[16])) erro(16, 'Dia da semana incompatível com frequência')
      if (rec === 'MENSAL_DIA_FIXO') {
        if (mes === null || mes < 1 || mes > 31) erro(17, 'Dia do mês inválido')
      } else if (!vazio(cells[17])) erro(17, 'Dia do mês incompatível com frequência')
      if (rec === 'MENSAL_POSICAO_SEMANA') {
        if (pos === null || ![-1, 1, 2, 3, 4, 5].includes(pos)) erro(18, 'Posição da semana inválida')
      } else if (!vazio(cells[18])) erro(18, 'Posição incompatível com frequência')
    }
    const funcoes = [...new Set(s(13).split(';').map(f => f.trim()).filter(Boolean))]
    if (s(27) && funcoes.length === 0) erro(27, 'Observação de convocação exige funções')
    const codigo = s(28)
    if (codigo) {
      if (codigo.length > 128) erro(28, 'Código excede 128 caracteres')
      const anterior = codigos.get(codigo)
      if (anterior !== undefined) {
        erro(28, 'Código duplicado na linha ' + anterior)
        erros.push({ linha: anterior, campo: 'Código linha', mensagem: 'Código duplicado na linha ' + linha })
      } else codigos.set(codigo, linha)
    }
    if (erros.length === antes && inicio && hi && hf) {
      registros.push({ linha, codigo, campos: Object.fromEntries(CABECALHO_AGENDA_2027.map((nome, i) => [nome, cells[i] ?? null])), dataInicio: inicio, horarioInicio: hi, horarioFim: hf, dataFimSerie: fim, diaSemana: dia, diaMes: mes, posicaoSemanaMes: pos, funcoes })
    }
  })
  const linhasInvalidas = new Set(erros.map(e => e.linha))
  return { registros: registros.filter(r => !linhasInvalidas.has(r.linha)), erros }
}
