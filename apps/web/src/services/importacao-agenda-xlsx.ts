import { Unzip, UnzipInflate } from 'fflate'
import { CABECALHO_AGENDA_2027, LIMITE_LINHAS_AGENDA_2027, validarLinhasAgenda2027 } from '@piedade/shared'

const MAX_ZIP = 5 * 1024 * 1024
const MAX_TOTAL = 20 * 1024 * 1024
const MAX_PART = 8 * 1024 * 1024
const MAX_ENTRIES = 128
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types'
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships'
const RID = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
type Cell = string | number | null

// Apenas falhas previstas do leitor recebem mensagens exibíveis na interface.
export class ErroLeituraAgenda2027Xlsx extends Error {}

function fail(message: string): never { throw new ErroLeituraAgenda2027Xlsx(message) }

function xml(bytes: Uint8Array, ns: string, root: string): Element {
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) fail('DTD e entidades não permitidos')
  const doc = new DOMParser().parseFromString(source, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length || doc.documentElement.namespaceURI !== ns || doc.documentElement.localName !== root) fail('XML inválido no XLSX')
  return doc.documentElement
}

function children(e: Element, name: string, ns = NS): Element[] {
  return Array.from(e.children).filter(c => c.localName === name && c.namespaceURI === ns)
}

// Limites sobre saída real, inclusive partes não utilizadas. Não extrai no sistema de arquivos.
// Alimentação em blocos pequenos limita a expansão de cada chamada síncrona.
// XLSX aceita ZIP clássico de um único disco. O diretório central deve
// corresponder às partes efetivamente extraídas, inclusive tamanho e CRC.
function diretorioZip(data: Uint8Array) {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const u16 = (i: number) => v.getUint16(i, true)
  const u32 = (i: number) => v.getUint32(i, true)
  let end = -1
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65557); i--) {
    if (u32(i) === 0x06054b50 && i + 22 + u16(i + 20) === data.length) { end = i; break }
  }
  if (end < 0 || u16(end + 4) || u16(end + 6) || u16(end + 8) !== u16(end + 10)) fail('Diretório ZIP inválido ou incompleto')
  const count = u16(end + 10), start = u32(end + 16), size = u32(end + 12)
  if (!count || count > MAX_ENTRIES || start + size !== end) fail('Diretório ZIP inválido')
  const entries = new Map<string, { crc: number; size: number }>()
  const offsets = new Set<number>()
  let cursor = start
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || u32(cursor) !== 0x02014b50) fail('Diretório ZIP inválido')
    const flags = u16(cursor + 8), method = u16(cursor + 10)
    const compressed = u32(cursor + 20), original = u32(cursor + 24)
    const nameLength = u16(cursor + 28), extra = u16(cursor + 30), comment = u16(cursor + 32)
    const offset = u32(cursor + 42), next = cursor + 46 + nameLength + extra + comment
    if (original > MAX_PART) fail('Parte XLSX excede limite')
    if (next > end || !nameLength || flags & 0x2041 || u16(cursor + 34) ||
        offset + 30 > start || offsets.has(offset) || u32(offset) !== 0x04034b50 ||
        u16(offset + 6) !== flags || u16(offset + 8) !== method) fail('Entrada ZIP inválida ou protegida')
    const localNameLength = u16(offset + 26)
    const payload = offset + 30 + localNameLength + u16(offset + 28)
    if (payload + compressed > start || localNameLength !== nameLength) fail('Entrada ZIP incompleta')
    const name = new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(cursor + 46, cursor + 46 + nameLength))
    const localName = new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(offset + 30, offset + 30 + localNameLength))
    if (name !== localName || entries.has(name)) fail('Entrada ZIP inválida ou duplicada')
    offsets.add(offset)
    entries.set(name, { crc: u32(cursor + 16), size: original })
    cursor = next
  }
  if (cursor !== end) fail('Diretório ZIP inválido')
  return entries
}

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let i = 0; i < 8; i++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0)
  return c >>> 0
})

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff
  for (const b of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ b) & 255]
  return (crc ^ 0xffffffff) >>> 0
}

