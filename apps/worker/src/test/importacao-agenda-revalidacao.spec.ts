import { describe, expect, it } from 'vitest'
import { CABECALHO_AGENDA_2027, validarLinhasAgenda2027 } from '@piedade/shared'
import { revalidarPlanoImportacao } from '../services/importacao-agenda-revalidacao'
import { resolverRegistroAgenda2027, type ContextoResolucao } from '../services/importacao-agenda-resolver'
import { planejarPersistenciaAgenda2027 } from '../services/importacao-agenda-plano'
import { digestIdentidadeImportacao } from '../services/importacao-agenda-identidade'
import { expandirImportacao } from '../services/importacao-agenda-conflitos'

const id = (n:number) => '00000000-0000-4000-8000-' + String(n).padStart(12,'0')
const atorId = id(1), namespace = 'teste/2027'
async function fixture() {
  const row: (string|null)[] = Array(29).fill(null)
  Object.entries({0:'Reunião fictícia',1:'09/01/2027',2:'19:00',3:'21:00',4:'Local',6:'PRESENCIAL',7:'TERRITORIAL',8:'SETOR',9:'Setor',14:'UNICA',28:'A'}).forEach(([i,v]) => {row[Number(i)]=v})
  const entrada = {cabecalho:[...CABECALHO_AGENDA_2027],linhas:[row]}
  const resolucao: ContextoResolucao = {
    catalogo:[{id:id(2),tipo:'SETOR',nome:'Setor',ativo:true},{id:id(3),tipo:'LOCAL',nome:'Local',ativo:true}],
    podeUsarReferencia:()=>true,podeCriar:()=>true,
  }
  const r = resolverRegistroAgenda2027(validarLinhasAgenda2027(entrada.cabecalho,entrada.linhas).registros[0],resolucao).registro!
  const plano = planejarPersistenciaAgenda2027([r],atorId)
  const digest = await digestIdentidadeImportacao({atorId,namespace,celulas:entrada,plano:JSON.parse(JSON.stringify({plano,publicos:[[5,[id(4)]]]}))})
  const ctx = {atorId,namespace,resolucao,existentes:[],projetarPublico:async()=>[id(4)],coberturaIntegral:true}
  return {entrada,ctx,digest,r}
}
describe('Revalidação isolada sem autorização de gravação',()=>{
  it('aceita somente contexto integral e idêntico, mantendo confirmação bloqueada',async()=>{
    const {entrada,ctx,digest}=await fixture()
    expect(await revalidarPlanoImportacao(entrada,ctx,digest)).toEqual({aptoParaEnsaio:true,confirmacaoDisponivel:false})
    expect(await revalidarPlanoImportacao(entrada,{...ctx,atorId:id(99)},digest)).toMatchObject({motivo:'PREVIA_DESATUALIZADA'})
  })
  it('nega revogação de permissão e inativação de referência',async()=>{
    const {entrada,ctx,digest}=await fixture()
    expect(await revalidarPlanoImportacao(entrada,{...ctx,resolucao:{...ctx.resolucao,podeCriar:()=>false}},digest)).toMatchObject({motivo:'REFERENCIA_OU_PERMISSAO_INVALIDA'})
    expect(await revalidarPlanoImportacao(entrada,{...ctx,resolucao:{...ctx.resolucao,catalogo:ctx.resolucao.catalogo.map(r=>({...r,ativo:r.tipo!=='LOCAL'}))}},digest)).toMatchObject({motivo:'REFERENCIA_OU_PERMISSAO_INVALIDA'})
  })
  it('nega cobertura ou público incompleto e mudança de público',async()=>{
    const {entrada,ctx,digest}=await fixture()
    expect(await revalidarPlanoImportacao(entrada,{...ctx,coberturaIntegral:false},digest)).toMatchObject({motivo:'COBERTURA_INCOMPLETA'})
    expect(await revalidarPlanoImportacao(entrada,{...ctx,projetarPublico:async()=>null},digest)).toMatchObject({motivo:'PUBLICO_INCOMPLETO'})
    expect(await revalidarPlanoImportacao(entrada,{...ctx,projetarPublico:async()=>[id(5)]},digest)).toMatchObject({motivo:'PREVIA_DESATUALIZADA'})
  })
  it('nega conflito novo e erro de consulta',async()=>{
    const {entrada,ctx,digest,r}=await fixture()
    const existente={...expandirImportacao([r])[0],linha:null,chave:'existente',membrosIds:[id(4)]}
    expect(await revalidarPlanoImportacao(entrada,{...ctx,existentes:[existente]},digest)).toMatchObject({motivo:'CONFLITOS_PENDENTES'})
    expect(await revalidarPlanoImportacao(entrada,{...ctx,projetarPublico:async()=>{throw new Error('falha fictícia')}},digest)).toMatchObject({motivo:'REVALIDACAO_INDISPONIVEL'})
  })
})
