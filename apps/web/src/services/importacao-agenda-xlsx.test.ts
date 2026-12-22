import { describe, expect, it } from 'vitest'
import { zipSync, strToU8 } from 'fflate'
import { CABECALHO_AGENDA_2027 } from '@piedade/shared'
import { ErroLeituraAgenda2027Xlsx, extrairCelulasAgenda2027Xlsx, lerAgenda2027Xlsx } from './importacao-agenda-xlsx'

import fixture from './fixtures/01_agenda_anual_ficticia.json'

const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const rid = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const rel = 'http://schemas.openxmlformats.org/package/2006/relationships'
const ct = 'http://schemas.openxmlformats.org/package/2006/content-types'
const col = (i: number) => i < 26 ? String.fromCharCode(65 + i) : 'A' + String.fromCharCode(65 + i - 26)
const cell = (i: number, row: number, value: string) => '<c r="' + col(i) + row + '" t="inlineStr"><is><t>' + value + '</t></is></c>'
const header = '<row r="4">' + CABECALHO_AGENDA_2027.map((v, i) => cell(i, 4, v)).join('') + '</row>'
const valid = '<row r="6">' + [[0,'Reunião'],[1,'09/01/2027'],[2,'19:00'],[3,'21:00'],[4,'Local A'],[6,'PRESENCIAL'],[7,'TERRITORIAL'],[8,'SETOR'],[9,'Setor A'],[14,'UNICA'],[28,'TESTE-01']].map(([i,v]) => cell(Number(i),6,String(v))).join('') + '</row>'
function workbook(rows = header + valid, extras: Record<string, string> = {}) {
  const files = {
    '[Content_Types].xml': '<Types xmlns="' + ct + '"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
    'xl/workbook.xml': '<workbook xmlns="' + ns + '" xmlns:r="' + rid + '"><sheets><sheet name="Agenda 2027" sheetId="1" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="' + rel + '"><Relationship Id="rId2" Type="' + rid + '/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/worksheets/sheet2.xml': '<worksheet xmlns="' + ns + '"><sheetData>' + rows + '</sheetData></worksheet>',
    ...extras,
  }
  return zipSync(Object.fromEntries(Object.entries(files).map(([k,v]) => [k,strToU8(v)])))
}
describe('leitor XLSX agenda 2027', () => {
  it('resolve a aba por relação e preserva linhas vazias', () => {
    const r = lerAgenda2027Xlsx(workbook())
    expect(r.erros).toEqual([])
    expect(r.registros[0]).toMatchObject({ linha: 6, codigo: 'TESTE-01' })
  })
  it('lê os bytes originais da planilha fictícia rejeitada no Beta (Default XML)', () => {
    const arquivo = Uint8Array.from(atob(fixture.base64), c => c.charCodeAt(0))
    const resultado = lerAgenda2027Xlsx(arquivo)
    expect(resultado.erros).toEqual([])
    expect(resultado.registros.map(r => r.codigo)).toEqual(Array.from({ length: 10 }, (_, i) => 'HML-A' + String(i + 1).padStart(2, '0')))
  })
  const xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'
  const xlsm = 'application/vnd.ms-excel.sheet.macroEnabled.main+xml'
  const tipoDefault = (tipo: string, extensao = 'xml') => '<Default Extension="' + extensao + '" ContentType="' + tipo + '"/>'
  const tipoOverride = (tipo: string, parte = '/xl/workbook.xml') => '<Override PartName="' + parte + '" ContentType="' + tipo + '"/>'
  const comTipos = (declaracoes: string, extras: Record<string, string> = {}) => workbook(undefined, {
    '[Content_Types].xml': '<Types xmlns="' + ct + '">' + declaracoes + '</Types>',
    ...extras,
  })
  it('aceita Default XML e mantém Override com precedência sobre Default genérico', () => {
    for (const tipos of [tipoDefault(xlsx), tipoDefault(xlsx, 'XML'), tipoDefault('application/xml') + tipoOverride(xlsx)]) {
      expect(lerAgenda2027Xlsx(comTipos(tipos)).erros).toEqual([])
    }
  })
  it.each([
    tipoDefault(xlsm),
    tipoDefault(xlsx) + tipoOverride(xlsm),
    tipoDefault(xlsx) + '<Override PartName="/xl/workbook.xml"/>',
    tipoDefault('application/xml'),
    '',
    tipoDefault(xlsx) + tipoDefault(xlsm, 'XML'),
    tipoOverride(xlsx) + tipoOverride(xlsm, '/XL/WORKBOOK.XML'),
    '<Default xmlns="urn:estranho" Extension="xml" ContentType="' + xlsx + '"/>',
  ])('rejeita tipo ausente, estranho, macro ou ambíguo: %s', tipos => {
    expect(() => lerAgenda2027Xlsx(comTipos(tipos))).toThrow(ErroLeituraAgenda2027Xlsx)
  })
  it('mantém bloqueio de VBA, vínculos externos e fórmulas com Default XML', () => {
    expect(() => lerAgenda2027Xlsx(comTipos(tipoDefault(xlsx), { 'xl/vbaProject.bin': 'fake' }))).toThrow(/Macros/)
    expect(() => lerAgenda2027Xlsx(comTipos(tipoDefault(xlsx), { '_rels/.rels': '<Relationships xmlns="' + rel + '"><Relationship TargetMode="External" Target="https://example.com"/></Relationships>' }))).toThrow(/externas/)
    expect(() => lerAgenda2027Xlsx(comTipos(tipoDefault(xlsx), { 'xl/worksheets/sheet2.xml': '<worksheet xmlns="' + ns + '"><sheetData>' + header + '<row r="5"><c r="A5"><f>1+1</f><v>2</v></c></row></sheetData></worksheet>' }))).toThrow(/Fórmulas/)
  })
  it('decodifica ST_Xstring uma única vez em inline, rich, shared e str', () => {
    const row = '<row r="5">' +
      cell(0,5,'Texto normal') + cell(1,5,'Linha 1_x000D_\nLinha 2') +
      cell(2,5,'Setor_x005F_x0041_') +
      '<c r="D5" t="inlineStr"><is><r><t>_x0041_</t></r><r><t>_x005F_x0041_</t></r></is></c>' +
      '<c r="E5" t="s"><v>0</v></c><c r="F5" t="str"><v>Código_x005F_x0041__x000D_\nFim</v></c></row>'
    const shared = '<sst xmlns="' + ns + '"><si><t>Local_x005F_x0041_</t></si></sst>'
    const res = extrairCelulasAgenda2027Xlsx(workbook(header + row, {'xl/sharedStrings.xml':shared}))
    expect(res.linhas[0].slice(0,6)).toEqual(['Texto normal','Linha 1\r\nLinha 2','Setor_x0041_','A_x0041_','Local_x0041_','Código_x0041_\r\nFim'])
  })
  it('preserva código literal e texto decodificado na validação estrutural', () => {
    const r = lerAgenda2027Xlsx(workbook(header + valid.replace('Setor A','Setor_x005F_x0041_').replace('TESTE-01','COD_x005F_x0041_')))
    expect(r.erros).toEqual([])
    expect(r.registros[0]).toMatchObject({codigo:'COD_x0041_',campos:{'Escopo nome / caminho':'Setor_x0041_'}})
  })
  const dataIso = (data: string, inicio: string, fim: string) => header + valid
    .replace(cell(1,6,'09/01/2027'), '<c r="B6" t="d"><v>'+data+'</v></c>')
    .replace(cell(2,6,'19:00'), '<c r="C6" t="d"><v>'+inicio+'</v></c>')
    .replace(cell(3,6,'21:00'), '<c r="D6" t="d"><v>'+fim+'</v></c>')
  it('aceita células ISO de data civil à meia-noite e horas em minutos exatos', () => {
    const r=lerAgenda2027Xlsx(workbook(dataIso('2027-01-09T00:00:00','19:00:00','21:00:00.000')))
    expect(r.erros).toEqual([])
    expect(r.registros[0]).toMatchObject({dataInicio:'2027-01-09',horarioInicio:'19:00',horarioFim:'21:00'})
  })
  it.each([
    ['2026-01-09T00:00:00','19:00:00','21:00:00'],
    ['2027-02-30T00:00:00','19:00:00','21:00:00'],
    ['2027-01-09T00:00:01','19:00:00','21:00:00'],
    ['2027-01-09','19:00:01','21:00:00'],
    ['2027-01-09','19:00:00','21:00:00.001'],
    ['2027-01-09','19:00:00Z','21:00:00'],
  ])('rejeita datas inválidas ou horários ISO sem minuto exato', (data,inicio,fim) => {
    expect(lerAgenda2027Xlsx(workbook(dataIso(data,inicio,fim))).erros.length).toBeGreaterThan(0)
  })
  it('rejeita cabeçalho incompatível', () => {
    expect(lerAgenda2027Xlsx(workbook(valid)).erros[0].campo).toBe('Cabeçalho')
  })
  it('rejeita fórmula mesmo com cache numérico', () => {
    expect(() => lerAgenda2027Xlsx(workbook(header + '<row r="5"><c r="A5"><f>1+1</f><v>2</v></c></row>'))).toThrow(/Fórmulas/)
  })
  it.each([
    [workbook(header + '<row r="5"><c r="A5"><f>1+1</f><v>2</v></c></row>'), 'Fórmulas não permitidas na aba Agenda 2027'],
    [workbook(undefined, {'xl/workbook.xml':'<workbook xmlns="' + ns + '"><sheets/></workbook>'}), 'Aba Agenda 2027 ausente ou duplicada'],
    [workbook(undefined, {'xl/workbook.xml':'<workbook xmlns="' + ns + '"><workbookPr date1904="1"/><sheets/></workbook>'}), 'Sistema de datas 1904 não suportado'],
    [workbook(header + '<row r="1005"/>'), 'Linha inválida, duplicada ou fora do limite'],
  ] as const)('classifica diagnóstico previsto do leitor', (arquivo, mensagem) => {
    const ler = () => lerAgenda2027Xlsx(arquivo)
    expect(ler).toThrow(ErroLeituraAgenda2027Xlsx)
    expect(ler).toThrow(mensagem)
  })
  it('rejeita referências externas', () => {
    expect(() => lerAgenda2027Xlsx(workbook(undefined, { '_rels/.rels': '<Relationships xmlns="' + rel + '"><Relationship TargetMode="External" Target="https://example.com"/></Relationships>' }))).toThrow(/externas/)
  })
  it('rejeita macros', () => {
    expect(() => lerAgenda2027Xlsx(workbook(undefined, { 'xl/vbaProject.bin': 'fake' }))).toThrow(/Macros/)
  })
  it('rejeita linha fora do limite', () => {
    expect(() => lerAgenda2027Xlsx(workbook(header + '<row r="1005"/>'))).toThrow(/Linha/)
  })
  it('rejeita entrada descompactada excessiva', () => {
    expect(() => lerAgenda2027Xlsx(workbook(undefined, { 'docProps/extra.xml': 'a'.repeat(9 * 1024 * 1024) }))).toThrow(/limite|Limite/)
  })
  it('rejeita arquivo não ZIP', () => {
    expect(() => lerAgenda2027Xlsx(strToU8('não é planilha'))).toThrow(/XLSX/)
  })
  it('rejeita ZIP truncado mesmo quando as partes locais estão completas', () => {
    const data = workbook()
    expect(() => lerAgenda2027Xlsx(data.subarray(0, data.length - 22))).toThrow(/Diretório ZIP/)
  })
  it('rejeita CRC divergente no diretório central', () => {
    const data = workbook()
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const central = view.getUint32(data.length - 6, true)
    expect(view.getUint32(central, true)).toBe(0x02014b50)
    view.setUint32(central + 16, view.getUint32(central + 16, true) ^ 1, true)
    expect(() => lerAgenda2027Xlsx(data)).toThrow(/Integridade ZIP/)
  })
  it('rejeita entrada marcada como criptografada', () => {
    const data = workbook()
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const central = view.getUint32(data.length - 6, true)
    view.setUint16(central + 8, view.getUint16(central + 8, true) | 1, true)
    expect(() => lerAgenda2027Xlsx(data)).toThrow(/protegida/)
  })

})