function parts(data: Uint8Array): Map<string, Uint8Array> {
  if (data.length < 22 || data.length > MAX_ZIP || data[0] !== 0x50 || data[1] !== 0x4b || data[2] !== 3 || data[3] !== 4) fail('Arquivo XLSX inválido ou maior que 5 MiB')
  const directory = diretorioZip(data)
  const result = new Map<string, Uint8Array>()
  const seen = new Set<string>()
  let total = 0
  let complete = 0
  const unzip = new Unzip(file => {
    const name = file.name
    if (seen.size >= MAX_ENTRIES || seen.has(name) || !/^[A-Za-z0-9_./[\]-]+$/.test(name) || name.startsWith('/') || name.split('/').some(p => p === '..' || p === '.')) fail('Entrada ZIP inválida ou duplicada')
    const entry = directory.get(name)
    if (!entry) fail('Entrada ausente no diretório ZIP')
    seen.add(name)
    if (/vba|externalLinks|embeddings|activeX|connections\.xml/i.test(name)) fail('Macros, objetos ou vínculos externos não permitidos')
    if (file.compression !== 0 && file.compression !== 8) fail('Compressão não suportada')
    if (file.originalSize !== undefined && file.originalSize > MAX_PART) fail('Parte XLSX excede limite')
    const chunks: Uint8Array[] = []
    let size = 0
    file.ondata = (error, chunk, final) => {
      if (error) fail('Integridade ZIP inválida: falha de descompactação ou verificação')
      size += chunk.length
      total += chunk.length
      if (size > MAX_PART || total > MAX_TOTAL) fail('Limite de descompactação excedido')
      if (chunk.length) chunks.push(chunk.slice())
      if (final) {
        const out = new Uint8Array(size)
        let offset = 0
        for (const c of chunks) { out.set(c, offset); offset += c.length }
        if (out.length !== entry.size || crc32(out) !== entry.crc) fail('Integridade ZIP inválida: tamanho ou CRC')
        result.set(name, out)
        complete++
      }
    }
    file.start()
  })
  unzip.register(UnzipInflate)
  for (let i = 0; i < data.length; i += 4096) unzip.push(data.subarray(i, i + 4096), i + 4096 >= data.length)
  if (!seen.size || complete !== seen.size || complete !== directory.size) fail('ZIP incompleto')
  return result
}

function readPart(p: Map<string, Uint8Array>, name: string, ns: string, root: string) {
  const b = p.get(name)
  if (!b) fail('Parte obrigatória ausente: ' + name)
  return xml(b, ns, root)
}

