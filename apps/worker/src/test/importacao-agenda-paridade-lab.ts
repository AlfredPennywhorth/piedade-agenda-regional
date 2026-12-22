// Laboratório exclusivamente local: compara prévia com a rota real de publicação
// em um estado institucional fictício e estável, sem habilitar gravação da importação.
import { Hono } from 'hono'
import { eq, sql } from 'drizzle-orm'
import * as s from '../db/schema'
import { convocacoesRouter } from '../routes/convocacoes'
import type { Variables } from '../middleware/auth'
import { hashToken } from '../security/tokens'
import { projetarDestinatariosImportacao, PaIndisponivelImportacao } from '../services/importacao-agenda-elegibilidade'
import { carregarCatalogoImportacao } from '../services/importacao-agenda-catalogo'
import { carregarCompromissosImportacao } from '../services/importacao-agenda-existentes'
import { carregarContextoPermissoes } from '../security/permissoes'

export async function ensaiarParidadeInstitucional(db: any) {
  const id = () => crypto.randomUUID()
  const regional = id(), adm = id(), setor = id(), outroSetor = id(), pa = id()
  const casa = id(), casa2 = id(), casaOutra = id(), gt = id()
  const ator = id(), comum = id(), dcoLocal = id(), dcoOutro = id(), regionalOnly = id(), inativo = id(), vinculoInativo = id()
  const f = id(), semCodigo = id(), fInativa = id()
  const dco = 'd0c0d0c0-0000-4000-8000-000000000001'
  await db.insert(s.regionais).values({id:regional,nome:'Paridade regional'}).run()
  await db.insert(s.administracoes).values({id:adm,regionalId:regional,nome:'Paridade administração'}).run()
  for (const sid of [setor,outroSetor]) await db.insert(s.setores).values({id:sid,administracaoId:adm,nome:'Paridade '+sid}).run()
  await db.insert(s.pontosAtendimento).values({id:pa,setorId:setor,nome:'Paridade PA'}).run()
  await db.insert(s.casas).values({id:casa,setorId:setor,nome:'Casa A',pontoAtendimentoId:pa}).run()
  await db.insert(s.casas).values({id:casa2,setorId:setor,nome:'Casa B'}).run()
  await db.insert(s.casas).values({id:casaOutra,setorId:outroSetor,nome:'Casa C'}).run()
  await db.run(sql`INSERT INTO casas_pontos_excecoes (casa_id,ponto_atendimento_id,motivo) VALUES (${casaOutra},${pa},'Exceção fictícia de paridade')`)
  await db.update(s.casas).set({pontoAtendimentoId:pa}).where(eq(s.casas.id,casaOutra)).run()
  await db.insert(s.gruposTrabalho).values({id:gt,regionalId:regional,nome:'GT paridade'}).run()
  for (const [mid,cid,ativo] of [
    [ator,casa,true],[comum,casa2,true],[dcoLocal,casa,true],[dcoOutro,casaOutra,true],
    [regionalOnly,casa2,true],[inativo,casa,false],[vinculoInativo,casa,true],
  ] as const) await db.insert(s.membros).values({id:mid,casaId:cid,nome:'Membro '+mid,ativo}).run()
  await db.insert(s.funcoes).values({id:dco,nome:'Diácono Casa de Oração',codigo:'DCO'}).onConflictDoNothing().run()
  await db.insert(s.funcoes).values({id:f,nome:'Comum codificada',codigo:'PARIDADE'}).run()
  await db.insert(s.funcoes).values({id:semCodigo,nome:'Comum sem código',codigo:null}).run()
  await db.insert(s.funcoes).values({id:fInativa,nome:'Inativa',ativo:false}).run()
  async function vinculo(membroId:string,funcaoId:string,escopo:Partial<typeof s.vinculosFuncionais.$inferInsert>,ativo=true) {
    await db.insert(s.vinculosFuncionais).values({id:id(),membroId,funcaoId,ativo,...escopo}).run()
  }
  await vinculo(comum,semCodigo,{casaId:casa})
  await vinculo(comum,f,{casaId:casa})
  await vinculo(dcoLocal,dco,{casaId:casa})
  await vinculo(dcoOutro,dco,{casaId:casaOutra})
  await vinculo(dcoOutro,dco,{casaId:casa}) // legado inválido: DCO fora de sua própria Casa
  await vinculo(comum,f,{setorId:setor})
  await vinculo(dcoOutro,f,{setorId:outroSetor})
  await vinculo(dcoLocal,f,{setorId:setor})
  await vinculo(inativo,f,{setorId:setor})
  await vinculo(vinculoInativo,f,{setorId:setor},false)
  await vinculo(dcoLocal,f,{administracaoId:adm})
  await vinculo(regionalOnly,f,{regionalId:regional})
  await vinculo(dcoLocal,f,{regionalId:regional})
  await vinculo(dcoLocal,f,{grupoTrabalhoId:gt})
  await vinculo(comum,f,{grupoTrabalhoId:gt})
  await vinculo(dcoLocal,fInativa,{setorId:setor})

  const conta = id(), acesso = id(), token = id()
  await db.run(sql`INSERT OR IGNORE INTO perfis_acesso (codigo,nome,descricao) VALUES ('GESTOR_AGENDA','Gestor Agenda','Paridade local')`)
  await db.run(sql`INSERT INTO contas_acesso (id,membro_id,status) VALUES (${conta},${ator},'ATIVA')`)
  await db.run(sql`INSERT INTO acessos_conta (id,conta_acesso_id,perfil_codigo,escopo_tipo,escopo_id) VALUES (${acesso},${conta},'GESTOR_AGENDA','REGIONAL',${regional})`)
  await db.insert(s.sessoes).values({id:id(),membroId:ator,contaAcessoId:conta,tokenHash:await hashToken(token),
    createdAt:new Date().toISOString(),expiraEm:new Date(Date.now()+3600000).toISOString()}).run()
  const app = new Hono<{Variables:Variables}>()
  app.use('*',async (c,next)=>{c.set('db',db);await next()})
  app.route('/convocacoes',convocacoesRouter)
  const assert = (ok:boolean, mensagem:string) => {if(!ok) throw new Error('Paridade: '+mensagem)}
  const mesmos = (a:string[],b:string[]) => JSON.stringify([...a].sort())===JSON.stringify([...b].sort())
  type Escopo = Parameters<typeof projetarDestinatariosImportacao>[1]
  async function criar(escopo:Escopo,ids:string[]) {
    const eventoId=id(), convocacaoId=id()
    await db.insert(s.eventos).values({id:eventoId,titulo:'Paridade fictícia',modalidade:'ONLINE',
      inicioEm:'2090-01-01T12:00:00.000Z',fimEm:'2090-01-01T13:00:00.000Z',...escopo}).run()
    await db.insert(s.convocacoes).values({id:convocacaoId,eventoId,status:'RASCUNHO'}).run()
    for(const funcaoId of new Set(ids)) await db.insert(s.convocacaoFuncoes).values({id:id(),convocacaoId,funcaoId}).run()
    return convocacaoId
  }
  const publicar = (cid:string) => app.request('/convocacoes/'+cid+'/publicar',{method:'POST',headers:{Authorization:'Bearer '+token}})
  const materializados = async(cid:string) => (await db.select({membroId:s.convocacaoDestinatarios.membroId})
    .from(s.convocacaoDestinatarios).where(eq(s.convocacaoDestinatarios.convocacaoId,cid)).all() as {membroId:string}[]).map(x=>x.membroId)
  const casos: string[] = []
  async function comparar(nome:string,escopo:Escopo,ids:string[],esperados:string[]) {
    const cid=await criar(escopo,ids)
    const previa=await projetarDestinatariosImportacao(db,escopo,ids)
    assert(mesmos(previa,esperados),nome+' projeção esperada')
    assert((await materializados(cid)).length===0,nome+' prévia não grava')
    const res=await publicar(cid)
    assert(res.status===200,nome+' publicação HTTP '+res.status+' '+await res.text())
    const real=await materializados(cid)
    assert(mesmos(real,previa),nome+' publicação divergiu')
    casos.push(nome)
  }
  await comparar('casa-função-sem-código',{casaId:casa},[semCodigo],[comum])
  await comparar('casa-dco-própria',{casaId:casa},[dco],[dcoLocal])
  await comparar('setor-vínculo-ativo',{setorId:setor},[f],[comum,dcoLocal])
  await comparar('pa-intersetorial',{setorId:setor,pontoAtendimentoId:pa},[f,dco],[dcoLocal,dcoOutro])
  await comparar('admin-dco-e-vínculo',{administracaoId:adm},[f,dco],[dcoLocal,dcoOutro])
  await comparar('regional-dco-e-vínculo',{regionalId:regional},[f,dco],[dcoLocal,dcoOutro,regionalOnly])
  await comparar('gt-direto-regional-deduplicado',{grupoTrabalhoId:gt},[f,f],[comum,dcoLocal,regionalOnly])
  await comparar('público-vazio',{setorId:setor},[semCodigo],[])
  const escopo={setorId:setor}
  const cid=await criar(escopo,[f,fInativa])
  let recusada=false
  try {await projetarDestinatariosImportacao(db,escopo,[f,fInativa])} catch(e) {recusada=String(e).includes('Função convocada indisponível')}
  assert(recusada && (await publicar(cid)).status===400 && (await materializados(cid)).length===0,'função inativa: rejeição integral')
  casos.push('função-inativa-rejeitada')
  // Ensaio adicional executado em ambos os drivers reais, sem alterar a lista de paridades.
  const legado=id(), sala=id()
  await db.insert(s.locais).values({id:legado,nome:'Local legado fictício',endereco:'Rua teste',numero:'1',cidade:'São Paulo',uf:'SP'}).run()
  await db.insert(s.espacosLocal).values({id:sala,localId:legado,nome:'Sala legado fictícia'}).run()
  const catalogo=await carregarCatalogoImportacao(db,ator,[{tipo:'REGIONAL',valor:regional}])
  for (const identificador of [legado,sala]) {
    const ref=catalogo.catalogo.find(r=>r.id===identificador)
    assert(!!ref && catalogo.podeUsarReferencia(ref),'referência compartilhada autorizada')
  }
  const contexto=await carregarContextoPermissoes(db,ator)
  const eventosSnapshot: string[]=[]
  for (const status of ['PUBLICADA','PUBLICADA','CANCELADA','RASCUNHO','PUBLICADA','PUBLICADA','PUBLICADA'] as const) {
    const eventoId=id(), convocacaoId=id()
    const pos=eventosSnapshot.length
    eventosSnapshot.push(eventoId)
    await db.insert(s.eventos).values({id:eventoId,titulo:'Snapshot fictício',modalidade:'ONLINE',
      inicioEm:'2027-06-01T12:00:00.000Z',fimEm:'2027-06-01T13:00:00.000Z',...(pos>=5?{setorId:setor,pontoAtendimentoId:pa}:{regionalId:regional})}).run()
    await db.insert(s.convocacoes).values({id:convocacaoId,eventoId,status}).run()
    if(pos===0||pos===2||pos===4||pos>=5) await db.insert(s.convocacaoDestinatarios).values({id:id(),convocacaoId,membroId:pos===4?inativo:pos===6?dcoOutro:comum}).run()
  }
  const existentes=await carregarCompromissosImportacao(db,contexto)
  const publicados=eventosSnapshot.map(eventoId=>existentes.find(e=>e.chave===eventoId))
  assert(publicados.every(Boolean),'todos os compromissos institucionais visíveis')
  const publicos=publicados.map(e=>e?.membrosIds)
  assert(JSON.stringify(publicos[0])===JSON.stringify([comum]),'snapshot publicado com destinatário ativo')
  assert(JSON.stringify(publicos[1])==='[]' && JSON.stringify(publicos[4])==='[]','snapshot publicado vazio ou destinatário inativo')
  assert(publicos[2]===undefined && publicos[3]===undefined,'snapshot cancelado ou rascunho desconhecido')
  assert(JSON.stringify(publicos[5])==='[]','destinatário histórico fora do PA não é público atual')
  assert(JSON.stringify(publicos[6])===JSON.stringify([dcoOutro]),'exceção intersetorial vigente permanece elegível ao PA')
  // Catálogo observado antes de transferência de PA sem vínculos.
  // A projeção real no mesmo statement deve recusar tanto DCO quanto função comum.
  const paTransferido=id(), casaTransferida=id(), membroTransferido=id()
  await db.insert(s.pontosAtendimento).values({id:paTransferido,setorId:setor,nome:'PA transferido fictício'}).run()
  const catalogoAnterior=await carregarCatalogoImportacao(db,ator,[{tipo:'SETOR',valor:setor}])
  const refPa=catalogoAnterior.catalogo.find(r=>r.id===paTransferido)
  assert(!!refPa && refPa.paiId===setor && catalogoAnterior.podeUsarReferencia(refPa),'PA autorizado antes da transferência')
  assert((await projetarDestinatariosImportacao(db,{setorId:setor,pontoAtendimentoId:paTransferido},[f,dco])).length===0,'PA ativo com público vazio')
  await db.update(s.pontosAtendimento).set({setorId:outroSetor}).where(eq(s.pontosAtendimento.id,paTransferido)).run()
  await db.insert(s.casas).values({id:casaTransferida,setorId:outroSetor,nome:'Casa novo PA',pontoAtendimentoId:paTransferido}).run()
  await db.insert(s.membros).values({id:membroTransferido,casaId:casaTransferida,nome:'Membro novo PA'}).run()
  await vinculo(membroTransferido,f,{setorId:setor})
  await vinculo(membroTransferido,dco,{casaId:casaTransferida})
  for (const funcoes of [[f],[dco]]) {
    let rejeitado=false
    try { await projetarDestinatariosImportacao(db,{setorId:setor,pontoAtendimentoId:paTransferido},funcoes) }
    catch(e) { rejeitado=e instanceof PaIndisponivelImportacao }
    assert(rejeitado,'PA transferido rejeitado para vínculo comum e DCO')
  }
  assert(mesmos(await projetarDestinatariosImportacao(db,{setorId:outroSetor,pontoAtendimentoId:paTransferido},[dco]),[membroTransferido]),'PA após transferência elegível no novo setor')
  assert((await projetarDestinatariosImportacao(db,{setorId:setor,pontoAtendimentoId:pa},[dco])).includes(dcoOutro),'exceção intersetorial permanece elegível')
  // Mudança de catálogo entre a resolução e a projeção, nos dois ramos.
  const catalogoFuncoes=await carregarCatalogoImportacao(db,ator,[{tipo:'SETOR',valor:setor}])
  assert(catalogoFuncoes.catalogo.some(r=>r.id===semCodigo && r.ativo),'Função ativa no catálogo anterior')
  for (const escopo of [{setorId:setor},{setorId:setor,pontoAtendimentoId:pa}]) {
    assert((await projetarDestinatariosImportacao(db,escopo,[semCodigo])).length===0,'Função ativa sem destinatários mantém público vazio')
    await db.update(s.funcoes).set({ativo:false}).where(eq(s.funcoes.id,semCodigo)).run()
    let recusada=false
    try { await projetarDestinatariosImportacao(db,escopo,[f,semCodigo]) }
    catch(e) { recusada=String(e).includes('Função convocada indisponível') }
    assert(recusada,'Não admite público parcial após inativação')
    await db.update(s.funcoes).set({ativo:true}).where(eq(s.funcoes.id,semCodigo)).run()
  }
  return casos
}
