// Exclusivo do laboratório: usa as permissões institucionais reais sobre dados fictícios.
// A cobertura de conflitos e o público são fixtures deliberados deste ensaio de autorização.
import { CABECALHO_AGENDA_2027, validarLinhasAgenda2027 } from '@piedade/shared'
import { sql } from 'drizzle-orm'
import { carregarCatalogoImportacao } from '../services/importacao-agenda-catalogo'
import { resolverRegistroAgenda2027 } from '../services/importacao-agenda-resolver'
import { planejarPersistenciaAgenda2027 } from '../services/importacao-agenda-plano'
import { digestIdentidadeImportacao } from '../services/importacao-agenda-identidade'
import { carregarCompromissosImportacao } from '../services/importacao-agenda-existentes'
import { carregarContextoPermissoes } from '../security/permissoes'
import { executarRevalidadoLaboratorio } from './importacao-agenda-executor-lab'

export async function ensaiarAutorizacaoRealLaboratorio(db: any, ator: string, setor: string, conta: string, acesso: string, snapshot: () => Promise<string>) {
  const assert = (ok: boolean, motivo: string) => { if (!ok) throw new Error(motivo) }
  const row: (string|null)[] = Array(29).fill(null)
  Object.entries({0:'Autorização fictícia',1:'13/02/2027',2:'19:00',3:'21:00',4:'Local teste',6:'PRESENCIAL',7:'TERRITORIAL',8:'SETOR',9:'Setor teste',14:'UNICA',28:'AUTH-REAL'}).forEach(([i,v])=>{row[Number(i)]=v})
  const entrada = {cabecalho:[...CABECALHO_AGENDA_2027],linhas:[row]}
  const namespace = 'autorizacao/2027'
  await db.run(sql`INSERT INTO contas_acesso (id,membro_id,status) VALUES (${conta},${ator},'ATIVA')`)
  await db.run(sql`INSERT INTO acessos_conta (id,conta_acesso_id,perfil_codigo,escopo_tipo,escopo_id) VALUES (${acesso},${conta},'GESTOR_AGENDA','SETOR',${setor})`)
  let recarregarExistentes = false
  const carregar = async () => {
    // A rotina de permissões não substitui a validação da conta e do membro.
    const ativa = await db.get(sql`SELECT 1 AS ok FROM contas_acesso c JOIN membros m ON m.id=c.membro_id WHERE c.id=${conta} AND m.id=${ator} AND c.status='ATIVA' AND m.ativo=1`) as {ok:number} | undefined
    if (!ativa?.ok) throw new Error('CONTA_OU_MEMBRO_INATIVO')
    const resolucao = await carregarCatalogoImportacao(db,ator,[{tipo:'SETOR',valor:'Setor teste'}])
    const existentes = recarregarExistentes ? await carregarCompromissosImportacao(db,await carregarContextoPermissoes(db,ator)) : []
    return {atorId:ator,namespace,resolucao,existentes,projetarPublico:async()=>[ator],coberturaIntegral:true}
  }
  const ctx = await carregar()
  const registro = resolverRegistroAgenda2027(validarLinhasAgenda2027(entrada.cabecalho,entrada.linhas).registros[0],ctx.resolucao).registro
  if (!registro) throw new Error('Fixture de autorização não resolvida')
  const plano = planejarPersistenciaAgenda2027([registro],ator)
  const digest = await digestIdentidadeImportacao({atorId:ator,namespace,celulas:entrada,plano:JSON.parse(JSON.stringify({plano,publicos:[[5,[ator]]]}))})
  const executar = () => executarRevalidadoLaboratorio(db,entrada,digest,'auth',carregar)
  const negar = async (motivo: string) => {
    const antes = await snapshot()
    let negado = false
    try { await executar() } catch(e) { negado = String(e).includes(motivo) }
    assert(negado && await snapshot()===antes,'Negação sem escrita: '+motivo)
  }
  await db.run(sql`UPDATE acessos_conta SET ativo=0 WHERE id=${acesso}`)
  await negar('REFERENCIA_OU_PERMISSAO_INVALIDA')
  await db.run(sql`UPDATE acessos_conta SET ativo=1 WHERE id=${acesso}`)
  await db.run(sql`UPDATE contas_acesso SET status='BLOQUEADA' WHERE id=${conta}`)
  await negar('CONTA_OU_MEMBRO_INATIVO')
  await db.run(sql`UPDATE contas_acesso SET status='ATIVA' WHERE id=${conta}`)
  await db.run(sql`UPDATE membros SET ativo=0 WHERE id=${ator}`)
  await negar('CONTA_OU_MEMBRO_INATIVO')
  await db.run(sql`UPDATE membros SET ativo=1 WHERE id=${ator}`)
  // Mudança após a leitura real: a guarda do batch deve impedir o TOCTOU.
  const antes = await snapshot()
  const versaoAntes = await db.get(sql`SELECT versao FROM lab_importacao_estado WHERE id=1`) as {versao:number}
  let corridaNegada = false
  try {
    await executarRevalidadoLaboratorio(db,entrada,digest,'auth',async()=>{
      const atual = await carregar()
      await db.run(sql`UPDATE acessos_conta SET ativo=0 WHERE id=${acesso}`)
      return atual
    })
  } catch { corridaNegada = true }
  const versaoDepois = await db.get(sql`SELECT versao FROM lab_importacao_estado WHERE id=1`) as {versao:number}
  assert(corridaNegada && versaoDepois.versao===versaoAntes.versao+1 && await snapshot()===antes,'Revogação concorrente sem escrita')
  await db.run(sql`UPDATE acessos_conta SET ativo=1 WHERE id=${acesso}`)
  const recibo = await executar()
  assert(recibo.eventos.length===1,'Autorização restaurada')
  recarregarExistentes = true
  const atual = await carregar()
  assert(atual.existentes.some(e=>e.chave===recibo.eventos[0] && e.membrosIds===undefined),'Compromisso confirmado recarregado com público desconhecido')
  const antesReplay = await snapshot()
  assert(JSON.stringify(await executar())===JSON.stringify(recibo) && await snapshot()===antesReplay,'Recuperação do recibo original sem nova escrita')
  let novoNegado = false
  try { await executarRevalidadoLaboratorio(db,entrada,digest,'novo-lote',carregar) }
  catch(e) { novoNegado = /PUBLICO_INCOMPLETO|CONFLITOS_PENDENTES/.test(String(e)) }
  assert(novoNegado && await snapshot()===antesReplay,'Novo lote mantém verificação de conflitos')
  let adulterado = false
  try {
    const outra = { ...entrada, linhas: [row.map((v,i)=>i===0?'Título alterado':v)] }
    await executarRevalidadoLaboratorio(db,outra,digest,'auth',carregar)
  } catch(e) { adulterado = String(e).includes('PREVIA_DESATUALIZADA') }
  assert(adulterado && await snapshot()===antesReplay,'Recibo exige conteúdo original')
  await db.run(sql`UPDATE acessos_conta SET ativo=0 WHERE id=${acesso}`)
  await negar('REFERENCIA_OU_PERMISSAO_INVALIDA')
  await db.run(sql`UPDATE acessos_conta SET ativo=1 WHERE id=${acesso}`)
  assert(JSON.stringify(await executar())===JSON.stringify(recibo),'Replay após autorização restaurada')
  return true
}
