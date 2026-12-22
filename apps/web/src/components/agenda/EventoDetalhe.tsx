import { AjudaContextual } from '../ajuda/AjudaContextual'
import { useEffect, useRef, useState } from 'react'
import { AgendaItem } from './types'
import { PAISES_ISO } from '@piedade/shared'
import * as apiClient from '../../api/apiClient'
import { QrCodeModal } from './QrCodeModal'

interface EventoDetalheProps {
  item: AgendaItem
  onClose: () => void
  onExternalResponseUpdated?: (eventoId: string, status: 'CONFIRMADO' | 'RECUSADO') => void
  onRsvpUpdated?: (
    destinatarioId: string,
    rsvp: {
      resposta: 'PARTICIPAREI' | 'NAO_PARTICIPAREI' | 'NAO_SEI'
      justificativa?: string | null
      periodosParticipacao?: string[] | null
      reconfirmacaoPendente?: boolean
    }
  ) => void
}

export function EventoDetalhe({ item, onClose, onRsvpUpdated, onExternalResponseUpdated }: EventoDetalheProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  
  const [statusExterno, setStatusExterno] = useState(item.participacaoExterna?.status ?? null)
  const destinoExterno = item.evento.abrangencia === 'NACIONAL'
    ? [item.evento.destinoCidadeLocal, item.evento.destinoUf].filter(Boolean).join(' — ')
    : item.evento.abrangencia === 'INTERNACIONAL'
      ? [
          item.evento.destinoCidadeLocal,
          item.evento.destinoPaisCodigo
            ? (PAISES_ISO.find(([codigo]) => codigo === item.evento.destinoPaisCodigo)?.[1] || item.evento.destinoPaisCodigo)
            : null,
        ].filter(Boolean).join(' — ')
      : ''

  const [respostaLocal, setRespostaLocal] = useState<string | null>(item.rsvp?.resposta ?? null)
  const reconfirmacaoPendente = item.rsvp?.reconfirmacaoPendente ?? false
  const [ausenciaSelecionada, setAusenciaSelecionada] = useState(false)
  const [isEditingParticipacao, setIsEditingParticipacao] = useState(false)
  const [showQrModal, setShowQrModal] = useState(false)
  
  const [justificativa, setJustificativa] = useState(item.rsvp?.justificativa ?? '')
  const [periodosLocal, setPeriodosLocal] = useState<string[]>(item.rsvp?.periodosParticipacao ?? [])
  
  const [isLoadingRsvp, setIsLoadingRsvp] = useState(false)
  const [rsvpError, setRsvpError] = useState('')
  const [funcoesConvocadas, setFuncoesConvocadas] = useState<string[]>([])
  const [erroFuncoesConvocadas, setErroFuncoesConvocadas] = useState(false)
  const [carregandoFuncoesConvocadas, setCarregandoFuncoesConvocadas] = useState(false)
  const [tentativaFuncoes, setTentativaFuncoes] = useState(0)
  const [convidadosConvocacao, setConvidadosConvocacao] = useState<Array<{
    destinatarioId: string
    membroId: string
    membroNome: string
    respostaRsvp: 'PARTICIPAREI' | 'NAO_PARTICIPAREI' | 'NAO_SEI' | 'SEM_RESPOSTA'
  }> | null>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog) {
      dialog.showModal()
    }
  }, [])

  useEffect(() => {
    if (!item.convocacao) return
    const convocacaoId = item.convocacao.id
    let ativo = true

    const carregarConvidados = async () => {
      try {
        type AcompanhamentoResponse = {
          data: Array<{
            destinatarioId: string
            membroId: string
            membroNome: string
            respostaRsvp: 'PARTICIPAREI' | 'NAO_PARTICIPAREI' | 'NAO_SEI' | 'SEM_RESPOSTA'
          }>
          meta: { total: number; page: number; lastPage: number }
        }

        const primeiraPagina = await apiClient.fetchWithAuth<AcompanhamentoResponse>(
          `/convocacoes/${convocacaoId}/acompanhamento-rsvp?limit=100&page=1`
        )
        const todos = [...primeiraPagina.data]

        for (let pagina = 2; pagina <= primeiraPagina.meta.lastPage; pagina++) {
          const resposta = await apiClient.fetchWithAuth<AcompanhamentoResponse>(
            `/convocacoes/${convocacaoId}/acompanhamento-rsvp?limit=100&page=${pagina}`
          )
          todos.push(...resposta.data)
        }

        if (ativo) {
          setConvidadosConvocacao(todos)
        }
      } catch (err) {
        if (!ativo) return
        if (err instanceof apiClient.ApiError && err.status === 403) {
          setConvidadosConvocacao(null)
          return
        }
        setConvidadosConvocacao(null)
      }
    }

    void carregarConvidados()

    return () => {
      ativo = false
    }
  }, [item.convocacao?.id])

  useEffect(() => {
    if (!item.convocacao) {
      setFuncoesConvocadas([])
      setErroFuncoesConvocadas(false)
      setCarregandoFuncoesConvocadas(false)
      return
    }
    let ativo = true
    setErroFuncoesConvocadas(false)
    setCarregandoFuncoesConvocadas(true)
    apiClient.fetchWithAuth<Array<{ funcaoNome?: string }>>(`/convocacoes/${item.convocacao.id}/funcoes`)
      .then(itens => {
        if (ativo) {
          setFuncoesConvocadas(itens.map(item => item.funcaoNome).filter((nome): nome is string => !!nome))
          setErroFuncoesConvocadas(false)
          setCarregandoFuncoesConvocadas(false)
        }
      })
      .catch(() => {
        if (ativo) {
          setFuncoesConvocadas([])
          setErroFuncoesConvocadas(true)
          setCarregandoFuncoesConvocadas(false)
        }
      })
    return () => { ativo = false }
  }, [item.convocacao?.id, tentativaFuncoes])

  const handleClose = () => {
    if (dialogRef.current) {
      dialogRef.current.close()
    }
    onClose()
  }

  const handleRsvp = async (resposta: 'PARTICIPAREI' | 'NAO_PARTICIPAREI' | 'NAO_SEI', bypassEditCheck = false) => {
    if (!item.destinatarioId || item.evento.pessoal) return
    if (resposta === 'NAO_PARTICIPAREI' && !justificativa.trim()) {
      setRsvpError('Justificativa é obrigatória para ausência.')
      return
    }

    const numPeriodos = [item.evento.possuiManha, item.evento.possuiTarde, item.evento.possuiNoite].filter(Boolean).length
    const exigePeriodo = numPeriodos > 1

    if (resposta === 'PARTICIPAREI' && !bypassEditCheck) {
      if (exigePeriodo) {
        setPeriodosLocal(item.rsvp?.periodosParticipacao ?? [])
        setIsEditingParticipacao(true)
        setAusenciaSelecionada(false)
        return
      }
    }

    // Se exige período e está confirmando
    if (resposta === 'PARTICIPAREI' && bypassEditCheck) {
      if (exigePeriodo && periodosLocal.length === 0) {
        setRsvpError('Por favor, selecione pelo menos um período de participação.')
        return
      }
    }

    setRsvpError('')
    setIsLoadingRsvp(true)

    try {
      const payload: any = {
        resposta,
        justificativa: resposta === 'NAO_PARTICIPAREI' ? justificativa : null
      }
      
      if (resposta === 'PARTICIPAREI') {
        if (periodosLocal.length > 0) payload.periodosParticipacao = periodosLocal
      }

      await apiClient.putWithAuth(`/minha-agenda/rsvp/${item.destinatarioId}`, payload)
      
      const rsvpAtualizado = {
        resposta,
        justificativa: resposta === 'NAO_PARTICIPAREI' ? justificativa : null,
        periodosParticipacao: resposta === 'PARTICIPAREI' ? (periodosLocal.length > 0 ? periodosLocal : null) : null,
        reconfirmacaoPendente: false
      }
      
      setRespostaLocal(resposta)
      setConvidadosConvocacao(prev =>
        prev?.map(convidado =>
          convidado.destinatarioId === item.destinatarioId
            ? { ...convidado, respostaRsvp: resposta }
            : convidado
        ) ?? null
      )
      if (onRsvpUpdated) {
        onRsvpUpdated(item.destinatarioId, rsvpAtualizado)
      }
      if (resposta !== 'NAO_PARTICIPAREI') {
        setJustificativa('')
      }
      if (resposta !== 'PARTICIPAREI') {
        setPeriodosLocal([])
      }
      
      setAusenciaSelecionada(false)
      setIsEditingParticipacao(false)
    } catch (err: any) {
      setRsvpError(err.message || 'Erro ao registrar resposta.')
    } finally {
      setIsLoadingRsvp(false)
    }
  }

  const responderConviteExterno = async (resposta: 'CONFIRMADO' | 'RECUSADO') => {
    setRsvpError('')
    setIsLoadingRsvp(true)
    try {
      await apiClient.patchWithAuth(`/eventos/${item.evento.id}/participantes-externos/resposta`, { resposta })
      setStatusExterno(resposta)
      onExternalResponseUpdated?.(item.evento.id, resposta)
      onClose()
    } catch (err: any) {
      setRsvpError(err.message || 'Erro ao registrar resposta ao convite.')
    } finally {
      setIsLoadingRsvp(false)
    }
  }

  const handlePeriodoToggle = (periodo: string) => {
    setPeriodosLocal(prev => 
      prev.includes(periodo) ? prev.filter(p => p !== periodo) : [...prev, periodo]
    )
  }

  const getRefeicaoLabel = (tipo: string) => {
    switch(tipo) {
      case 'CAFE_MANHA': return 'Café da manhã'
      case 'ALMOCO': return 'Almoço'
      case 'LANCHE': return 'Lanche'
      case 'JANTAR': return 'Jantar'
      default: return tipo
    }
  }

  const dateObjInicio = new Date(item.evento.inicioEm)
  const dateObjFim = new Date(item.evento.fimEm)
  const dateStr = dateObjInicio.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })
  const timeInicio = dateObjInicio.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })
  const timeFim = dateObjFim.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })

  const isOnlineOrHybrid = item.evento.modalidade === 'ONLINE' || item.evento.modalidade === 'HIBRIDO'
  const isPresentialOrHybrid = item.evento.modalidade === 'PRESENCIAL' || item.evento.modalidade === 'HIBRIDO'

  const handleShareWhatsApp = () => {
    const texto = `*[Agenda Regional]* ${item.evento.titulo}\nData: ${dateStr} às ${timeInicio}${destinoExterno ? `\nDestino: ${destinoExterno}` : item.local?.nome ? `\nLocal: ${item.local.nome}` : ''}${item.espaco?.nome ? `\nEspaço: ${item.espaco.nome}` : ''}\n\n${item.emPreparacao ? 'Evento em preparação, ainda sem convocação publicada. Esta informação não constitui convite nem permite confirmar presença.' : 'Acesse a agenda para confirmar sua presença.'}`
    const url = `https://wa.me/?text=${encodeURIComponent(texto)}`
    window.open(url, '_blank', 'noopener,noreferrer')
  }

  return (
    <dialog 
      ref={dialogRef}
      onCancel={handleClose}
      className="p-0 rounded-xl shadow-2xl backdrop:bg-slate-900/50 backdrop:backdrop-blur-sm bg-white m-auto w-[calc(100%-1rem)] max-w-lg max-h-[95dvh] overflow-hidden open:flex open:flex-col border border-slate-200 open:animate-in open:fade-in open:zoom-in-95"
      aria-modal="true"
      aria-labelledby="evento-detalhe-titulo"
    >
      <div className="flex shrink-0 justify-between items-center gap-2 bg-brand-900 text-white p-4 border-b border-brand-800">
        <h2 id="evento-detalhe-titulo" className="min-w-0 break-words font-semibold text-base sm:text-lg pr-2">{item.evento.titulo}</h2>
        <div className="flex items-center gap-2">
          <button
            onClick={handleShareWhatsApp}
            className="p-2 hover:bg-brand-800 rounded-full transition-colors flex-shrink-0 text-brand-100 hover:text-white"
            aria-label="Compartilhar no WhatsApp"
            title="Compartilhar no WhatsApp"
          >
            <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51a12.8 12.8 0 00-.57-.01c-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"/></svg>
          </button>
          <button 
            onClick={handleClose}
            className="p-2 hover:bg-brand-800 rounded-full transition-colors flex-shrink-0"
            aria-label="Fechar detalhes"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6 space-y-4 text-slate-800">
        <p data-screen-code="AGD-SHR-007" className="text-right text-xs text-slate-500">Tela AGD-SHR-007</p>
        <AjudaContextual />
        {reconfirmacaoPendente && item.evento.agendaAviso && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950" role="alert">
            <p className="font-semibold">Atenção: este evento foi alterado</p>
            <p className="mt-1">{item.evento.agendaAviso}</p>
            {item.rsvp?.resposta && (
              <p className="mt-2 text-xs font-medium">
                Sua resposta anterior foi preservada, mas precisa ser reconfirmada.
              </p>
            )}
          </div>
        )}
        
        {!item.evento.pessoal && item.destinatarioId && <div className="rounded-xl border border-brand-200 bg-brand-50/40 p-3 sm:p-4">
          <div className="flex flex-wrap justify-between items-center gap-2 mb-3">
            <h3 className="text-sm font-semibold text-slate-500 uppercase tracking-wider">Sua Participação</h3>
            {reconfirmacaoPendente && (
              <span className="text-xs font-bold px-2 py-1 bg-amber-100 text-amber-800 rounded uppercase">Reconfirmar</span>
            )}
            {!reconfirmacaoPendente && respostaLocal === 'PARTICIPAREI' && <span className="text-xs font-bold px-2 py-1 bg-green-100 text-green-700 rounded uppercase">Confirmado</span>}
            {!reconfirmacaoPendente && respostaLocal === 'NAO_PARTICIPAREI' && <span className="text-xs font-bold px-2 py-1 bg-red-100 text-red-700 rounded uppercase">Ausente</span>}
            {respostaLocal === 'NAO_SEI' && <span className="text-xs font-bold px-2 py-1 bg-slate-200 text-slate-700 rounded uppercase">Pendente</span>}
          </div>

          {dateObjInicio <= new Date() ? (
            <div className="bg-slate-50 text-slate-600 p-4 rounded-lg text-sm text-center">
              Resposta bloqueada após início do evento
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-1 min-[360px]:grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => handleRsvp('PARTICIPAREI')}
                  disabled={isLoadingRsvp}
                  aria-pressed={!ausenciaSelecionada && (respostaLocal === 'PARTICIPAREI' || isEditingParticipacao)}
                  className={`min-h-11 rounded-lg py-2 px-2 text-sm font-medium leading-tight transition-colors border ${
                    (!ausenciaSelecionada && (respostaLocal === 'PARTICIPAREI' || isEditingParticipacao))
                      ? 'bg-green-50 border-green-200 text-green-700' 
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  ✓ Vou participar
                </button>
                <button
                  type="button"
                  onClick={() => { setIsEditingParticipacao(false); handleRsvp('NAO_SEI') }}
                  disabled={isLoadingRsvp}
                  aria-pressed={!ausenciaSelecionada && respostaLocal === 'NAO_SEI' && !isEditingParticipacao}
                  className={`min-h-11 rounded-lg py-2 px-2 text-sm font-medium leading-tight transition-colors border ${
                    !ausenciaSelecionada && respostaLocal === 'NAO_SEI' && !isEditingParticipacao
                      ? 'bg-slate-100 border-slate-300 text-slate-800' 
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  ? Não sei ainda
                </button>
                <button
                  type="button"
                  onClick={() => { setAusenciaSelecionada(true); setIsEditingParticipacao(false); setRsvpError('') }}
                  disabled={isLoadingRsvp}
                  aria-pressed={ausenciaSelecionada || (respostaLocal === 'NAO_PARTICIPAREI' && !isEditingParticipacao)}
                  className={`min-h-11 rounded-lg py-2 px-2 text-sm font-medium leading-tight transition-colors border ${
                    ausenciaSelecionada || (respostaLocal === 'NAO_PARTICIPAREI' && !isEditingParticipacao)
                      ? 'bg-red-50 border-red-300 text-red-800'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  ✗ Não vou participar
                </button>
              </div>

              {isEditingParticipacao && (
                <div className="p-4 bg-green-50/50 border border-green-100 rounded-lg animate-in slide-in-from-top-2">
                  <div className="mb-4">
                    <h4 className="text-sm font-semibold text-slate-700 mb-2">Período de participação *</h4>
                    <div className="flex flex-col gap-2">
                      {item.evento.possuiManha && (
                        <label className="flex items-center gap-2 text-sm text-slate-600">
                          <input type="checkbox" value="MANHA" 
                            checked={periodosLocal.includes('MANHA')}
                            onChange={() => handlePeriodoToggle('MANHA')}
                            className="rounded text-green-600 focus:ring-green-500" />
                          Manhã
                        </label>
                      )}
                      {item.evento.possuiTarde && (
                        <label className="flex items-center gap-2 text-sm text-slate-600">
                          <input type="checkbox" value="TARDE" 
                            checked={periodosLocal.includes('TARDE')}
                            onChange={() => handlePeriodoToggle('TARDE')}
                            className="rounded text-green-600 focus:ring-green-500" />
                          Tarde
                        </label>
                      )}
                      {item.evento.possuiNoite && (
                        <label className="flex items-center gap-2 text-sm text-slate-600">
                          <input type="checkbox" value="NOITE" 
                            checked={periodosLocal.includes('NOITE')}
                            onChange={() => handlePeriodoToggle('NOITE')}
                            className="rounded text-green-600 focus:ring-green-500" />
                          Noite
                        </label>
                      )}
                    </div>
                  </div>



                  <button
                    onClick={() => handleRsvp('PARTICIPAREI', true)}
                    disabled={isLoadingRsvp}
                    className="w-full py-2 bg-green-600 text-white rounded-lg text-sm font-medium hover:bg-green-700 transition-colors"
                  >
                    {isLoadingRsvp ? 'Salvando...' : 'Confirmar Participação'}
                  </button>
                  <button
                    onClick={() => {
                      setIsEditingParticipacao(false)
                      setPeriodosLocal(item.rsvp?.periodosParticipacao ?? [])
                    }}
                    disabled={isLoadingRsvp}
                    className="w-full mt-2 py-2 text-slate-500 rounded-lg text-sm font-medium hover:bg-slate-100 transition-colors"
                  >
                    Cancelar
                  </button>
                </div>
              )}

              <div className="pt-1">
                {(ausenciaSelecionada || (respostaLocal === 'NAO_PARTICIPAREI' && !isEditingParticipacao)) && (
                  <div className="animate-in slide-in-from-top-2">
                    <textarea
                      value={justificativa}
                      onChange={(e) => setJustificativa(e.target.value)}
                      placeholder="Por favor, justifique sua ausência..."
                      className="w-full p-2 border border-slate-300 rounded-lg text-base focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
                      rows={2}
                      disabled={isLoadingRsvp}
                    />
                    <button
                      onClick={() => handleRsvp('NAO_PARTICIPAREI')}
                      disabled={isLoadingRsvp}
                      className="mt-2 w-full py-2 bg-red-50 text-red-700 border border-red-200 rounded-lg text-sm font-medium hover:bg-red-100 transition-colors"
                    >
                      {isLoadingRsvp ? 'Salvando...' : 'Confirmar Ausência'}
                    </button>
                  </div>
                )}
              </div>

              {rsvpError && (
                <div role="alert" className="text-red-600 text-sm mt-2 font-medium bg-red-50 p-2 rounded">
                  {rsvpError}
                </div>
              )}
            </div>
          )}
        </div>}


        <div className="flex flex-wrap items-start gap-3 sm:gap-4">
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-1">Data e Hora</h3>
            <p className="font-medium text-slate-900 flex items-center gap-2">
              <svg className="w-5 h-5 text-brand-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
              {dateStr}
            </p>
            <p className="text-slate-600 mt-1 flex items-center gap-2">
              <svg className="w-5 h-5 text-brand-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
              {timeInicio} às {timeFim}
            </p>
          </div>
          <div>
            <h3 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-1">Modalidade</h3>
            <span className="inline-block px-3 py-1 bg-brand-50 text-brand-700 font-semibold rounded-lg text-sm">
              {item.evento.modalidade}
            </span>
          </div>
        </div>

        {destinoExterno && (
          <div className="border-t border-slate-100 pt-4">
            <h3 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-2">Destino da reunião</h3>
            <div className="bg-slate-50 rounded-lg p-3 border border-slate-100 break-words">
              <p className="font-semibold text-slate-900">{destinoExterno}</p>
              {item.local?.nome && <p className="text-sm text-slate-600 mt-1">Local: {item.local.nome}</p>}
              {item.espaco?.nome && <p className="text-sm text-slate-600 mt-1">Espaço: {item.espaco.nome}</p>}
            </div>
          </div>
        )}

        {isPresentialOrHybrid && item.local && !destinoExterno && (
          <div className="border-t border-slate-100 pt-4">
            <h3 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-2">Local</h3>
            <div className="bg-slate-50 rounded-lg p-3 border border-slate-100 break-words">
              <p className="font-semibold text-slate-900">{item.local.nome}</p>
              {item.espaco?.nome && (
                <p className="text-brand-800 text-sm font-semibold mt-1">Espaço: {item.espaco.nome}</p>
              )}
              <p className="text-slate-600 text-sm mt-1">{item.local.endereco}</p>
              
              <div className="flex gap-2 mt-2 flex-wrap">
                {item.local?.urlMaps && (
                  <a href={item.local?.urlMaps} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm font-medium bg-white border border-slate-200 text-slate-700 px-3 py-1.5 rounded-lg hover:bg-slate-50 transition-colors">
                    Google Maps
                  </a>
                )}
                {item.local?.urlWaze && (
                  <a href={item.local?.urlWaze} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm font-medium bg-white border border-slate-200 text-slate-700 px-3 py-1.5 rounded-lg hover:bg-slate-50 transition-colors">
                    Waze
                  </a>
                )}
              </div>
            </div>
          </div>
        )}

        {isOnlineOrHybrid && item.evento.urlOnline && (
          <div className="border-t border-slate-100 pt-4">
            <h3 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-2">Link da Transmissão</h3>
            <a href={item.evento.urlOnline} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-sm font-medium bg-brand-50 text-brand-700 px-4 py-2 rounded-lg hover:bg-brand-100 transition-colors w-full justify-center">
              Acessar Transmissão Online
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" /></svg>
            </a>
          </div>
        )}

        {item.vinculo?.funcaoNome && (
          <div className="border-t border-slate-100 pt-4">
            <h3 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-2">Vínculo da convocação</h3>
            <p className="font-medium text-slate-900">{item.vinculo.funcaoNome}</p>
          </div>
        )}

        {item.convocacao && carregandoFuncoesConvocadas && (
          <div className="border-t border-slate-100 pt-4" role="status" aria-live="polite">
            <p className="text-sm text-slate-600">Carregando funções convocadas...</p>
          </div>
        )}

        {item.convocacao && erroFuncoesConvocadas && (
          <div className="border-t border-slate-100 pt-4" role="alert">
            <p className="text-sm text-amber-800">Não foi possível carregar as funções convocadas.</p>
            <button type="button" className="mt-2 rounded border border-slate-300 px-3 py-2 text-sm"
              onClick={() => setTentativaFuncoes(tentativa => tentativa + 1)}>
              Tentar novamente
            </button>
          </div>
        )}

        {funcoesConvocadas.length > 0 && (
          <div className="border-t border-slate-100 pt-4">
            <h3 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-2">Funções convocadas</h3>
            <p className="font-medium text-slate-900">{funcoesConvocadas.join(', ')}</p>
          </div>
        )}

        {item.convocacao?.observacoes && (
          <div className="border-t border-slate-100 pt-4">
            <h3 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-2">Observações</h3>
            <div className="bg-amber-50 text-amber-900 border border-amber-200 rounded-lg p-4 text-sm whitespace-pre-wrap">
              {item.convocacao?.observacoes}
            </div>
          </div>
        )}

        {convidadosConvocacao && (
          <div className="border-t border-slate-100 pt-4">
            <div className="flex items-center justify-between gap-3 mb-3">
              <h3 className="text-sm font-semibold text-slate-500 uppercase tracking-wider">Membros convocados</h3>
              <span className="text-xs font-semibold text-slate-600">
                {convidadosConvocacao.length} {convidadosConvocacao.length === 1 ? 'membro' : 'membros'}
              </span>
            </div>
            {convidadosConvocacao.length === 0 ? (
              <p className="text-sm text-slate-500">Nenhum membro convocado.</p>
            ) : (
              <div className="max-h-64 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100 bg-white">
                {convidadosConvocacao.map(convidado => {
                  const status = convidado.respostaRsvp === 'PARTICIPAREI'
                    ? { label: 'Confirmado', classe: 'bg-green-100 text-green-800' }
                    : convidado.respostaRsvp === 'NAO_PARTICIPAREI'
                      ? { label: 'Não participará', classe: 'bg-red-100 text-red-800' }
                      : convidado.respostaRsvp === 'NAO_SEI'
                        ? { label: 'Não sabe ainda', classe: 'bg-amber-100 text-amber-800' }
                        : { label: 'Sem resposta', classe: 'bg-slate-100 text-slate-700' }

                  return (
                    <div key={convidado.destinatarioId} className="flex items-center justify-between gap-3 px-3 py-2.5">
                      <span className="text-sm font-medium text-slate-900">{convidado.membroNome}</span>
                      <span className={`shrink-0 rounded-full px-2 py-1 text-[10px] font-bold uppercase ${status.classe}`}>
                        {status.label}
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {/* QR Code do Destinatário de Convocação Publicada */}
        {!!item.destinatarioId && (
          <div className="border-t border-slate-100 pt-4">
            <h3 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-2">Check-in na Portaria</h3>
            <button
              onClick={() => setShowQrModal(true)}
              className="w-full py-3 bg-brand-700 text-white rounded-lg text-sm font-medium hover:bg-brand-800 transition-colors flex items-center justify-center gap-2 shadow-sm"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 4v1m6 11h2m-6 0h-2v4m0-11v3m0 0h.01M12 12h4.01M16 20h4M4 12h4m12 0h.01M5 8h2a1 1 0 001-1V5a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1zm12 0h2a1 1 0 001-1V5a1 1 0 00-1-1h-2a1 1 0 00-1 1v2a1 1 0 001 1zM5 20h2a1 1 0 001-1v-2a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1z" />
              </svg>
              Apresentar QR Code
            </button>
          </div>
        )}

        {showQrModal && item.destinatarioId && (
          <QrCodeModal
            destinatarioId={item.destinatarioId}
            tituloEvento={item.evento.titulo}
            onClose={() => setShowQrModal(false)}
          />
        )}

        {item.participacaoExterna && (
          <div className="border-t border-slate-100 pt-6 space-y-3">
            <h3 className="text-sm font-semibold text-slate-500 uppercase">Participação individual</h3>
            <p className="text-sm text-slate-700">Situação: {statusExterno === 'CONVIDADO' ? 'Convite pendente' : statusExterno === 'ATRIBUIDO' ? 'Atribuição individual' : statusExterno === 'CONFIRMADO' ? 'Confirmado' : 'Recusado'}</p>
            {statusExterno === 'CONVIDADO' && dateObjInicio > new Date() && (
              <div className="flex gap-2">
                <button disabled={isLoadingRsvp} onClick={() => void responderConviteExterno('CONFIRMADO')} className="flex-1 rounded-lg bg-green-700 text-white px-3 py-2 text-sm">Confirmar</button>
                <button disabled={isLoadingRsvp} onClick={() => void responderConviteExterno('RECUSADO')} className="flex-1 rounded-lg border border-red-300 text-red-700 px-3 py-2 text-sm">Recusar</button>
              </div>
            )}
            {rsvpError && <p role="alert" className="text-sm text-red-700">{rsvpError}</p>}
          </div>
        )}

        {item.emPreparacao && <p className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700" role="status">Em preparação — evento criado, mas ainda sem convocação publicada. Esta visualização não representa convocação nem confirmação de presença.</p>}
      {item.evento.pessoal && <p className="rounded-lg bg-brand-50 p-4 text-sm text-brand-800">Evento Próprio — já incluído na sua agenda.</p>}

        {item.evento.refeicoesOferecidas && item.evento.refeicoesOferecidas.length > 0 && (
          <div className="border-t border-slate-100 pt-4">
            <h3 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-2">Alimentação Oferecida</h3>
            <div className="bg-slate-50 text-slate-700 border border-slate-100 rounded-lg p-4 text-sm">
              <ul className="list-disc pl-5">
                {item.evento.refeicoesOferecidas.map(tipo => (
                  <li key={tipo}>{getRefeicaoLabel(tipo)}</li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </div>
    </dialog>
  )
}
