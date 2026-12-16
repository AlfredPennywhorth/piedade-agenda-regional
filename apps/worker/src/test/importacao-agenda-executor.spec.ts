import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { EventoCreate, SerieCreate, CABECALHO_AGENDA_2027, validarLinhasAgenda2027 } from '@piedade/shared'
import * as schema from '../db/schema'
import { setupDb } from './setup'
import { executarImportacaoLaboratorio, digestLaboratorio, executarRevalidadoLaboratorio } from './importacao-agenda-executor-lab'

import { ensaiarAutorizacaoRealLaboratorio } from './importacao-agenda-autorizacao-lab'
import { instalarVersionamentoLaboratorio } from './importacao-agenda-versionamento-lab'

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12,'0')
const ator = id(1), setor = id(4), local = id(5), funcao = id(6)
const base = { titulo:'Reunião fictícia', modalidade:'PRESENCIAL' as const, setorId:setor, localId:local }
function registros() {
  return [
    { linha:5, codigo:'A', tipo:'EVENTO', grupoAlternativo:null, convocacao:null, payload:EventoCreate.parse({...base,inicioEm:'2027-01-09T22:00:00.000Z',fimEm:'2027-01-10T00:00:00.000Z'}) },
    { linha:6, codigo:'B', tipo:'SERIE', grupoAlternativo:null, convocacao:{status:'RASCUNHO' as const,funcaoIds:[funcao],observacoes:null}, payload:SerieCreate.parse({...base,frequencia:'SEMANAL',dataInicio:'2027-01-09',dataFim:'2027-01-23',diaSemana:6,horarioInicio:'19:00',horarioFim:'21:00'}) },
  ]
}
function ambiente() {
  const sqlite = new Database(':memory:')
  sqlite.pragma('foreign_keys = ON')
  setupDb(sqlite)
  sqlite.prepare('INSERT INTO regionais (id,nome) VALUES (?,?)').run(id(2),'Regional teste')
  sqlite.prepare('INSERT INTO administracoes (id,regional_id,nome) VALUES (?,?,?)').run(id(3),id(2),'Admin teste')
  sqlite.prepare('INSERT INTO setores (id,administracao_id,nome) VALUES (?,?,?)').run(setor,id(3),'Setor teste')
  sqlite.prepare('INSERT INTO casas (id,setor_id,nome) VALUES (?,?,?)').run(id(7),setor,'Casa teste')
  sqlite.prepare('INSERT INTO membros (id,nome,casa_id,ativo) VALUES (?,?,?,1)').run(ator,'Ator fictício',id(7))
  sqlite.prepare("INSERT INTO locais (id,nome,escopo_tipo,escopo_id,endereco,numero,cidade,uf) VALUES (?,?,'SETOR',?,'Rua Teste','1','São Paulo','SP')").run(local,'Local teste',setor)
  sqlite.prepare('INSERT INTO funcoes (id,nome,codigo) VALUES (?,?,?)').run(funcao,'Função teste','IMP_TESTE')
  sqlite.exec('CREATE TABLE lab_importacao_recibos (namespace TEXT NOT NULL,lote TEXT NOT NULL,digest TEXT NOT NULL,resultado TEXT NOT NULL,PRIMARY KEY(namespace,lote)); CREATE TABLE lab_importacao_codigos (namespace TEXT NOT NULL,codigo TEXT NOT NULL,lote TEXT NOT NULL,PRIMARY KEY(namespace,codigo),FOREIGN KEY(namespace,lote) REFERENCES lab_importacao_recibos(namespace,lote)); CREATE TABLE lab_importacao_estado (id INTEGER PRIMARY KEY,versao INTEGER NOT NULL); INSERT INTO lab_importacao_estado VALUES (1,1); CREATE TABLE lab_importacao_guardas (ok INTEGER NOT NULL CHECK(ok=1));')
  return {sqlite,db:drizzle(sqlite,{schema})}
}
const tabelas = ['series_recorrencia','eventos','convocacoes','convocacao_funcoes','auditoria_logs','convocacao_destinatarios']
describe('Executor de importação — schema real em SQLite isolado', () => {
  it('grava série, ocorrências, funções e auditoria em um lote, sem publicar', async () => {
    const {sqlite,db} = ambiente()
    try {
      const antes = tabelas.map(t => Number((sqlite.prepare('SELECT count(*) n FROM '+t).get() as {n:number}).n))
      const r = await executarImportacaoLaboratorio(db,registros(),ator)
      expect(r.series).toHaveLength(1)
      expect(r.eventos).toHaveLength(4)
      expect(r.convocacoes).toHaveLength(3)
      const depois = tabelas.map(t => Number((sqlite.prepare('SELECT count(*) n FROM '+t).get() as {n:number}).n))
      expect(depois.map((n,i)=>n-antes[i])).toEqual([1,4,3,3,8,0])
      expect(sqlite.prepare("SELECT count(*) n FROM convocacoes WHERE status='RASCUNHO' AND publicada_em IS NULL").get()).toEqual({n:3})
      expect(sqlite.prepare('SELECT count(*) n FROM eventos WHERE serie_recorrencia_id=? AND recorrencia_origem_inicio_em=inicio_em').get(r.series[0])).toEqual({n:3})
    } finally {sqlite.close()}
  })
  it('reverte todos os registros se a auditoria final falhar',async () => {
    const {sqlite,db} = ambiente()
    try {
      const snapshot = () => tabelas.map(t=>sqlite.prepare('SELECT * FROM '+t).all())
      const antes = snapshot()
      sqlite.exec("CREATE TRIGGER lab_falha_audit BEFORE INSERT ON auditoria_logs WHEN NEW.acao='CONVOCACAO_CRIADA' BEGIN SELECT RAISE(ABORT,'falha fictícia'); END;")
      await expect(executarImportacaoLaboratorio(db,registros(),ator)).rejects.toThrow()
      expect(snapshot()).toEqual(antes)
    } finally {sqlite.close()}
  })
})

