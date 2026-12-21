// Ensaio de carga sintético, sem I/O ou dados pessoais. Executado pelo V8
// do laboratório D1 local e pelo Vitest. Asserções de trabalho, não de tempo.
import { detectarAchadosImportacao, LimitePublicoImportacao, type OcorrenciaImportacao } from '../services/importacao-agenda-conflitos'

export function ensaiarCargaPublicoImportacao() {
  const assert = (ok:boolean, label:string) => { if (!ok) throw new Error('Carga de público: '+label) }
  let indexacoes = 0, membrosIndexados = 0
  const ocorrencias: OcorrenciaImportacao[] = []
  for (let linha=0; linha<10; linha++) {
    const ids = Array.from({length:10000},(_,i)=>'ficticio:'+linha+':'+i)
    let vezes = 0
    Object.defineProperty(ids,Symbol.iterator,{value:function* (this:string[]) {
      // Uma regressão deve falhar antes de causar uma alocação descontrolada.
      if (++vezes !== 1) throw new Error('Público reconstruído para a mesma linha')
      indexacoes++
      for (const id of Array.prototype.values.call(this)) { membrosIndexados++; yield id }
    }})
    for(let dia=0; dia<365; dia++) {
      const inicio = Date.UTC(2027,0,1+dia,linha*2)
      ocorrencias.push({chave:linha+':'+dia,linha:linha+5,titulo:'Série fictícia '+linha,
        escopo:'REGIONAL:fixture',modalidade:'ONLINE',inicioEm:new Date(inicio).toISOString(),
        fimEm:new Date(inicio+30*60000).toISOString(),membrosIds:ids})
    }
  }
  const resultado = detectarAchadosImportacao(ocorrencias,[])
  assert(resultado.achados.length===0 && !resultado.publicoIncompleto,'resultado das séries disjuntas')
  assert(indexacoes===10 && membrosIndexados===100000,'indexações por linha, não ocorrência')
  const denso = (i:number, linha:number|null):OcorrenciaImportacao => ({
    chave:'d:'+i,linha,titulo:'Evento fictício '+i,escopo:'REGIONAL:fixture',modalidade:'ONLINE',
    inicioEm:'2027-01-01T12:00:00Z',fimEm:'2027-01-01T13:00:00Z',
    membrosIds:Array.from({length:1000},(_,j)=>'disjunto:'+i+':'+j),
  })
  const importadas = Array.from({length:100},(_,i)=>denso(i,i+5))
  const existentes = Array.from({length:100},(_,i)=>denso(i+100,null))
  let limitePublico = false
  try { detectarAchadosImportacao(importadas,existentes) } catch(e) { limitePublico = e instanceof LimitePublicoImportacao }
  assert(limitePublico,'custo das interseções disjuntas limitado sem devolver resultado parcial')
  return {ocorrencias:ocorrencias.length,indexacoes,membrosIndexados,limitePublico}
}
