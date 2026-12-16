import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { Hono } from 'hono'
import * as schema from '../db/schema'
import { setupDb } from './setup'
import { criarSessaoAutenticadaTeste, mesclarAutorizacao } from './auth-test-helper'
import { carregarCatalogoImportacao } from '../services/importacao-agenda-catalogo'
import * as catalogoService from '../services/importacao-agenda-catalogo'
import * as previaService from '../services/importacao-agenda-previa'
import { LimitePublicoImportacao } from '../services/importacao-agenda-conflitos'
import { importacaoAgendaRouter } from '../routes/importacao-agenda'
import { CABECALHO_AGENDA_2027 } from '@piedade/shared'
import { carregarCompromissosImportacao } from '../services/importacao-agenda-existentes'
import * as permissoes from '../security/permissoes'
import { carregarContextoPermissoes } from '../security/permissoes'
import type { Variables } from '../middleware/auth'

const sqlite = new Database(':memory:')
sqlite.pragma('foreign_keys = ON')
const db = drizzle(sqlite, { schema })
const app = new Hono<{ Variables: Variables }>()
app.use('*', async (c, next) => { c.set('db', db); await next() })
app.route('/importacao', importacaoAgendaRouter)
let token = '', membroId = ''
const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
beforeAll(async () => {
  setupDb(sqlite)
  const sessao = await criarSessaoAutenticadaTeste(sqlite, 'importacao-catalogo')
  token = sessao.token
  membroId = sessao.membroId
  sqlite.prepare("DELETE FROM acessos_conta WHERE conta_acesso_id = ?").run(sessao.contaId)
  for (const [r,a,t] of [[1,2,3],[4,5,6]]) {
    sqlite.prepare('INSERT INTO regionais (id,nome) VALUES (?,?)').run(id(r), 'Regional '+r)
    sqlite.prepare('INSERT INTO administracoes (id,regional_id,nome) VALUES (?,?,?)').run(id(a),id(r),'Admin '+a)
    sqlite.prepare('INSERT INTO setores (id,administracao_id,nome) VALUES (?,?,?)').run(id(t),id(a),'Setor '+t)
  }
  sqlite.prepare("INSERT INTO acessos_conta (id,conta_acesso_id,perfil_codigo,escopo_tipo,escopo_id) VALUES (?,?,'GESTOR_AGENDA','SETOR',?)").run(id(7),sessao.contaId,id(3))
  for (const [n,t,owner] of [[8,3,null],[9,6,null],[10,3,membroId]] as const) {
    sqlite.prepare("INSERT INTO locais (id,nome,escopo_tipo,escopo_id,proprietario_membro_id,endereco,numero,cidade,uf) VALUES (?,?,'SETOR',?,?, 'Rua Teste','1','São Paulo','SP')").run(id(n),'Local '+n,id(t),owner)
  }
})
afterAll(() => sqlite.close())
function entrada(setor = 'Setor 3', local = 'Local 8') {
  const row: (string | null)[] = Array(29).fill(null)
  Object.entries({0:'Reunião teste',1:'09/01/2027',2:'19:00',3:'21:00',4:local,6:'PRESENCIAL',7:'TERRITORIAL',8:'SETOR',9:setor,14:'UNICA',28:'TESTE-01'}).forEach(([i,v]) => { row[Number(i)] = v })
  return {cabecalho: [...CABECALHO_AGENDA_2027], linhas:[row]}
}
describe('catálogo institucional de importação', () => {
  it('autoriza somente o setor gerido e exclui locais particulares', async () => {
    const ctx = await carregarCatalogoImportacao(db,membroId,[{tipo:'SETOR',valor:'Setor 3'},{tipo:'SETOR',valor:'Setor 6'}])
    expect(ctx.podeCriar('SETOR',id(3),'TERRITORIAL')).toBe(true)
    expect(ctx.podeCriar('SETOR',id(6),'TERRITORIAL')).toBe(false)
    expect(ctx.catalogo.some(r => r.id === id(10))).toBe(false)
    expect(ctx.podeUsarReferencia(ctx.catalogo.find(r => r.id === id(9))!)).toBe(false)
  })
  it('avalia uma única vez o escopo visível negado, mesmo com 1000 pedidos e aliases', async () => {
    const sessao = await criarSessaoAutenticadaTeste(sqlite, 'importacao-negativa-repetida')
    sqlite.prepare('DELETE FROM acessos_conta WHERE conta_acesso_id = ?').run(sessao.contaId)
    const setor = sqlite.prepare('SELECT s.id,s.nome FROM membros m JOIN casas c ON c.id=m.casa_id JOIN setores s ON s.id=c.setor_id WHERE m.id=?').get(sessao.membroId) as {id:string;nome:string}
    const spy = vi.spyOn(permissoes,'podeGerenciarAgendaNoEscopo')
    try {
      const pedidos = Array.from({length:1000},(_,i)=>({tipo:'SETOR' as const,valor:i%2?setor.id:setor.nome}))
      const ctx = await carregarCatalogoImportacao(db,sessao.membroId,pedidos)
      expect(ctx.podeCriar('SETOR',setor.id,'TERRITORIAL')).toBe(false)
      expect(spy).toHaveBeenCalledTimes(1)
      expect(spy).toHaveBeenCalledWith(db,sessao.membroId,'SETOR',setor.id)
    } finally { spy.mockRestore() }
  })
  it('autoriza local legado e seu espaço apenas com escopo territorial gerido', async () => {
    const legado=id(70), sala=id(71), particular=id(72), incompleto=id(73), inativo=id(74), salaParticular=id(75)
    const inserir=sqlite.prepare("INSERT INTO locais (id,nome,escopo_tipo,escopo_id,proprietario_membro_id,ativo,endereco,numero,cidade,uf) VALUES (?,?,?,?,?,?,'Rua Teste','1','São Paulo','SP')")
    try {
      inserir.run(legado,'Local legado',null,null,null,1)
      inserir.run(particular,'Legado particular',null,null,membroId,1)
      inserir.run(incompleto,'Escopo incompleto','SETOR',null,null,1)
      inserir.run(inativo,'Legado inativo',null,null,null,0)
      sqlite.prepare('INSERT INTO espacos_local (id,local_id,nome,proprietario_membro_id) VALUES (?,?,?,?),(?,?,?,?)').run(sala,legado,'Sala legado',null,salaParticular,particular,'Sala particular',membroId)
      const ctx=await carregarCatalogoImportacao(db,membroId,[{tipo:'SETOR',valor:'Setor 3'}])
      const permitido=(identificador:string)=>ctx.catalogo.some(r=>r.id===identificador && ctx.podeUsarReferencia(r))
      expect(permitido(legado)).toBe(true)
      expect(permitido(sala)).toBe(true)
      for (const n of [id(9),particular,incompleto,inativo,salaParticular]) expect(permitido(n)).toBe(false)
      const semEscopo=await carregarCatalogoImportacao(db,membroId,[{tipo:'SETOR',valor:'Setor 6'}])
      expect(semEscopo.podeUsarReferencia(semEscopo.catalogo.find(r=>r.id===legado)!)).toBe(false)
      const payload=entrada('Setor 3','Local legado')
      payload.linhas[0][11]='Sala legado'
      const enviar=()=>app.request('/importacao/previa',mesclarAutorizacao(token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}))
      const autorizado=await enviar()
      expect(autorizado.status).toBe(200)
      expect(await autorizado.json()).toMatchObject({erros:[],totalOcorrencias:1,confirmacaoDisponivel:false})
      payload.linhas[0][9]='Setor 6'
      const negado=await enviar()
      expect(negado.status).toBe(200)
      expect(await negado.json()).toMatchObject({linhasValidas:[],totalOcorrencias:0,confirmacaoDisponivel:false})
    } finally {
      sqlite.prepare('DELETE FROM espacos_local WHERE id IN (?,?)').run(sala,salaParticular)
      sqlite.prepare('DELETE FROM locais WHERE id IN (?,?,?,?)').run(legado,particular,incompleto,inativo)
    }
  })
  it('aceita o próprio gestor fora da residência como organizador explícito ou implícito da série', async () => {
    const sessao=await criarSessaoAutenticadaTeste(sqlite,'importacao-auto-organizador')
    const ator=id(88)
    sqlite.prepare('INSERT INTO membros (id,nome,casa_id) VALUES (?,?,?)').run(ator,'Gestor fora da residência','importacao-auto-organizador-casa')
    sqlite.prepare('UPDATE contas_acesso SET membro_id=? WHERE id=?').run(ator,sessao.contaId)
    sqlite.prepare('UPDATE sessoes SET membro_id=? WHERE conta_acesso_id=?').run(ator,sessao.contaId)
    sqlite.prepare('DELETE FROM acessos_conta WHERE conta_acesso_id=?').run(sessao.contaId)
    sqlite.prepare("INSERT INTO acessos_conta (id,conta_acesso_id,perfil_codigo,escopo_tipo,escopo_id) VALUES (?,?,'GESTOR_AGENDA','SETOR',?)").run(id(89),sessao.contaId,id(3))
    const payload=entrada()
    payload.linhas[0][14]='SEMANAL'
    payload.linhas[0][15]='30/01/2027'
    payload.linhas[0][16]='SABADO'
    const enviar=()=>app.request('/importacao/previa',mesclarAutorizacao(sessao.token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}))
    const implicito=await enviar()
    expect(implicito.status).toBe(200)
    const antes=await implicito.json()
    expect(antes).toMatchObject({erros:[],linhasValidas:[{tipo:'SERIE'}],confirmacaoDisponivel:false})
    payload.linhas[0][12]=ator
    const explicito=await enviar()
    expect(explicito.status).toBe(200)
    expect(await explicito.json()).toEqual(antes)
    const ctx=await carregarCatalogoImportacao(db,ator,[{tipo:'SETOR',valor:'Setor 3'},{tipo:'SETOR',valor:'Setor 6'}])
    expect(ctx.podeOrganizar?.(ator,'SETOR',id(3),'TERRITORIAL')).toBe(true)
    expect(ctx.podeOrganizar?.(ator,'SETOR',id(6),'TERRITORIAL')).toBe(false)
    expect(ctx.podeOrganizar?.(ator,null,null,'NACIONAL')).toBe(false)
  })
  it('nega prévia sem autenticação', async () => {
    const res = await app.request('/importacao/previa',{method:'POST',body:JSON.stringify(entrada())})
    expect(res.status).toBe(401)
  })
  it('prévia autorizada não permite confirmação nem grava eventos', async () => {
    const antes = sqlite.prepare('SELECT count(*) AS n FROM eventos').get()
    const res = await app.request('/importacao/previa',mesclarAutorizacao(token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(entrada())}))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({erros:[],totalOcorrencias:1,confirmacaoDisponivel:false,conflitosExistentesVerificados:false})
    expect(sqlite.prepare('SELECT count(*) AS n FROM eventos').get()).toEqual(antes)
  })
  it('retorna 500 sem expor exceção inesperada no carregamento do catálogo', async () => {
    const spy=vi.spyOn(catalogoService,'carregarCatalogoImportacao').mockRejectedValueOnce(new Error('falha privada de infraestrutura'))
    try {
      const res=await app.request('/importacao/previa',mesclarAutorizacao(token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(entrada())}))
      expect(res.status).toBe(500)
      expect(await res.json()).toEqual({error:'Não foi possível preparar a importação',confirmacaoDisponivel:false})
      expect(spy).toHaveBeenCalledTimes(1)
    } finally { spy.mockRestore() }
  })
  it('mantém orçamento de ocorrências e comparações como erro controlado 400', async () => {
    const { LimiteAnaliseImportacao }=await import('../services/importacao-agenda-conflitos')
    const spy=vi.spyOn(previaService,'prepararPreviaAgenda2027ComPublico').mockRejectedValueOnce(new LimiteAnaliseImportacao('Limite de ocorrências da importação excedido'))
    try {
      const res=await app.request('/importacao/previa',mesclarAutorizacao(token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(entrada())}))
      expect(res.status).toBe(400)
      expect(await res.json()).toMatchObject({code:'LIMITE_ANALISE_IMPORTACAO',confirmacaoDisponivel:false})
    } finally { spy.mockRestore() }
  })
  it('retorna falha controlada sem prévia parcial ao exceder orçamento de público', async () => {
    const spy=vi.spyOn(previaService,'prepararPreviaAgenda2027ComPublico').mockRejectedValueOnce(new LimitePublicoImportacao())
    const antes=sqlite.prepare('SELECT count(*) AS n FROM eventos').get()
    try {
      const res=await app.request('/importacao/previa',mesclarAutorizacao(token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(entrada())}))
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({error:'Limite de análise de público excedido; divida a importação',code:'LIMITE_PUBLICO_IMPORTACAO',confirmacaoDisponivel:false})
      expect(sqlite.prepare('SELECT count(*) AS n FROM eventos').get()).toEqual(antes)
      expect(spy).toHaveBeenCalledTimes(1)
    } finally { spy.mockRestore() }
  })
  it('aceita 100000 destinatários projetados e rejeita integralmente o primeiro excedente pela rota real', async () => {
    const casa = id(60), funcao = id(61), extra = id(62)
    const snapshot = () => ['eventos','series_recorrencia','convocacoes','convocacao_destinatarios'].map(t =>
      sqlite.prepare('SELECT count(*) AS n FROM ' + t).get())
    const semGravacao = snapshot()
    try {
      sqlite.transaction(() => {
        sqlite.prepare('INSERT INTO casas (id,setor_id,nome) VALUES (?,?,?)').run(casa,id(3),'Casa limite')
        sqlite.prepare('INSERT INTO funcoes (id,nome,codigo) VALUES (?,?,?),(?,?,?)').run(funcao,'Função limite','IMP_LIMITE',extra,'Função extra','IMP_EXTRA')
        const inserirMembro = sqlite.prepare('INSERT INTO membros (id,nome,casa_id) VALUES (?,?,?)')
        const vincular = sqlite.prepare('INSERT INTO vinculos_funcionais (id,membro_id,funcao_id,setor_id) VALUES (?,?,?,?)')
        for (let i=0;i<10000;i++) {
          inserirMembro.run('imp-limite-membro-'+i,'Membro fictício '+i,casa)
          vincular.run('imp-limite-vinculo-'+i,'imp-limite-membro-'+i,funcao,id(3))
        }
        vincular.run('imp-limite-extra','imp-limite-membro-0',extra,id(3))
      })()
      const payload=entrada()
      payload.linhas=Array.from({length:10},(_,i)=>{
        const linha=[...payload.linhas[0]]
        linha[1]=String(i+1).padStart(2,'0')+'/02/2027'
        linha[13]='IMP_LIMITE'
        linha[28]='LIMITE-'+i
        return linha
      })
      const enviar=()=>app.request('/importacao/previa',mesclarAutorizacao(token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}))
      const exato=await enviar()
      expect(exato.status).toBe(200)
      const previa=await exato.json()
      expect(previa).toMatchObject({erros:[],totalOcorrencias:10,linhasValidas:expect.arrayContaining([{linha:14,tipo:'EVENTO',possuiConvocacao:true}]),confirmacaoDisponivel:false})
      expect(JSON.stringify(previa)).not.toContain('imp-limite-membro-')
      const ultima=[...payload.linhas[0]]
      ultima[1]='11/02/2027'; ultima[13]='IMP_EXTRA'; ultima[28]='LIMITE-EXTRA'
      payload.linhas.push(ultima)
      const excedente=await enviar()
      expect(excedente.status).toBe(400)
      expect(await excedente.json()).toEqual({error:'Limite de análise de público excedido; divida a importação',code:'LIMITE_PUBLICO_IMPORTACAO',confirmacaoDisponivel:false})
      expect(snapshot()).toEqual(semGravacao)
    } finally {
      sqlite.prepare('DELETE FROM vinculos_funcionais WHERE funcao_id IN (?,?)').run(funcao,extra)
      sqlite.prepare('DELETE FROM membros WHERE casa_id=?').run(casa)
      sqlite.prepare('DELETE FROM funcoes WHERE id IN (?,?)').run(funcao,extra)
      sqlite.prepare('DELETE FROM casas WHERE id=?').run(casa)
    }
  }, 30000)
  it.each([['Setor 3','Local 8',true],['Setor 6','Local 9',false]] as const)('normaliza escopo sem ampliar autorização: %s',async (setor,local,permitido) => {
    const payload = entrada(setor,local)
    payload.linhas[0][8] = ' SETOR '
    const res = await app.request('/importacao/previa',mesclarAutorizacao(token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}))
    expect(res.status).toBe(200)
    const body = await res.json() as {erros:unknown[];linhasValidas:unknown[];confirmacaoDisponivel:boolean}
    expect(body.linhasValidas).toHaveLength(permitido ? 1 : 0)
    expect(body.erros.length === 0).toBe(permitido)
    expect(body.confirmacaoDisponivel).toBe(false)
  })
  it.each([['Setor 6','Local 9'],['Setor 3','Local 9'],['Setor 3','Local 10']])('bloqueia referência fora do escopo ou particular %s %s',async (setor,local) => {
    const res = await app.request('/importacao/previa',mesclarAutorizacao(token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(entrada(setor,local))}))
    expect(res.status).toBe(200)
    const body = await res.json() as {erros:unknown[];linhasValidas:unknown[]}
    expect(body.erros.length).toBeGreaterThan(0)
    expect(body.linhasValidas).toEqual([])
    expect(JSON.stringify(body)).not.toContain(id(6))
  })
  it('consulta conflitos visíveis sem revelar título ou ID e exclui eventos inativos, privados e de outro território', async () => {
    const inserir = sqlite.prepare("INSERT INTO eventos (id,titulo,modalidade,inicio_em,fim_em,setor_id,local_id,ativo,pessoal,criador_membro_id) VALUES (?,?,'PRESENCIAL','2027-01-09T22:00:00.000Z','2027-01-10T00:00:00.000Z',?,?,?,?,?)")
    try {
      inserir.run(id(20),'Visível reservado',id(3),id(8),1,0,membroId)
      inserir.run(id(21),'Outro território reservado',id(6),id(8),1,0,null)
      inserir.run(id(22),'Inativo reservado',id(3),id(8),0,0,membroId)
      inserir.run(id(23),'Particular reservado',id(3),id(8),1,1,membroId)
      const res = await app.request('/importacao/previa',mesclarAutorizacao(token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(entrada())}))
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body).toMatchObject({compromissosVisiveisConsultados:true,confirmacaoDisponivel:false,publicoIncompleto:true,achados:[{linha:5,outraLinha:null,tipo:'OCUPACAO_LOCAL'}]})
      expect(JSON.stringify(body)).not.toContain('reservado')
      for (const n of [20,21,22,23]) expect(JSON.stringify(body)).not.toContain(id(n))
    } finally {
      sqlite.prepare('DELETE FROM eventos WHERE id IN (?,?,?,?)').run(id(20),id(21),id(22),id(23))
    }
  })

  it('lê publicação e destinatários no mesmo snapshot durante publicação e cancelamento', async () => {
    const inserir = sqlite.prepare("INSERT INTO eventos (id,titulo,modalidade,inicio_em,fim_em,setor_id,local_id,criador_membro_id) VALUES (?,?,'PRESENCIAL','2027-01-09T22:00:00.000Z','2027-01-10T00:00:00.000Z',?,?,?)")
    try {
      for (const n of [50,51,52,53,59,63]) inserir.run(id(n),'Evento teste '+n,id(3),id(8),membroId)
      const convocar = sqlite.prepare('INSERT INTO convocacoes (id,evento_id,status) VALUES (?,?,?)')
      convocar.run(id(54),id(50),'PUBLICADA')
      convocar.run(id(55),id(51),'RASCUNHO')
      convocar.run(id(56),id(52),'PUBLICADA')
      convocar.run(id(64),id(59),'PUBLICADA')
      convocar.run(id(65),id(63),'PUBLICADA')
      sqlite.prepare("INSERT INTO membros (id,nome,casa_id,ativo) SELECT ?,'Inativo',casa_id,0 FROM membros WHERE id=?").run(id(66),membroId)
      const destinatario = sqlite.prepare('INSERT INTO convocacao_destinatarios (id,convocacao_id,membro_id) VALUES (?,?,?)')
      destinatario.run(id(57),id(54),membroId)
      destinatario.run(id(67),id(64),membroId)
      destinatario.run(id(68),id(65),id(66))
      const contexto = await carregarContextoPermissoes(db,membroId)
      let consultasPublico = 0
      let mudou = false
      const concorrente = drizzle(sqlite,{schema,logger:{logQuery(query) {
        if (query.includes('left join "convocacoes"')) consultasPublico++
        if (!mudou && query.includes('left join "convocacoes"') && query.includes('"convocacao_destinatarios"')) {
          sqlite.transaction(() => {
            sqlite.prepare("UPDATE convocacoes SET status='PUBLICADA' WHERE id=?").run(id(55))
            destinatario.run(id(58),id(55),membroId)
            sqlite.prepare("UPDATE convocacoes SET status='CANCELADA' WHERE id=?").run(id(54))
          })()
          mudou = true
        }
      }}})
      const ocorrencias = await carregarCompromissosImportacao(concorrente,contexto)
      const publico = (n:number) => ocorrencias.find(o=>o.chave===id(n))?.membrosIds
      expect(mudou).toBe(true)
      expect(consultasPublico).toBe(1)
      expect(publico(50)).toBeUndefined()
      expect(publico(51)).toEqual([membroId])
      expect(publico(59)).toEqual(publico(51))
      expect(publico(52)).toEqual([])
      expect(publico(63)).toEqual([]) // publicada com destinatário inativo
      expect(publico(53)).toBeUndefined()
    } finally {
      sqlite.prepare('DELETE FROM convocacao_destinatarios WHERE id IN (?,?,?,?)').run(id(57),id(58),id(67),id(68))
      sqlite.prepare('DELETE FROM convocacoes WHERE id IN (?,?,?,?,?)').run(id(54),id(55),id(56),id(64),id(65))
      sqlite.prepare('DELETE FROM eventos WHERE id IN (?,?,?,?,?,?)').run(id(50),id(51),id(52),id(53),id(59),id(63))
      sqlite.prepare('DELETE FROM membros WHERE id=?').run(id(66))
    }
  })

  it('lê PA, publicação e público no mesmo snapshot mesmo após a seleção dos IDs', async () => {
    const paA=id(80), paB=id(81), casa=id(82), membro=id(83), evento=id(84), convocacao=id(85), destinatario=id(86)
    try {
      sqlite.prepare('INSERT INTO pontos_atendimento (id,setor_id,nome) VALUES (?,?,?),(?,?,?)').run(paA,id(3),'PA anterior',paB,id(3),'PA vigente')
      sqlite.prepare('INSERT INTO casas (id,setor_id,nome,ponto_atendimento_id) VALUES (?,?,?,?)').run(casa,id(3),'Casa PA vigente',paB)
      sqlite.prepare('INSERT INTO membros (id,nome,casa_id) VALUES (?,?,?)').run(membro,'Membro PA vigente',casa)
      sqlite.prepare("INSERT INTO eventos (id,titulo,modalidade,inicio_em,fim_em,setor_id,local_id,ponto_atendimento_id) VALUES (?,?,'PRESENCIAL','2027-01-09T22:00:00.000Z','2027-01-10T00:00:00.000Z',?,?,?)").run(evento,'Evento de PA',id(3),id(8),paA)
      sqlite.prepare("INSERT INTO convocacoes (id,evento_id,status) VALUES (?,?,'RASCUNHO')").run(convocacao,evento)
      const contexto=await carregarContextoPermissoes(db,membroId)
      const atualizar=sqlite.transaction(()=>{
        sqlite.prepare('UPDATE eventos SET ponto_atendimento_id=? WHERE id=?').run(paB,evento)
        sqlite.prepare('INSERT INTO convocacao_destinatarios (id,convocacao_id,membro_id) VALUES (?,?,?)').run(destinatario,convocacao,membro)
        sqlite.prepare("UPDATE convocacoes SET status='PUBLICADA' WHERE id=?").run(convocacao)
      })
      let mudou=false
      const concorrente=drizzle(sqlite,{schema,logger:{logQuery(query) {
        if (!mudou && query.includes('left join "convocacoes"') && query.includes('"convocacao_destinatarios"')) { atualizar(); mudou=true }
      }}})
      const durante=(await carregarCompromissosImportacao(concorrente,contexto)).find(o=>o.chave===evento)
      const depois=(await carregarCompromissosImportacao(db,contexto)).find(o=>o.chave===evento)
      expect(mudou).toBe(true)
      expect(durante).toMatchObject({pontoAtendimentoId:paB,membrosIds:[membro]})
      expect(durante).toEqual(depois)
    } finally {
      sqlite.prepare('DELETE FROM convocacao_destinatarios WHERE id=?').run(destinatario)
      sqlite.prepare('DELETE FROM convocacoes WHERE id=?').run(convocacao)
      sqlite.prepare('DELETE FROM eventos WHERE id=?').run(evento)
      sqlite.prepare('DELETE FROM membros WHERE id=?').run(membro)
      sqlite.prepare('DELETE FROM casas WHERE id=?').run(casa)
      sqlite.prepare('DELETE FROM pontos_atendimento WHERE id IN (?,?)').run(paA,paB)
    }
  })

  it.each(['eventos','destinatarios'] as const)('informa limite anual de %s existentes pela rota, mesmo com uma linha', async tipo => {
    const prefixo='imp-exist-limite-'
    try {
      sqlite.transaction(()=>{
        const inserir=sqlite.prepare("INSERT INTO eventos (id,titulo,modalidade,inicio_em,fim_em,setor_id,local_id) VALUES (?,?,'PRESENCIAL','2027-03-01T12:00:00Z','2027-03-01T13:00:00Z',?,?)")
        const n=tipo==='eventos'?10001:1001
        for(let i=0;i<n;i++) inserir.run(prefixo+i,'Evento limite',id(3),id(8))
        if(tipo==='destinatarios') {
          const casa=id(87)
          sqlite.prepare('INSERT INTO casas (id,setor_id,nome) VALUES (?,?,?)').run(casa,id(3),'Casa limite existentes')
          const add=sqlite.prepare('INSERT INTO membros (id,nome,casa_id) VALUES (?,?,?)')
          for(let i=0;i<100;i++) add.run(prefixo+'m'+i,'Membro limite '+i,casa)
          const conv=sqlite.prepare("INSERT INTO convocacoes (id,evento_id,status) VALUES (?,?,'PUBLICADA')")
          const dest=sqlite.prepare('INSERT INTO convocacao_destinatarios (id,convocacao_id,membro_id) VALUES (?,?,?)')
          for(let i=0;i<n;i++){
            conv.run(prefixo+'c'+i,prefixo+i)
            for(let j=0;j<(i===1000?1:100);j++) dest.run(prefixo+'d'+i+'-'+j,prefixo+'c'+i,prefixo+'m'+j)
          }
        }
      })()
      const res=await app.request('/importacao/previa',mesclarAutorizacao(token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(entrada())}))
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({code:tipo==='eventos'?'LIMITE_EVENTOS_EXISTENTES':'LIMITE_DESTINATARIOS_EXISTENTES',
        error:expect.stringContaining('Dividir a planilha não reduz a consulta anual.'),confirmacaoDisponivel:false})
    } finally {
      sqlite.exec("DELETE FROM convocacao_destinatarios WHERE id LIKE 'imp-exist-limite-%'; DELETE FROM convocacoes WHERE id LIKE 'imp-exist-limite-%'; DELETE FROM eventos WHERE id LIKE 'imp-exist-limite-%'; DELETE FROM membros WHERE id LIKE 'imp-exist-limite-%'")
      sqlite.prepare('DELETE FROM casas WHERE id=?').run(id(87))
    }
  }, 30000)

  it('autoriza delegação somente para organizador ativo do escopo gerido', async () => {
    sqlite.prepare('INSERT INTO casas (id,setor_id,nome) VALUES (?,?,?),(?,?,?)').run(id(30),id(3),'Casa A',id(31),id(6),'Casa B')
    const add = sqlite.prepare('INSERT INTO membros (id,nome,casa_id,ativo) VALUES (?,?,?,?)')
    add.run(id(32),'Organizador A',id(30),1)
    add.run(id(33),'Organizador B',id(31),1)
    add.run(id(34),'Organizador Inativo',id(30),0)
    const ctx = await carregarCatalogoImportacao(db,membroId,[{tipo:'SETOR',valor:'Setor 3'}])
    expect(ctx.podeOrganizar?.(id(32),'SETOR',id(3),'TERRITORIAL')).toBe(true)
    expect(ctx.podeOrganizar?.(id(33),'SETOR',id(3),'TERRITORIAL')).toBe(false)
    expect(ctx.podeOrganizar?.(id(34),'SETOR',id(3),'TERRITORIAL')).toBe(false)
    expect(ctx.podeOrganizar?.(id(32),'SETOR',id(6),'TERRITORIAL')).toBe(false)
  })
  it('gestão automática da própria Casa não autoriza delegação a terceiro', async () => {
    const sessao = await criarSessaoAutenticadaTeste(sqlite, 'importacao-sem-delegacao')
    sqlite.prepare('DELETE FROM acessos_conta WHERE conta_acesso_id = ?').run(sessao.contaId)
    sqlite.prepare('INSERT INTO membros (id,nome,casa_id,ativo) VALUES (?,?,?,1)').run(id(35),'Terceiro', 'importacao-sem-delegacao-casa')
    const ctx = await carregarCatalogoImportacao(db,sessao.membroId,[{tipo:'CASA',valor:'importacao-sem-delegacao-casa'}])
    expect(ctx.podeCriar('CASA','importacao-sem-delegacao-casa','TERRITORIAL')).toBe(true)
    expect(ctx.podeOrganizar?.(sessao.membroId,'CASA','importacao-sem-delegacao-casa','TERRITORIAL')).toBe(true)
    expect(ctx.podeOrganizar?.(id(35),'CASA','importacao-sem-delegacao-casa','TERRITORIAL')).toBe(false)
  })

  it('detecta sobreposição de público importado com convocação publicada visível sem expor membros', async () => {
    sqlite.prepare('INSERT INTO casas (id,setor_id,nome) VALUES (?,?,?)').run(id(40),id(3),'Casa conflito')
    sqlite.prepare('INSERT INTO membros (id,nome,casa_id) VALUES (?,?,?)').run(id(41),'Membro reservado',id(40))
    sqlite.prepare('INSERT INTO funcoes (id,nome,codigo) VALUES (?,?,?)').run(id(42),'Função conflito','IMP_CONFLITO')
    sqlite.prepare('INSERT INTO vinculos_funcionais (id,membro_id,funcao_id,setor_id) VALUES (?,?,?,?)').run(id(43),id(41),id(42),id(3))
    sqlite.prepare("INSERT INTO eventos (id,titulo,modalidade,inicio_em,fim_em,setor_id,local_id,criador_membro_id) VALUES (?,?,'PRESENCIAL','2027-01-09T22:30:00.000Z','2027-01-10T00:30:00.000Z',?,?,?)").run(id(44),'Evento reservado',id(3),id(8),membroId)
    sqlite.prepare("INSERT INTO convocacoes (id,evento_id,status) VALUES (?,?,'PUBLICADA')").run(id(45),id(44))
    sqlite.prepare('INSERT INTO convocacao_destinatarios (id,convocacao_id,membro_id) VALUES (?,?,?)').run(id(46),id(45),id(41))
    try {
      const payload = entrada()
      payload.linhas[0][13] = 'IMP_CONFLITO'
      const res = await app.request('/importacao/previa',mesclarAutorizacao(token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}))
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body).toMatchObject({erros:[],confirmacaoDisponivel:false,achados:expect.arrayContaining([{linha:5,outraLinha:null,tipo:'SOBREPOSICAO',inicioEm:'2027-01-09T22:00:00.000Z'}])})
      expect(JSON.stringify(body)).not.toContain(id(41))
      expect(JSON.stringify(body)).not.toContain('reservado')
    } finally {
      sqlite.prepare('DELETE FROM convocacao_destinatarios WHERE id = ?').run(id(46))
      sqlite.prepare('DELETE FROM convocacoes WHERE id = ?').run(id(45))
      sqlite.prepare('DELETE FROM eventos WHERE id = ?').run(id(44))
    }
  })

})