describe('Recibo e guarda integrados ao executor isolado', () => {
  it('recupera o recibo original e rejeita digest divergente; reverte lote com versão obsoleta', async () => {
    const {sqlite,db} = ambiente()
    try {
      const controle = { namespace:'teste/2027', lote:'lote-a', digest:await digestLaboratorio(registros(),ator,'teste/2027'), versao:1 }
      const primeiro = await executarImportacaoLaboratorio(db,registros(),ator,controle)
      const snapshot = () => [...tabelas,'lab_importacao_recibos','lab_importacao_codigos','lab_importacao_guardas'].map(t=>sqlite.prepare('SELECT * FROM '+t).all())
      const antes = snapshot()
      expect(await executarImportacaoLaboratorio(db,registros(),ator,controle)).toEqual(primeiro)
      await expect(executarImportacaoLaboratorio(db,registros(),ator,{...controle,digest:'b'.repeat(64)})).rejects.toThrow('DIGEST_INVALIDO')
      sqlite.exec('UPDATE lab_importacao_estado SET versao=2 WHERE id=1')
      await expect(executarImportacaoLaboratorio(db,registros(),ator,{...controle,lote:'lote-b'})).rejects.toThrow()
      expect(snapshot()).toEqual(antes)
    } finally {sqlite.close()}
  })
})

describe('Vinculação do conteúdo e recuperação concorrente', () => {
  it('rejeita adulteração e troca de operador antes de recuperar recibo; converge replays concorrentes', async () => {
    const {sqlite,db} = ambiente()
    try {
      const entrada = registros()
      const controle = { namespace:'teste/2027', lote:'lote-concorrente', digest:await digestLaboratorio(entrada,ator,'teste/2027'), versao:1 }
      const [a,b] = await Promise.all([
        executarImportacaoLaboratorio(db,entrada,ator,controle),
        executarImportacaoLaboratorio(db,entrada,ator,controle),
      ])
      expect(a).toEqual(b)
      const snapshot = () => [...tabelas,'lab_importacao_recibos'].map(t=>sqlite.prepare('SELECT * FROM '+t).all())
      const antes = snapshot()
      const alterada = registros()
      alterada[0].payload.titulo = 'Conteúdo alterado'
      await expect(executarImportacaoLaboratorio(db,alterada,ator,controle)).rejects.toThrow('DIGEST_INVALIDO')
      await expect(executarImportacaoLaboratorio(db,entrada,id(99),controle)).rejects.toThrow('DIGEST_INVALIDO')
      await expect(executarImportacaoLaboratorio(db,entrada,ator,{...controle,namespace:'outro/2027'})).rejects.toThrow('DIGEST_INVALIDO')
      const novoDigest = await digestLaboratorio(alterada,ator,controle.namespace)
      await expect(executarImportacaoLaboratorio(db,alterada,ator,{...controle,digest:novoDigest})).rejects.toThrow('CONTEUDO_DIFERENTE')
      expect(await executarImportacaoLaboratorio(db,entrada,ator,controle)).toEqual(a)
      expect(snapshot()).toEqual(antes)
    } finally {sqlite.close()}
  })
})

