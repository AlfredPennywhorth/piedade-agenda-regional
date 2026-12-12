import { Unzip, UnzipInflate } from 'fflate'
import { CABECALHO_AGENDA_2027, LIMITE_LINHAS_AGENDA_2027, validarLinhasAgenda2027 } from '@piedade/shared'

const MAX_ZIP = 5 * 1024 * 1024
const MAX_TOTAL = 20 * 1024 * 1024
const MAX_PART = 8 * 1024 * 1024
const MAX_ENTRIES = 128
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships'
const RID = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
type Cell = string | number | null

function fail(message: string): never { throw new Error(message) }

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
function parts(data: Uint8Array): Map<string, Uint8Array> {
  if (data.length < 22 || data.length > MAX_ZIP || data[0] !== 0x50 || data[1] !== 0x4b || data[2] !== 3 || data[3] !== 4) fail('Arquivo XLSX inválido ou maior que 5 MiB')
  const result = new Map<string, Uint8Array>()
  const seen = new Set<string>()
  let total = 0
  let complete = 0
  const unzip = new Unzip(file => {
    const name = file.name
    if (seen.size >= MAX_ENTRIES || seen.has(name) || !/^[A-Za-z0-9_./\[\]-]+$/.test(name) || name.startsWith('/') || name.split('/').some(p => p === '..' || p === '.')) fail('Entrada ZIP inválida ou duplicada')
    seen.add(name)
    if (/vba|externalLinks|embeddings|activeX|connections\.xml/i.test(name)) fail('Macros, objetos ou vínculos externos não permitidos')
    if (file.compression !== 0 && file.compression !== 8) fail('Compressão não suportada')
    if (file.originalSize !== undefined && file.originalSize > MAX_PART) fail('Parte XLSX excede limite')
    const chunks: Uint8Array[] = []
    let size = 0
    file.ondata = (error, chunk, final) => {
      if (error) fail('ZIP inválido')
      size += chunk.length
      total += chunk.length
      if (size > MAX_PART || total > MAX_TOTAL) fail('Limite de descompactação excedido')
      if (chunk.length) chunks.push(chunk.slice())
      if (final) {
        const out = new Uint8Array(size)
        let offset = 0
        for (const c of chunks) { out.set(c, offset); offset += c.length }
        result.set(name, out)
        complete++
      }
    }
    file.start()
  })
  unzip.register(UnzipInflate)
  for (let i = 0; i < data.length; i += 4096) unzip.push(data.subarray(i, i + 4096), i + 4096 >= data.length)
  if (!seen.size || complete !== seen.size) fail('ZIP incompleto')
  return result
}

function readPart(p: Map<string, Uint8Array>, name: string, ns: string, root: string) {
  const b = p.get(name)
  if (!b) fail('Parte obrigatória ausente: ' + name)
  return xml(b, ns, root)
}

function richText(e: Element): string {
  const value = children(e, 't').map(t => t.textContent ?? '').concat(children(e, 'r').flatMap(r => children(r, 't').map(t => t.textContent ?? ''))).join('')
  if (value.length > 10000) fail('Célula excede 10000 caracteres')
  return value
}

export function lerAgenda2027Xlsx(data: Uint8Array) {
  const p = parts(data)
  // Rejeita relações externas em qualquer parte; não resolve URLs nem abre documentos vinculados.
  for (const [name, bytes] of p) {
    if (!name.endsWith('.rels')) continue
    const root = xml(bytes, REL, 'Relationships')
    if (children(root, 'Relationship', REL).some(r => r.getAttribute('TargetMode')?.toLowerCase() === 'external')) fail('Relações externas não permitidas')
  }
  const types = readPart(p, '[Content_Types].xml', 'http://schemas.openxmlformats.org/package/2006/content-types', 'Types')
  const mainType = Array.from(types.children).find(e => e.getAttribute('PartName') === '/xl/workbook.xml')?.getAttribute('ContentType')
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
      } else if (t === 'str' || t === 'd') value = v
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
  return validarLinhasAgenda2027(header, lines)
}