// ST_Xstring: uma passagem, sem reprocessar o sublinhado protegido por _x005F_.
function decodificarTextoSpreadsheetML(value: string): string {
  return value.replace(/_x([0-9a-fA-F]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
}

function richText(e: Element): string {
  const texto = (t: Element) => decodificarTextoSpreadsheetML(t.textContent ?? '')
  const value = children(e, 't').map(texto).concat(children(e, 'r').flatMap(r => children(r, 't').map(texto))).join('')
  if (value.length > 10000) fail('Célula excede 10000 caracteres')
  return value
}

export function extrairCelulasAgenda2027Xlsx(data: Uint8Array) {
  const p = parts(data)
  // Rejeita relações externas em qualquer parte; não resolve URLs nem abre documentos vinculados.
  for (const [name, bytes] of p) {
    if (!name.endsWith('.rels')) continue
    const root = xml(bytes, REL, 'Relationships')
    if (children(root, 'Relationship', REL).some(r => r.getAttribute('TargetMode')?.toLowerCase() === 'external')) fail('Relações externas não permitidas')
  }
  const types = readPart(p, '[Content_Types].xml', CT, 'Types')
  // OPC: Override da parte tem precedência; Default da extensão só se aplica
  // quando não houver Override. Declarações ambíguas são rejeitadas.
  const overrides = children(types, 'Override', CT).filter(e => e.getAttribute('PartName')?.toLowerCase() === '/xl/workbook.xml')
  const defaults = children(types, 'Default', CT).filter(e => e.getAttribute('Extension')?.toLowerCase() === 'xml')
  if (overrides.length > 1 || defaults.length > 1) fail('Tipos de conteúdo XLSX ambíguos')
  const mainType = (overrides[0] ?? defaults[0])?.getAttribute('ContentType')
  if (mainType !== 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml') fail('Somente XLSX sem macros é aceito')
  const wb = readPart(p, 'xl/workbook.xml', NS, 'workbook')
  const date1904 = children(wb, 'workbookPr')[0]?.getAttribute('date1904')
  if (date1904 === '1' || date1904 === 'true') fail('Sistema de datas 1904 não suportado')
  const sheets = children(wb, 'sheets').flatMap(s => children(s, 'sheet')).filter(s => s.getAttribute('name') === 'Agenda 2027')
  if (sheets.length !== 1) fail('Aba Agenda 2027 ausente ou duplicada')
  const id = sheets[0].getAttributeNS(RID, 'id')
  if (!id) fail('Identificador de aba inválido')
  const rels = readPart(p, 'xl/_rels/workbook.xml.rels', REL, 'Relationships')
  const matches = children(rels, 'Relationship', REL).filter(r => r.getAttribute('Id') === id)
  if (matches.length !== 1 || matches[0].getAttribute('Type') !== RID + '/worksheet') fail('Relação da aba inválida')
  const target = matches[0].getAttribute('Target') ?? ''
  const path = target.startsWith('/') ? target.slice(1) : 'xl/' + target
  if (!/^xl\/worksheets\/[A-Za-z0-9_-]+\.xml$/.test(path)) fail('Caminho de aba inválido')
  const shared = p.has('xl/sharedStrings.xml') ? children(readPart(p, 'xl/sharedStrings.xml', NS, 'sst'), 'si').map(richText) : []
  if (shared.length > 40000) fail('Limite de textos compartilhados excedido')
  const sheet = readPart(p, path, NS, 'worksheet')
  if (sheet.getElementsByTagNameNS(NS, 'f').length) fail('Fórmulas não permitidas na aba Agenda 2027')
  const rows = new Map<number, Cell[]>()
  const width = CABECALHO_AGENDA_2027.length
  for (const row of children(sheet, 'sheetData').flatMap(s => children(s, 'row'))) {
    const rn = row.getAttribute('r') ?? ''
    const n = Number(rn)
    if (!/^[1-9]\d*$/.test(rn) || !Number.isSafeInteger(n) || rows.has(n) || n > LIMITE_LINHAS_AGENDA_2027 + 4) fail('Linha inválida, duplicada ou fora do limite')
    const cells: Cell[] = Array(width).fill(null)
    const used = new Set<number>()
    for (const c of children(row, 'c')) {
      const ref = /^([A-Z]{1,3})([1-9]\d*)$/.exec(c.getAttribute('r') ?? '')
      if (!ref || Number(ref[2]) !== n) fail('Referência de célula inválida')
      const col = [...ref[1]].reduce((a, b) => a * 26 + b.charCodeAt(0) - 64, 0) - 1
      if (used.has(col)) fail('Célula duplicada')
      used.add(col)
      const v = children(c, 'v')[0]?.textContent ?? ''
      const t = c.getAttribute('t') ?? 'n'
      let value: Cell = null
      if (t === 'inlineStr') {
        const inline = children(c, 'is')[0]
        value = inline ? richText(inline) : null
      } else if (t === 's') {
        if (!/^\d+$/.test(v) || Number(v) >= shared.length) fail('Índice de texto inválido')
        value = shared[Number(v)]
      } else if (t === 'n') {
        if (v !== '') {
          if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(v) || !Number.isFinite(Number(v))) fail('Número inválido')
          value = Number(v)
        }
      } else if (t === 'str') value = decodificarTextoSpreadsheetML(v)
      else if (t === 'd') {
        // Datas civis e horas exatas, sem conversão de fuso nem truncamento de segundos.
        // O contrato compartilhado continua validando ano, calendário e coluna.
        value = v.replace(/^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.0+)?$/, '$1')
          .replace(/^((?:[01]\d|2[0-3]):[0-5]\d):00(?:\.0+)?$/, '$1')
      }
      else if (v !== '') fail('Tipo de célula não suportado')
      if (typeof value === 'string' && value.length > 10000) fail('Célula excede limite de texto')
      if (n >= 4 && col >= width && value !== null && value !== '') fail('Colunas adicionais não permitidas')
      if (col < width) cells[col] = value
    }
    rows.set(n, cells)
  }
  const header = rows.get(4) ?? []
  const last = Math.max(4, ...rows.keys())
  const lines = Array.from({ length: last - 4 }, (_, i) => rows.get(i + 5) ?? Array<Cell>(width).fill(null))
  return { cabecalho: header, linhas: lines }
}

export function lerAgenda2027Xlsx(data: Uint8Array) {
  const { cabecalho, linhas } = extrairCelulasAgenda2027Xlsx(data)
  return validarLinhasAgenda2027(cabecalho, linhas)
}