describe('Guarda atômica após revalidação do contexto', () => {
  it.each(['permissão','cadastro','conflito'])('reverte lote quando muda %s durante a leitura do contexto', async (mudanca) => {
    const {sqlite,db} = ambiente()
    try {
      const { resolverRegistroAgenda2027 } = await import('../services/importacao-agenda-resolver')
      const { planejarPersistenciaAgenda2027 } = await import('../services/importacao-agenda-plano')
      const { digestIdentidadeImportacao } = await import('../services/importacao-agenda-identidade')
      const row: (string|null)[] = Array(29).fill(null)
      Object.entries({0:'Reunião fictícia',1:'09/01/2027',2:'19:00',3:'21:00',4:'Local teste',6:'PRESENCIAL',7:'TERRITORIAL',8:'SETOR',9:'Setor teste',14:'UNICA',28:'A'}).forEach(([i,v])=>{row[Number(i)]=v})
      const entrada = {cabecalho:[...CABECALHO_AGENDA_2027],linhas:[row]}
      const resolucao: Parameters<typeof resolverRegistroAgenda2027>[1] = {
        catalogo:[{id:setor,tipo:'SETOR',nome:'Setor teste',ativo:true},{id:local,tipo:'LOCAL',nome:'Local teste',ativo:true}],
        podeUsarReferencia:()=>true,podeCriar:()=>true,
      }
      const registro = resolverRegistroAgenda2027(validarLinhasAgenda2027(entrada.cabecalho,entrada.linhas).registros[0],resolucao).registro!
      const plano = planejarPersistenciaAgenda2027([registro],ator)
      const namespace = 'teste/2027'
      const digest = await digestIdentidadeImportacao({atorId:ator,namespace,celulas:entrada,plano:JSON.parse(JSON.stringify({plano,publicos:[[5,[ator]]]}))})
      const contexto = {atorId:ator,namespace,resolucao,existentes:[],projetarPublico:async()=>[ator],coberturaIntegral:true}
      const snapshot = () => [...tabelas,'lab_importacao_recibos','lab_importacao_codigos','lab_importacao_guardas'].map(t=>sqlite.prepare('SELECT * FROM '+t).all())
      // Instalar gatilhos apenas neste cenário, após preparar os dados fictícios.
      sqlite.prepare("INSERT INTO contas_acesso (id,membro_id,status,ativado_em) VALUES (?,?,'ATIVA',CURRENT_TIMESTAMP)").run(id(8),ator)
      sqlite.prepare("INSERT INTO acessos_conta (id,conta_acesso_id,perfil_codigo,escopo_tipo,escopo_id) VALUES (?,?,'GESTOR_AGENDA','SETOR',?)").run(id(9),id(8),setor)
      instalarVersionamentoLaboratorio(sqlite)
      const antes = snapshot()
      await expect(executarRevalidadoLaboratorio(db,entrada,digest,'lote-guardado',async()=>{
        // Alteração real de linha após a captura da versão; o gatilho incrementa automaticamente.
        if (mudanca === 'permissão') sqlite.prepare('DELETE FROM acessos_conta WHERE id=?').run(id(9))
        if (mudanca === 'cadastro') sqlite.prepare('UPDATE locais SET ativo=0 WHERE id=?').run(local)
        if (mudanca === 'conflito') sqlite.prepare("INSERT INTO eventos (id,titulo,modalidade,inicio_em,fim_em,setor_id,local_id) VALUES (?,?,'PRESENCIAL',?,?,?,?)").run(id(10),'Conflito fictício','2027-01-09T22:00:00.000Z','2027-01-10T00:00:00.000Z',setor,local)
        return contexto
      })).rejects.toThrow()
      expect(sqlite.prepare('SELECT versao FROM lab_importacao_estado WHERE id=1').get()).toEqual({versao:2})
      // A alteração concorrente permanece; somente o lote da importação é revertido.
      const depois = snapshot()
      if (mudanca === 'conflito') expect(depois[1]).toHaveLength(antes[1].length+1)
      else expect(depois[1]).toEqual(antes[1])
      expect(depois.filter((_,i)=>i!==1)).toEqual(antes.filter((_,i)=>i!==1))
      if (mudanca === 'permissão') sqlite.prepare("INSERT INTO acessos_conta (id,conta_acesso_id,perfil_codigo,escopo_tipo,escopo_id) VALUES (?,?,'GESTOR_AGENDA','SETOR',?)").run(id(9),id(8),setor)
      if (mudanca === 'cadastro') sqlite.prepare('UPDATE locais SET ativo=1 WHERE id=?').run(local)
      if (mudanca === 'conflito') sqlite.prepare('DELETE FROM eventos WHERE id=?').run(id(10))
      expect(snapshot()).toEqual(antes)
      const resultado = await executarRevalidadoLaboratorio(db,entrada,digest,'lote-guardado',async()=>contexto)
      expect(resultado.eventos).toHaveLength(1)
      expect(await executarRevalidadoLaboratorio(db,entrada,digest,'lote-guardado',async()=>contexto)).toEqual(resultado)
    } finally {sqlite.close()}
  })
})

