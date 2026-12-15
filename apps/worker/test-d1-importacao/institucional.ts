import { drizzle } from 'drizzle-orm/d1'
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core'
import { EventoCreate, SerieCreate } from '@piedade/shared'
import { executarImportacaoLaboratorio, digestLaboratorio } from '../src/test/importacao-agenda-executor-lab'
import { instalarVersionamentoLaboratorio } from '../src/test/importacao-agenda-versionamento-lab'

export async function ensaioInstitucional(binding: D1Database, ddl: string[]) {
  const assert = (ok: boolean, label: string) => { if (!ok) throw new Error(label) }
  // DDL capturado do setup SQLite existente, apenas no runner descartável.
  for (const statement of ddl) await binding.prepare(statement).run()
  const id = (n:number) => '00000000-0000-4000-8000-' + String(n).padStart(12,'0')
  const ator = id(1), setor = id(4), local = id(5), funcao = id(6)
  await binding.batch([
    binding.prepare('INSERT INTO regionais (id,nome) VALUES (?,?)').bind(id(2),'Regional teste'),
    binding.prepare('INSERT INTO administracoes (id,regional_id,nome) VALUES (?,?,?)').bind(id(3),id(2),'Admin teste'),
    binding.prepare('INSERT INTO setores (id,administracao_id,nome) VALUES (?,?,?)').bind(setor,id(3),'Setor teste'),
    binding.prepare('INSERT INTO casas (id,setor_id,nome) VALUES (?,?,?)').bind(id(7),setor,'Casa teste'),
    binding.prepare('INSERT INTO membros (id,nome,casa_id,ativo) VALUES (?,?,?,1)').bind(ator,'Ator fictício',id(7)),
    binding.prepare("INSERT INTO locais (id,nome,escopo_tipo,escopo_id,endereco,numero,cidade,uf) VALUES (?,?,'SETOR',?,'Rua Teste','1','São Paulo','SP')").bind(local,'Local teste',setor),
    binding.prepare('INSERT INTO funcoes (id,nome,codigo) VALUES (?,?,?)').bind(funcao,'Função teste','IMP_TESTE'),
    binding.prepare('CREATE TABLE lab_importacao_estado (id INTEGER PRIMARY KEY,versao INTEGER NOT NULL)'),
    binding.prepare('INSERT INTO lab_importacao_estado VALUES (1,1)'),
    binding.prepare('CREATE TABLE lab_importacao_recibos (namespace TEXT NOT NULL,lote TEXT NOT NULL,digest TEXT NOT NULL,resultado TEXT NOT NULL,PRIMARY KEY(namespace,lote))'),
    binding.prepare('CREATE TABLE lab_importacao_guardas (ok INTEGER NOT NULL CHECK(ok=1))'),
  ])
  let gatilhos = ''
  instalarVersionamentoLaboratorio({exec:s=>{gatilhos=s}})
  for(const ddl of gatilhos.split('\n')) await binding.prepare(ddl).run()
  const db = drizzle(binding)
  const dialect = new SQLiteSyncDialect()
  // Todos os comandos são preparados, jamais executados antes do batch.
  const adapter = Object.assign(db, {
    labPrepare(statement: Parameters<typeof dialect.sqlToQuery>[0]) { return statement },
    async batch(queries: any[]) {
      return binding.batch(queries.map(q=>{
        const compiled = dialect.sqlToQuery(typeof q.getSQL==='function' ? q.getSQL() : q)
        return binding.prepare(compiled.sql).bind(...compiled.params)
      }))
    },
  })
  const base = {titulo:'Reunião fictícia',modalidade:'PRESENCIAL' as const,setorId:setor,localId:local}
  const registros = [
    {linha:5,codigo:'A',tipo:'EVENTO',grupoAlternativo:null,convocacao:null,payload:EventoCreate.parse({...base,inicioEm:'2027-01-09T22:00:00.000Z',fimEm:'2027-01-10T00:00:00.000Z'})},
    {linha:6,codigo:'B',tipo:'SERIE',grupoAlternativo:null,convocacao:{status:'RASCUNHO' as const,funcaoIds:[funcao],observacoes:null},payload:SerieCreate.parse({...base,frequencia:'SEMANAL',dataInicio:'2027-01-09',dataFim:'2027-01-23',diaSemana:6,horarioInicio:'19:00',horarioFim:'21:00'})},
  ]
  const versao = async () => (await binding.prepare('SELECT versao FROM lab_importacao_estado WHERE id=1').first<{versao:number}>())!.versao
  const controle = {namespace:'teste/2027',lote:'institucional',digest:await digestLaboratorio(registros,ator,'teste/2027'),versao:await versao()}
  const primeiro = await executarImportacaoLaboratorio(adapter,registros,ator,controle)
  const tabelas = ['series_recorrencia','eventos','convocacoes','convocacao_funcoes','auditoria_logs','convocacao_destinatarios','lab_importacao_recibos']
  const contagem = async () => Promise.all(tabelas.map(async t=>(await binding.prepare('SELECT count(*) AS n FROM '+t).first<{n:number}>())!.n))
  const antes = await contagem()
  assert(JSON.stringify(antes)===JSON.stringify([1,4,3,3,8,0,1]),'Contagem institucional')
  const replay = await executarImportacaoLaboratorio(adapter,registros,ator,{...controle,versao:await versao()})
  assert(JSON.stringify(replay)===JSON.stringify(primeiro),'Replay institucional')
  const v = await versao()
  await binding.prepare("CREATE TRIGGER lab_falha_audit BEFORE INSERT ON auditoria_logs WHEN NEW.acao='CONVOCACAO_CRIADA' BEGIN SELECT RAISE(ABORT,'falha fictícia'); END").run()
  let falhou=false
  try {await executarImportacaoLaboratorio(adapter,registros,ator,{...controle,lote:'rollback',versao:v})} catch {falhou=true}
  assert(falhou && await versao()===v && JSON.stringify(await contagem())===JSON.stringify(antes),'Rollback institucional')
  return {ok:true,tabelas:28,gatilhos:84,contagem:antes,replay:true,rollback:true}
}
