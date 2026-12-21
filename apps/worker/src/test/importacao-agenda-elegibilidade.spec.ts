import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { setupDb } from './setup'
import * as schema from '../db/schema'
import { projetarDestinatariosImportacao, PaIndisponivelImportacao } from '../services/importacao-agenda-elegibilidade'

const sqlite = new Database(':memory:')
sqlite.pragma('foreign_keys = ON')
const db = drizzle(sqlite, { schema })
let dcoId = ''
beforeAll(() => {
  setupDb(sqlite)
  sqlite.exec(`
    INSERT INTO regionais (id,nome) VALUES ('r','Regional'),('r2','Outra');
    INSERT INTO administracoes (id,regional_id,nome) VALUES ('a','r','Admin'),('a2','r2','Outra');
    INSERT INTO setores (id,administracao_id,nome) VALUES ('s','a','Setor'),('s2','a2','Outro');
    INSERT INTO pontos_atendimento (id,setor_id,nome) VALUES ('p','s','PA'),('p2','s','PA 2');
    INSERT INTO casas (id,setor_id,nome,ponto_atendimento_id) VALUES ('c','s','Casa','p'),('c2','s','Casa 2','p2'),('c3','s2','Outra',NULL);
    INSERT INTO membros (id,nome,casa_id,ativo) VALUES ('m','Um','c',1),('m2','Dois','c2',1),('m3','Três','c3',1),('m4','Quatro','c',0),('m5','Cinco','c2',1);
    INSERT INTO grupos_trabalho (id,nome,regional_id) VALUES ('g','GT','r');
    INSERT INTO funcoes (id,nome,codigo) VALUES ('f','Função','F');
    INSERT INTO vinculos_funcionais (id,membro_id,funcao_id,setor_id) VALUES ('v1','m','f','s'),('v2','m2','f','s'),('v4','m4','f','s');

    INSERT INTO vinculos_funcionais (id,membro_id,funcao_id,regional_id) VALUES ('vr','m','f','r'),('vr2','m3','f','r2'),('vr5','m5','f','r');
    INSERT INTO vinculos_funcionais (id,membro_id,funcao_id,grupo_trabalho_id) VALUES ('vg','m','f','g'),('vg2','m2','f','g');
  `)
  dcoId = (sqlite.prepare("SELECT id FROM funcoes WHERE codigo = 'DCO'").get() as {id:string}).id
  const inserir = sqlite.prepare('INSERT OR IGNORE INTO vinculos_funcionais (id,membro_id,funcao_id,casa_id) VALUES (?,?,?,?)')
  inserir.run('d1','m',dcoId,'c')
  inserir.run('d2','m2',dcoId,'c2')
})
afterAll(() => sqlite.close())
describe('projeção institucional de destinatários', () => {
  it('PA limita vínculos setoriais às Casas do ponto e exclui membros inativos', async () => {
    expect(await projetarDestinatariosImportacao(db,{setorId:'s',pontoAtendimentoId:'p'},['f'])).toEqual(['m'])
  })
  it('DCO de Casa é elegível no Setor e respeita PA', async () => {
    expect((await projetarDestinatariosImportacao(db,{setorId:'s'},[dcoId])).sort()).toEqual(['m','m2'])
    expect(await projetarDestinatariosImportacao(db,{setorId:'s',pontoAtendimentoId:'p'},[dcoId])).toEqual(['m'])
  })
  it('distingue PA ativo sem público de PA inexistente, inativo ou de outro setor', async () => {
    sqlite.exec("INSERT INTO pontos_atendimento (id,setor_id,nome) VALUES ('pa-vazio','s','PA vazio')")
    try {
      expect(await projetarDestinatariosImportacao(db,{setorId:'s',pontoAtendimentoId:'pa-vazio'},['f'])).toEqual([])
      for (const escopo of [{setorId:'s2',pontoAtendimentoId:'p'},{setorId:'s',pontoAtendimentoId:'inexistente'},{regionalId:'r',pontoAtendimentoId:'p'}]) {
        await expect(projetarDestinatariosImportacao(db,escopo,['f',dcoId])).rejects.toBeInstanceOf(PaIndisponivelImportacao)
      }
      sqlite.exec("UPDATE pontos_atendimento SET ativo=0 WHERE id='pa-vazio'")
      await expect(projetarDestinatariosImportacao(db,{setorId:'s',pontoAtendimentoId:'pa-vazio'},['f',dcoId])).rejects.toBeInstanceOf(PaIndisponivelImportacao)
    } finally { sqlite.exec("DELETE FROM pontos_atendimento WHERE id='pa-vazio'") }
  })
  it.each([{setorId:'s'},{setorId:'s',pontoAtendimentoId:'p'}])('valida todas as funções no statement de público %o', async escopo => {
    let mudou = false
    const concorrente = drizzle(sqlite, { schema, logger: { logQuery(query) {
      // A inativação ocorre imediatamente antes da seleção real, após eventual consulta preliminar.
      if (!mudou && query.includes('"vinculos_funcionais"')) {
        mudou = true
        sqlite.prepare("UPDATE funcoes SET ativo=0 WHERE id='f'").run()
      }
    } } })
    try {
      await expect(projetarDestinatariosImportacao(concorrente,escopo,['f',dcoId])).rejects.toThrow('Função convocada indisponível')
      expect(mudou).toBe(true)
    } finally { sqlite.prepare("UPDATE funcoes SET ativo=1 WHERE id='f'").run() }
    sqlite.exec("INSERT INTO funcoes (id,nome) VALUES ('f-vazia','Vazia')")
    try {
      expect(await projetarDestinatariosImportacao(db,escopo,['f-vazia'])).toEqual([])
    } finally { sqlite.exec("DELETE FROM funcoes WHERE id='f-vazia'") }
  })
  it('GT inclui função externa do escopo institucional e deduplica vínculos', async () => {
    expect((await projetarDestinatariosImportacao(db,{grupoTrabalhoId:'g'},['f','f'])).sort()).toEqual(['m','m2','m5'])
  })
  it.each(['transferência','inativação'])('rejeita GT alterado entre leituras: %s', async mudanca => {
    let mudou = false
    const concorrente = drizzle(sqlite,{schema,logger:{logQuery(query) {
      if (!mudou && query.includes('"vinculos_funcionais"')) {
        mudou = true
        if (mudanca === 'transferência') sqlite.prepare("UPDATE grupos_trabalho SET regional_id='r2' WHERE id='g'").run()
        else sqlite.prepare("UPDATE grupos_trabalho SET ativo=0 WHERE id='g'").run()
      }
    }}})
    try {
      await expect(projetarDestinatariosImportacao(concorrente,{grupoTrabalhoId:'g'},['f'])).rejects.toThrow(/Grupo de Trabalho indisponível/)
      expect(mudou).toBe(true)
      if (mudanca === 'transferência') {
        expect((await projetarDestinatariosImportacao(db,{grupoTrabalhoId:'g'},['f'])).sort()).toEqual(['m','m2','m3'])
      } else {
        await expect(projetarDestinatariosImportacao(db,{grupoTrabalhoId:'g'},['f'])).rejects.toThrow(/Grupo de Trabalho indisponível/)
      }
    } finally { sqlite.prepare("UPDATE grupos_trabalho SET regional_id='r',ativo=1 WHERE id='g'").run() }
    sqlite.exec("INSERT INTO funcoes (id,nome) VALUES ('f-gt-vazia','Vazia GT')")
    try {
      expect(await projetarDestinatariosImportacao(db,{grupoTrabalhoId:'g'},['f-gt-vazia'])).toEqual([])
    } finally { sqlite.exec("DELETE FROM funcoes WHERE id='f-gt-vazia'") }
  })
  it('inclui função comum sem código em Casa distinta e exclui DCO fora da própria Casa', async () => {
    sqlite.prepare("INSERT INTO funcoes (id,nome,codigo) VALUES ('sem-codigo','Comum',NULL)").run()
    const inserir = sqlite.prepare('INSERT INTO vinculos_funcionais (id,membro_id,funcao_id,casa_id) VALUES (?,?,?,?)')
    try {
      inserir.run('comum-casa','m2','sem-codigo','c')
      inserir.run('dco-fora','m2',dcoId,'c')
      expect(await projetarDestinatariosImportacao(db,{casaId:'c'},['sem-codigo'])).toEqual(['m2'])
      expect(await projetarDestinatariosImportacao(db,{casaId:'c'},[dcoId])).toEqual(['m'])
    } finally {
      sqlite.prepare("DELETE FROM vinculos_funcionais WHERE id IN ('comum-casa','dco-fora')").run()
      sqlite.prepare("DELETE FROM funcoes WHERE id='sem-codigo'").run()
    }
  })
  it('nega convocação externa por funções', async () => {
    await expect(projetarDestinatariosImportacao(db,{abrangencia:'NACIONAL'},['f'])).rejects.toThrow(/externa/)
  })
  it('nega escopo ambíguo', async () => {
    await expect(projetarDestinatariosImportacao(db,{setorId:'s',regionalId:'r'},['f'])).rejects.toThrow(/Escopo/)
  })
})