describe('Identidade de linha entre lotes', () => {
  it('rejeita sobreposição parcial e preserva todos os registros e a versão', async () => {
    const {sqlite,db} = ambiente()
    try {
      instalarVersionamentoLaboratorio(sqlite)
      const entrada = registros()
      const namespace = 'teste/2027'
      const versao = () => (sqlite.prepare('SELECT versao FROM lab_importacao_estado WHERE id=1').get() as {versao:number}).versao
      const controle = {namespace,lote:'original',digest:await digestLaboratorio(entrada,ator,namespace),versao:versao()}
      await executarImportacaoLaboratorio(db,entrada,ator,controle)
      const snapshot = () => [...tabelas,'lab_importacao_recibos','lab_importacao_codigos','lab_importacao_guardas','lab_importacao_estado'].map(t=>sqlite.prepare('SELECT * FROM '+t).all())
      const antes = snapshot()
      const parcial = registros()
      parcial[0].codigo = 'NOVO'
      await expect(executarImportacaoLaboratorio(db,parcial,ator,{...controle,lote:'outro',versao:versao(),digest:await digestLaboratorio(parcial,ator,namespace)})).rejects.toThrow()
      expect(snapshot()).toEqual(antes)
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {sqlite.close()}
  })
  it('não recupera recibo com versão revogada e reverte reservas em falha tardia', async () => {
    const {sqlite,db} = ambiente()
    try {
      instalarVersionamentoLaboratorio(sqlite)
      const namespace = 'teste/2027'
      const entrada = registros()
      const versao = () => (sqlite.prepare('SELECT versao FROM lab_importacao_estado WHERE id=1').get() as {versao:number}).versao
      const controle = {namespace,lote:'a',digest:await digestLaboratorio(entrada,ator,namespace),versao:versao()}
      await executarImportacaoLaboratorio(db,entrada,ator,controle)
      await expect(executarImportacaoLaboratorio(db,entrada,ator,controle)).rejects.toThrow('ESTADO_DESATUALIZADO')
      const novo = registros().map(r=>({...r,codigo:'NOVO-'+r.codigo}))
      const snapshot = () => [...tabelas,'lab_importacao_recibos','lab_importacao_codigos','lab_importacao_guardas','lab_importacao_estado'].map(t=>sqlite.prepare('SELECT * FROM '+t).all())
      const antes = snapshot()
      sqlite.exec("CREATE TRIGGER lab_falha_audit BEFORE INSERT ON auditoria_logs WHEN NEW.acao='CONVOCACAO_CRIADA' BEGIN SELECT RAISE(ABORT,'falha fictícia'); END;")
      await expect(executarImportacaoLaboratorio(db,novo,ator,{...controle,lote:'b',versao:versao(),digest:await digestLaboratorio(novo,ator,namespace)})).rejects.toThrow()
      expect(snapshot()).toEqual(antes)
    } finally {sqlite.close()}
  })
})

describe('Concorrência versionada e autorização institucional real', () => {
  it('nega o concorrente obsoleto e permite replay somente após nova versão', async () => {
    const {sqlite,db} = ambiente()
    try {
      instalarVersionamentoLaboratorio(sqlite)
      const entrada = registros(), namespace = 'teste/2027'
      const controle = {namespace,lote:'concorrente',digest:await digestLaboratorio(entrada,ator,namespace),versao:1}
      const resultados = await Promise.allSettled([executarImportacaoLaboratorio(db,entrada,ator,controle),executarImportacaoLaboratorio(db,entrada,ator,controle)])
      expect(resultados.filter(r=>r.status==='fulfilled')).toHaveLength(1)
      const vencedor = resultados.find(r=>r.status==='fulfilled')
      if (vencedor?.status!=='fulfilled') throw new Error('Sem vencedor')
      const atual = (sqlite.prepare('SELECT versao FROM lab_importacao_estado WHERE id=1').get() as {versao:number}).versao
      expect(await executarImportacaoLaboratorio(db,entrada,ator,{...controle,versao:atual})).toEqual(vencedor.value)
      expect(sqlite.prepare('SELECT count(*) n FROM lab_importacao_codigos').get()).toEqual({n:2})
      expect(sqlite.prepare('SELECT count(*) n FROM eventos').get()).toEqual({n:4})
    } finally {sqlite.close()}
  })
  it('relê permissões e compromissos reais, recupera recibo sem escrita e nega revogação e novo lote', async () => {
    const {sqlite,db} = ambiente()
    try {
      instalarVersionamentoLaboratorio(sqlite)
      const snapshot = async () => JSON.stringify([...tabelas,'lab_importacao_recibos','lab_importacao_codigos','lab_importacao_guardas'].map(t=>sqlite.prepare('SELECT * FROM '+t+' ORDER BY rowid').all()))
      expect(await ensaiarAutorizacaoRealLaboratorio(db,ator,setor,id(8),id(9),snapshot)).toBe(true)
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {sqlite.close()}
  })
})
