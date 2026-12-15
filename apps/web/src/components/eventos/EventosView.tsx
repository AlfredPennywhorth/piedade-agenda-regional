import { formatarDiaSemana } from '../../utils/formatarDiaSemana'
import { ImportacaoAgenda2027 } from './ImportacaoAgenda2027'
import { AjudaContextual } from '../ajuda/AjudaContextual'
import { useState, useEffect, useRef } from 'react'
import { EventoCreate, EventoUpdate, EventoCreateInput, EventoUpdateInput, SerieCreateInput, LocalCreate, EspacoLocalCreate, createUtcDateFromSaoPaulo, UF_BRASIL, PAISES_ISO } from '@piedade/shared'
import { fetchWithAuth, postWithAuth, patchWithAuth, ApiError } from '../../api/apiClient'
import { SerieFormModal, TipoEscopo } from '../series/SerieFormModal'
import { generateQrMatrix } from '../agenda/qrGenerator'
import type { Casa } from '../casas/CasasView'
import type { Setor } from '../setores/SetoresView'
import type { Administracao } from '../administracoes/AdministracoesView'
import type { Regional } from '../regionais/RegionaisView'
import type { GrupoTrabalho } from '../grupos-trabalho/GruposTrabalhoView'
import type { Membro } from '../membros/MembrosView'

interface PontoAtendimentoOpcao { id: string; nome: string; setorId: string; ativo: boolean }
interface TipoReuniaoOpcao { id: string; nome: string; ativo: boolean }

interface ParticipanteExterno {
  eventoId: string
  membroId: string
  membroNome?: string
  status: 'CONVIDADO' | 'ATRIBUIDO' | 'CONFIRMADO' | 'RECUSADO'
}

interface Local {
  id: string
  nome: string
  proprietarioMembroId?: string | null
}

interface EspacoLocal {
  id: string
  localId: string
  nome: string
  ativo: boolean
}

interface SerieResponse {
  id: string
  titulo: string
  descricao: string | null
  pauta: string | null
  modalidade: 'PRESENCIAL' | 'ONLINE' | 'HIBRIDO'
  dataInicio: string
  dataFim: string
  horarioInicio: string
  horarioFim: string
  frequencia: 'DIARIA' | 'SEMANAL' | 'QUINZENAL' | 'MENSAL_DIA_FIXO' | 'MENSAL_POSICAO_SEMANA'
  intervalo: number
  diaSemana: number | null
  diaMes: number | null
  posicaoSemanaMes: number | null
  localId: string | null
  espacoId: string | null
  urlOnline: string | null
  organizadorMembroId: string | null
  abrangencia?: 'TERRITORIAL' | 'NACIONAL' | 'INTERNACIONAL'
  destinoUf?: string | null
  destinoPaisCodigo?: string | null
  destinoCidadeLocal?: string | null
  regionalId: string | null
  administracaoId: string | null
  setorId: string | null
  pontoAtendimentoId?: string | null
  tipoReuniaoId?: string | null
  grupoEquivalenciaId?: string | null
  casaId: string | null
  grupoTrabalhoId: string | null
  observacoes: string | null
  ativo: boolean
}

type EventoFormData = Omit<Partial<EventoCreateInput>, 'destinoUf'> & {
  destinoUf?: EventoCreateInput['destinoUf'] | ''
}

export interface Evento {
  pessoal?: boolean
  podeGerenciar?: boolean
  possuiConvocacaoPublicada?: boolean
  criadorMembroId?: string | null
  id: string
  titulo: string
  descricao: string | null
  pauta: string | null
  modalidade: 'PRESENCIAL' | 'ONLINE' | 'HIBRIDO'
  inicioEm: string
  fimEm: string
  localId: string | null
  espacoId: string | null
  urlOnline: string | null
  organizadorMembroId: string | null
  abrangencia?: 'TERRITORIAL' | 'NACIONAL' | 'INTERNACIONAL'
  destinoUf?: (typeof UF_BRASIL)[number] | null
  destinoPaisCodigo?: string | null
  destinoCidadeLocal?: string | null
  regionalGestaoId?: string | null
  regionalId: string | null
  administracaoId: string | null
  setorId: string | null
  pontoAtendimentoId?: string | null
  tipoReuniaoId?: string | null
  grupoEquivalenciaId?: string | null
  casaId: string | null
  grupoTrabalhoId: string | null
  filtroRegionalId?: string | null
  filtroAdministracaoId?: string | null
  filtroSetorId?: string | null
  observacoes: string | null
  ativo: boolean
  createdAt?: string
  updatedAt?: string
  serieRecorrenciaId?: string | null
  recorrenciaExcecao?: boolean
}

export function EventosView({ onEventoCriado, onEventoPessoalCriado, podeVisualizarGruposAlternativos = false }: { onEventoCriado?: (eventoId: string) => void; onEventoPessoalCriado?: () => void; podeVisualizarGruposAlternativos?: boolean }) {
  const [importacaoAberta, setImportacaoAberta] = useState(false)
  const [eventos, setEventos] = useState<Evento[]>([])
  
  const [filtros, setFiltros] = useState<{ master: boolean; filtrarEscopo?: boolean; pessoas: { id: string; nome: string }[] }>({ master: false, pessoas: [] })
  const [pessoaFiltro, setPessoaFiltro] = useState('')
  const [escopoFiltro, setEscopoFiltro] = useState('')
  const [tipoEscopoFiltro, setTipoEscopoFiltro] = useState('')
  const [regionalFiltroId, setRegionalFiltroId] = useState('')
  const [administracaoFiltroId, setAdministracaoFiltroId] = useState('')
  const [setorFiltroId, setSetorFiltroId] = useState('')
  const [statusEventoFiltro, setStatusEventoFiltro] = useState<'ATIVOS' | 'CANCELADOS' | 'TODOS'>('ATIVOS')
  const [periodoFiltro, setPeriodoFiltro] = useState<'FUTUROS' | 'PASSADOS' | 'TODOS'>('FUTUROS')
  const [ordenacaoEventos, setOrdenacaoEventos] = useState<'inicio-asc' | 'inicio-desc' | 'titulo-asc' | 'titulo-desc'>('inicio-asc')
  const pessoaConsultaSeq = useRef(0)

  // Lookups
  const [locais, setLocais] = useState<Local[]>([])
  const [espacos, setEspacos] = useState<EspacoLocal[]>([])
  const [membros, setMembros] = useState<Membro[]>([])
  const [identidade, setIdentidade] = useState<{ id: string; nome: string } | null>(null)
  const [regionais, setRegionais] = useState<Regional[]>([])
  const [administracoes, setAdministracoes] = useState<Administracao[]>([])
  const [setores, setSetores] = useState<Setor[]>([])
  const [casas, setCasas] = useState<Casa[]>([])
  const [pontosAtendimento, setPontosAtendimento] = useState<PontoAtendimentoOpcao[]>([])
  const [tiposReuniao, setTiposReuniao] = useState<TipoReuniaoOpcao[]>([])
  const [gruposTrabalho, setGruposTrabalho] = useState<GrupoTrabalho[]>([])

  const [loading, setLoading] = useState<boolean>(true)
  const [erro, setErro] = useState<string | null>(null)
  const [erroCancelamento, setErroCancelamento] = useState<string | null>(null)
  const [acessoPortariaUrl, setAcessoPortariaUrl] = useState<string | null>(null)
  
  // Form State
  const [formOpen, setFormOpen] = useState(false)
  const [eventoEditandoId, setEventoEditandoId] = useState<string | null>(null)
  const [eventoEditandoSerieId, setEventoEditandoSerieId] = useState<string | null>(null)
  const [paBloqueadoPorConvocacao, setPaBloqueadoPorConvocacao] = useState(false)
  const [paOriginalEditado, setPaOriginalEditado] = useState<string | null>(null)
  const [setorOriginalEditado, setSetorOriginalEditado] = useState<string | null>(null)
  const [carregandoDetalhes, setCarregandoDetalhes] = useState<boolean>(false)
  const [salvando, setSalvando] = useState<boolean>(false)
  const envioEventoEmAndamento = useRef(false)
  const [escolhaSerieAberto, setEscolhaSerieAberto] = useState<Evento | null>(null)
  const [confirmacaoThisAberto, setConfirmacaoThisAberto] = useState<EventoUpdateInput | null>(null)
  const [confirmacaoFutureAberto, setConfirmacaoFutureAberto] = useState<SerieCreateInput | null>(null)
  
  // Serie Form State
  const [serieFormOpen, setSerieFormOpen] = useState(false)
  const [serieInitialData, setSerieInitialData] = useState<Partial<SerieCreateInput>>({})
  const [serieOriginal, setSerieOriginal] = useState<SerieResponse | null>(null)
  const [serieInitialTipoEscopo, setSerieInitialTipoEscopo] = useState<TipoEscopo>('')

  // Modal Details
  const [eventoDetalhe, setEventoDetalhe] = useState<Evento | null>(null)
  const [funcoesConvocadasDetalhe, setFuncoesConvocadasDetalhe] = useState<string[]>([])
  const [participantesExternos, setParticipantesExternos] = useState<ParticipanteExterno[]>([])
  const [podeVerParticipantesExternos, setPodeVerParticipantesExternos] = useState(false)
  const [listaParticipantesCarregada, setListaParticipantesCarregada] = useState(false)
  const [erroListaParticipantes, setErroListaParticipantes] = useState<string | null>(null)
  const [membroConviteId, setMembroConviteId] = useState('')
  const [buscaConviteExterno, setBuscaConviteExterno] = useState('')
  const [buscaConviteExecutada, setBuscaConviteExecutada] = useState(false)
  const buscaConviteSeq = useRef(0)
  const [candidatosConviteExterno, setCandidatosConviteExterno] = useState<Array<{ id: string; nome: string }>>([])
  const [buscandoConviteExterno, setBuscandoConviteExterno] = useState(false)
  const [tipoConviteExterno, setTipoConviteExterno] = useState<'CONVIDADO' | 'ATRIBUIDO'>('CONVIDADO')
  const [erroConviteExterno, setErroConviteExterno] = useState<string | null>(null)
  const [salvandoConviteExterno, setSalvandoConviteExterno] = useState(false)

  const [formData, setFormData] = useState<EventoFormData>({
    pessoal: false,
    titulo: '',
    descricao: '',
    pauta: '',
    modalidade: 'PRESENCIAL',
    inicioEm: '',
    fimEm: '',
    localId: '',
    espacoId: '',
    urlOnline: '',
    organizadorMembroId: '',
    abrangencia: 'TERRITORIAL',
    destinoUf: '',
    destinoPaisCodigo: '',
    destinoCidadeLocal: '',
    regionalId: '',
    administracaoId: '',
    setorId: '',
    casaId: '',
    grupoTrabalhoId: '',
    pontoAtendimentoId: null,
    tipoReuniaoId: null,
    observacoes: '',
    ativo: true,
  })
  
  const [tipoEscopo, setTipoEscopo] = useState<'regional' | 'administracao' | 'setor' | 'casa' | 'grupoTrabalho' | 'nacional' | 'internacional' | ''>('')
  const [casaSetorFiltro, setCasaSetorFiltro] = useState('')
  
  const [errosForm, setErrosForm] = useState<Record<string, string>>({})
  const [localRapidoOpen, setLocalRapidoOpen] = useState(false)
  const [salvandoLocalRapido, setSalvandoLocalRapido] = useState(false)
  const [localRapidoErro, setLocalRapidoErro] = useState<string | null>(null)
  const [consultandoCepRapido, setConsultandoCepRapido] = useState(false)
  const [cepRapidoMensagem, setCepRapidoMensagem] = useState<string | null>(null)
  const [cepRapidoErro, setCepRapidoErro] = useState(false)
  const cepRapidoConsultaSeq = useRef(0)
  const cepRapidoAbortControllerRef = useRef<AbortController | null>(null)
  const [localRapido, setLocalRapido] = useState({
    nome: '',
    endereco: '',
    numero: '',
    bairro: '',
    cidade: 'São Paulo',
    uf: 'SP',
    cep: '',
  })
  const [espacoRapidoOpen, setEspacoRapidoOpen] = useState(false)
  const [salvandoEspacoRapido, setSalvandoEspacoRapido] = useState(false)
  const [espacoRapidoErro, setEspacoRapidoErro] = useState<string | null>(null)
  const [espacoRapidoNome, setEspacoRapidoNome] = useState('')
  const localRapidoDialogRef = useRef<HTMLDivElement | null>(null)
  const espacoRapidoDialogRef = useRef<HTMLDivElement | null>(null)
  const localRapidoTriggerRef = useRef<HTMLElement | null>(null)
  const espacoRapidoTriggerRef = useRef<HTMLElement | null>(null)
  const eventoFormConsultaSeq = useRef(0)
  const eventoDetalheConsultaSeq = useRef(0)
  const eventoDetalheIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (!localRapidoOpen) return
    const dialog = localRapidoDialogRef.current
    const focaveis = dialog?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
    focaveis?.[0]?.focus()

    const aoTeclar = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !dialog) return
      const itens = Array.from(dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      ))
      if (itens.length === 0) return
      const primeiro = itens[0]
      const ultimo = itens[itens.length - 1]
      if (event.shiftKey && document.activeElement === primeiro) {
        event.preventDefault()
        ultimo.focus()
      } else if (!event.shiftKey && document.activeElement === ultimo) {
        event.preventDefault()
        primeiro.focus()
      }
    }

    document.addEventListener('keydown', aoTeclar)
    return () => {
      document.removeEventListener('keydown', aoTeclar)
      if (localRapidoTriggerRef.current?.isConnected) localRapidoTriggerRef.current.focus()
    }
  }, [localRapidoOpen])

  useEffect(() => {
    if (!espacoRapidoOpen) return
    const dialog = espacoRapidoDialogRef.current
    const focaveis = dialog?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
    focaveis?.[0]?.focus()

    const aoTeclar = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !dialog) return
      const itens = Array.from(dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      ))
      if (itens.length === 0) return
      const primeiro = itens[0]
      const ultimo = itens[itens.length - 1]
      if (event.shiftKey && document.activeElement === primeiro) {
        event.preventDefault()
        ultimo.focus()
      } else if (!event.shiftKey && document.activeElement === ultimo) {
        event.preventDefault()
        primeiro.focus()
      }
    }

    document.addEventListener('keydown', aoTeclar)
    return () => {
      document.removeEventListener('keydown', aoTeclar)
      if (espacoRapidoTriggerRef.current?.isConnected) espacoRapidoTriggerRef.current.focus()
    }
  }, [espacoRapidoOpen])

  const montarUrlEventos = (pessoaId = pessoaFiltro) => {
    const params = new URLSearchParams()
    if (pessoaId) params.set('pessoaId', pessoaId)
    if (statusEventoFiltro === 'CANCELADOS') params.set('ativo', 'false')
    const query = params.toString()
    return query ? `/eventos?${query}` : '/eventos'
  }

  const carregarDados = async () => {
    const seq = ++pessoaConsultaSeq.current
    setLoading(true)
    setErro(null)
    try {
      const [
        eventosData, locaisData, espacosData, membrosData, regionaisData,
        administracoesData, setoresData, casasData, gruposData, identidadeData
      ] = await Promise.all([
        fetchWithAuth<Evento[]>(montarUrlEventos()),
        fetchWithAuth<Local[]>('/locais'),
        fetchWithAuth<EspacoLocal[]>('/espacos-locais?ativo=true'),
        fetchWithAuth<Membro[]>('/membros'),
        fetchWithAuth<Regional[]>('/regionais'),
        fetchWithAuth<Administracao[]>('/administracoes'),
        fetchWithAuth<Setor[]>('/setores'),
        fetchWithAuth<Casa[]>('/casas'),
        fetchWithAuth<GrupoTrabalho[]>('/grupos-trabalho'),
        fetchWithAuth<{ id: string; nome: string }>('/auth/me'),
      ])
      
      if (seq === pessoaConsultaSeq.current) setEventos(eventosData || [])
      setLocais(locaisData || [])
      setEspacos(espacosData || [])
      setMembros(membrosData || [])
      setIdentidade(identidadeData)
      setRegionais(regionaisData || [])
      setAdministracoes(administracoesData || [])
      setSetores(setoresData || [])
      setCasas(casasData || [])
      setGruposTrabalho(gruposData || [])
      void Promise.all([fetchWithAuth<PontoAtendimentoOpcao[]>('/pontos-atendimento'), fetchWithAuth<TipoReuniaoOpcao[]>('/tipos-reuniao')])
        .then(([pontos, tipos]) => { setPontosAtendimento(pontos); setTiposReuniao(tipos) })
        .catch(() => { setPontosAtendimento([]); setTiposReuniao([]) })
    } catch (err: any) {
      if (seq === pessoaConsultaSeq.current) setErro(err.message || 'Erro ao carregar os dados.')
    } finally {
      if (seq === pessoaConsultaSeq.current) setLoading(false)
    }
  }

  useEffect(() => {
    void carregarDados()
  }, [statusEventoFiltro])

  useEffect(() => {
    let ativo = true
    fetchWithAuth<{ master: boolean; filtrarEscopo?: boolean; pessoas: { id: string; nome: string }[] }>('/eventos/filtros')
      .then(data => { if (ativo && data && typeof data.master === 'boolean') setFiltros(data) })
      .catch(() => { /* A listagem permanece protegida mesmo sem os metadados. */ })
    return () => { ativo = false }
  }, [])

  const selecionarPessoa = async (id: string) => {
    setPessoaFiltro(id)
    const seq = ++pessoaConsultaSeq.current
    setLoading(true)
    setErro(null)
    try {
      const data = await fetchWithAuth<Evento[]>(montarUrlEventos(id))
      if (seq === pessoaConsultaSeq.current) setEventos(data || [])
    } catch (err) {
      if (seq === pessoaConsultaSeq.current) {
        setEventos([])
        setErro(err instanceof Error ? err.message : 'Erro ao filtrar eventos.')
      }
    } finally {
      if (seq === pessoaConsultaSeq.current) setLoading(false)
    }
  }
  const alterarTipoEscopo = (tipo: string) => {
    setTipoEscopoFiltro(tipo)
    setRegionalFiltroId('')
    setAdministracaoFiltroId('')
    setSetorFiltroId('')
    setEscopoFiltro(tipo === 'NACIONAL' || tipo === 'INTERNACIONAL' ? `abrangencia:${tipo}` : '')
  }
  const selecionarRegionalFiltro = (id: string) => {
    setRegionalFiltroId(id)
    setAdministracaoFiltroId('')
    setSetorFiltroId('')
    setEscopoFiltro(id ? `regionalId:${id}` : '')
  }
  const selecionarAdministracaoFiltro = (id: string) => {
    setAdministracaoFiltroId(id)
    setSetorFiltroId('')
    setEscopoFiltro(id ? `administracaoId:${id}` : regionalFiltroId ? `regionalId:${regionalFiltroId}` : '')
  }
  const selecionarSetorFiltro = (id: string) => {
    setSetorFiltroId(id)
    setEscopoFiltro(id ? `setorId:${id}` : administracaoFiltroId ? `administracaoId:${administracaoFiltroId}` : regionalFiltroId ? `regionalId:${regionalFiltroId}` : '')
  }
  const administracoesEscopo = administracoes.filter(item => !regionalFiltroId || item.regionalId === regionalFiltroId)
  const setoresEscopo = setores.filter(item => !administracaoFiltroId || item.administracaoId === administracaoFiltroId)
    .filter(item => !regionalFiltroId || administracoes.find(adm => adm.id === item.administracaoId)?.regionalId === regionalFiltroId)
  const casasEscopo = casas.filter(item => !setorFiltroId || item.setorId === setorFiltroId)
    .filter(item => !administracaoFiltroId || setores.find(setor => setor.id === item.setorId)?.administracaoId === administracaoFiltroId)
    .filter(item => !regionalFiltroId || administracoes.find(adm => adm.id === setores.find(setor => setor.id === item.setorId)?.administracaoId)?.regionalId === regionalFiltroId)
  const gruposEscopo = gruposTrabalho.filter(item => {
    if (!regionalFiltroId) return true
    const setor = setores.find(setor => setor.id === item.setorId)
    const administracao = administracoes.find(adm => adm.id === (item.administracaoId || setor?.administracaoId))
    return (item.regionalId || administracao?.regionalId) === regionalFiltroId
  })
  const eventosFiltrados = eventos.filter(evento => {
    const fim = new Date(evento.fimEm).getTime()
    if (periodoFiltro === 'FUTUROS' && fim <= Date.now()) return false
    if (periodoFiltro === 'PASSADOS' && fim > Date.now()) return false
    if (statusEventoFiltro === 'ATIVOS' && !evento.ativo) return false
    if (statusEventoFiltro === 'CANCELADOS' && evento.ativo) return false
    if (!escopoFiltro) return true
    const [campo, id] = escopoFiltro.split(':')
    if (evento[campo as keyof Evento] === id) return true
    if (campo === 'setorId' && evento.filtroSetorId) return evento.filtroSetorId === id
    if (campo === 'administracaoId' && evento.filtroAdministracaoId) {
      return evento.filtroAdministracaoId === id
    }
    if (campo === 'regionalId' && evento.filtroRegionalId) return evento.filtroRegionalId === id

    // Compatibilidade com respostas antigas durante rollout.
    const casa = casas.find(item => item.id === evento.casaId)
    const setor = setores.find(item => item.id === (evento.setorId || casa?.setorId))
    const adm = administracoes.find(item => item.id === (evento.administracaoId || setor?.administracaoId))
    if (campo === 'setorId') return setor?.id === id
    if (campo === 'administracaoId') return adm?.id === id
    if (campo === 'regionalId') {
      const gt = gruposTrabalho.find(item => item.id === evento.grupoTrabalhoId)
      const gtSetor = setores.find(item => item.id === gt?.setorId)
      const gtAdm = administracoes.find(item => item.id === (gt?.administracaoId || gtSetor?.administracaoId))
      return adm?.regionalId === id || (gt?.regionalId || gtAdm?.regionalId) === id
    }
    return false
  })

  const eventosOrdenados = [...eventosFiltrados].sort((a, b) => {
    const porInicio = new Date(a.inicioEm).getTime() - new Date(b.inicioEm).getTime()
    const porTitulo = a.titulo.localeCompare(b.titulo, 'pt-BR', { sensitivity: 'base' })
    switch (ordenacaoEventos) {
      case 'inicio-desc': return -porInicio || porTitulo || a.id.localeCompare(b.id)
      case 'titulo-asc': return porTitulo || porInicio || a.id.localeCompare(b.id)
      case 'titulo-desc': return -porTitulo || porInicio || a.id.localeCompare(b.id)
      default: return porInicio || porTitulo || a.id.localeCompare(b.id)
    }
  })
  const alterarOrdenacaoEventos = (coluna: 'inicio' | 'titulo') => {
    setOrdenacaoEventos(atual => coluna === 'inicio'
      ? (atual === 'inicio-asc' ? 'inicio-desc' : 'inicio-asc')
      : (atual === 'titulo-asc' ? 'titulo-desc' : 'titulo-asc'))
  }

  const parseDatetimeLocal = (val: string) => {
    if (!val) return ''
    const [data, horario] = val.split('T')
    if (!data || !horario) return val
    return createUtcDateFromSaoPaulo(data, horario.slice(0, 5))
  }

  const formatDatetimeLocal = (iso: string) => {
    if (!iso) return ''
    const d = new Date(iso)
    if (isNaN(d.getTime())) return ''

    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(d)

    const valores = Object.fromEntries(
      parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value])
    )
    return `${valores.year}-${valores.month}-${valores.day}T${valores.hour}:${valores.minute}`
  }

  const handleModalidadeChange = (mod: 'PRESENCIAL' | 'ONLINE' | 'HIBRIDO') => {
    setFormData(prev => {
      const externo = prev.abrangencia === 'NACIONAL' || prev.abrangencia === 'INTERNACIONAL'
      return {
        ...prev,
        modalidade: mod,
        localId: mod === 'ONLINE' || externo ? '' : prev.localId,
        espacoId: mod === 'ONLINE' || externo ? '' : prev.espacoId,
        urlOnline: mod === 'PRESENCIAL' ? '' : prev.urlOnline
      }
    })
  }

  const handleTipoEscopoChange = (tipo: 'regional' | 'administracao' | 'setor' | 'casa' | 'grupoTrabalho' | 'nacional' | 'internacional' | '') => {
    setTipoEscopo(tipo)
    setCasaSetorFiltro('')
    const externo = tipo === 'nacional' || tipo === 'internacional'
    setFormData(prev => ({
      ...prev,
      pessoal: (tipo === 'casa' || externo) ? prev.pessoal : false,
      abrangencia: tipo === 'nacional' ? 'NACIONAL' : tipo === 'internacional' ? 'INTERNACIONAL' : 'TERRITORIAL',
      destinoUf: '',
      destinoPaisCodigo: '',
      destinoCidadeLocal: '',
      regionalId: '',
      administracaoId: '',
      setorId: '',
      casaId: '',
      grupoTrabalhoId: '',
      pontoAtendimentoId: null,
      grupoEquivalenciaId: null,
      localId: (externo || (!(tipo === 'casa' || externo) && !!locais.find(local => local.id === prev.localId)?.proprietarioMembroId)) ? '' : prev.localId,
      espacoId: (externo || (!(tipo === 'casa' || externo) && !!locais.find(local => local.id === prev.localId)?.proprietarioMembroId)) ? '' : prev.espacoId,
    }))
  }

  const gerarAcessoPortaria = async (eventoId: string) => {
    setErro(null)
    setAcessoPortariaUrl(null)
    try {
      const data = await postWithAuth<{
        acesso: { caminho: string }
      }>(`/portaria/eventos/${eventoId}/credenciais-operador`, {})
      setAcessoPortariaUrl(`${window.location.origin}${data.acesso.caminho}`)
    } catch (err: unknown) {
      if (err instanceof ApiError) setErro(err.message)
      else if (err instanceof Error) setErro(err.message)
      else setErro('Erro ao gerar acesso temporário da Portaria.')
    }
  }

  const fecharFormularioEvento = () => {
    eventoFormConsultaSeq.current += 1
    setFormOpen(false)
    setCarregandoDetalhes(false)
    setPaBloqueadoPorConvocacao(false)
    setPaOriginalEditado(null)
    setSetorOriginalEditado(null)
  }

  const abrirFormCriar = () => {
    setPaBloqueadoPorConvocacao(false)
    setPaOriginalEditado(null)
    setSetorOriginalEditado(null)
    eventoFormConsultaSeq.current += 1
    setEventoEditandoId(null)
    setEventoEditandoSerieId(null)
    setCarregandoDetalhes(false)
    setFormData({
      pessoal: false,
      titulo: '',
      descricao: '',
      pauta: '',
      modalidade: 'PRESENCIAL',
      inicioEm: '',
      fimEm: '',
      localId: '',
      espacoId: '',
      urlOnline: '',
      organizadorMembroId: identidade?.id || '',
      abrangencia: 'TERRITORIAL',
      destinoUf: '',
      destinoPaisCodigo: '',
      destinoCidadeLocal: '',
      regionalId: '',
      administracaoId: '',
      setorId: '',
      casaId: '',
      grupoTrabalhoId: '',
      pontoAtendimentoId: null,
      tipoReuniaoId: null,
      grupoEquivalenciaId: null,
      observacoes: '',
      ativo: true,
    })
    setTipoEscopo('')
    setCasaSetorFiltro('')
    setErrosForm({})
    setErro(null)
    setFormOpen(true)
  }

  const handleClickEditar = (item: Evento) => {
    if (item.serieRecorrenciaId) {
      setEscolhaSerieAberto(item)
    } else {
      abrirFormEditar(item.id, null)
    }
  }

  const abrirDetalheEvento = async (item: Evento) => {
    const consultaAtual = ++eventoDetalheConsultaSeq.current
    setErro(null)
    eventoDetalheIdRef.current = item.id
    setEventoDetalhe(item)
    setFuncoesConvocadasDetalhe([])
    setParticipantesExternos([])
    setPodeVerParticipantesExternos(false)
    setListaParticipantesCarregada(false)
    setErroListaParticipantes(null)
    setSalvandoConviteExterno(false)
    setMembroConviteId('')
    setBuscaConviteExterno('')
    buscaConviteSeq.current += 1
    setBuscaConviteExecutada(false)
    setCandidatosConviteExterno([])
    setBuscandoConviteExterno(false)
    setErroConviteExterno(null)
    let itemCompleto = item

    try {
      itemCompleto = await fetchWithAuth<Evento>(`/eventos/${item.id}`)
    } catch {
      // Mantém o resumo da listagem disponível caso a consulta pontual falhe.
    }

    if (consultaAtual !== eventoDetalheConsultaSeq.current) return
    setEventoDetalhe(itemCompleto)
    if (itemCompleto.abrangencia !== 'NACIONAL' && itemCompleto.abrangencia !== 'INTERNACIONAL') {
      try {
        const convocacoes = await fetchWithAuth<Array<{ eventoId: string; funcoesConvocadas?: string[] }>>('/convocacoes')
        if (consultaAtual !== eventoDetalheConsultaSeq.current) return
        setFuncoesConvocadasDetalhe(convocacoes.find(convocacao => convocacao.eventoId === itemCompleto.id)?.funcoesConvocadas ?? [])
      } catch {
        if (consultaAtual === eventoDetalheConsultaSeq.current) setFuncoesConvocadasDetalhe([])
      }
    }
    // O acesso à gestão nominal não deve desaparecer por uma falha isolada na
    // consulta dos participantes; a API continuará validando cada operação.
    if ((itemCompleto.abrangencia === 'NACIONAL' || itemCompleto.abrangencia === 'INTERNACIONAL') && !itemCompleto.pessoal) {
      setPodeVerParticipantesExternos(itemCompleto.podeGerenciar !== false)
      try {
        const lista = await fetchWithAuth<ParticipanteExterno[]>(`/eventos/${itemCompleto.id}/participantes-externos`)
        if (consultaAtual !== eventoDetalheConsultaSeq.current) return
        setParticipantesExternos(lista)
        setListaParticipantesCarregada(true)
        setErroListaParticipantes(null)
        setPodeVerParticipantesExternos(true)
      } catch (err: any) {
        if (consultaAtual !== eventoDetalheConsultaSeq.current) return
        setErroListaParticipantes(err instanceof Error ? err.message : 'Não foi possível carregar os participantes.')
      }
    }

    if (!itemCompleto.espacoId || !itemCompleto.localId || espacos.some(espaco => espaco.id === itemCompleto.espacoId)) {
      return
    }

    try {
      const espacosDoLocal = await fetchWithAuth<EspacoLocal[]>(`/espacos-locais?localId=${itemCompleto.localId}`)
      if (consultaAtual !== eventoDetalheConsultaSeq.current) return
      const espacoAtual = (espacosDoLocal || []).find(espaco => espaco.id === itemCompleto.espacoId)
      if (espacoAtual) {
        setEspacos(prev => prev.some(espaco => espaco.id === espacoAtual.id) ? prev : [...prev, espacoAtual])
      }
    } catch {
      // O detalhe continua disponível mesmo se o lookup histórico falhar.
    }
  }

  const buscarParticipanteExterno = async () => {
    const eventoId = eventoDetalhe?.id
    const termo = buscaConviteExterno.trim().replace(/\s+/g, ' ')
    if (!eventoId || termo.length < 3 || buscandoConviteExterno) return
    const geracao = eventoDetalheConsultaSeq.current
    const buscaAtual = ++buscaConviteSeq.current
    setBuscandoConviteExterno(true)
    setBuscaConviteExecutada(false)
    setCandidatosConviteExterno([])
    setMembroConviteId('')
    setErroConviteExterno(null)
    try {
      const pessoas = await fetchWithAuth<Array<{ id: string; nome: string }>>(
        `/eventos/${eventoId}/candidatos-externos?q=${encodeURIComponent(termo)}`
      )
      if (geracao !== eventoDetalheConsultaSeq.current || eventoDetalheIdRef.current !== eventoId || buscaAtual !== buscaConviteSeq.current) return
      setMembroConviteId('')
      setCandidatosConviteExterno(pessoas)
      setBuscaConviteExecutada(true)
    } catch (error: any) {
      if (geracao === eventoDetalheConsultaSeq.current && eventoDetalheIdRef.current === eventoId && buscaAtual === buscaConviteSeq.current)
        setErroConviteExterno(error.message || 'Não foi possível buscar membros.')
    } finally {
      if (geracao === eventoDetalheConsultaSeq.current && eventoDetalheIdRef.current === eventoId && buscaAtual === buscaConviteSeq.current)
        setBuscandoConviteExterno(false)
    }
  }

  const incluirParticipanteExterno = async () => {
    if (!eventoDetalhe || !eventoDetalhe.ativo || !listaParticipantesCarregada || !membroConviteId || salvandoConviteExterno) return
    const eventoId = eventoDetalhe.id
    const geracaoDetalhe = eventoDetalheConsultaSeq.current
    const aindaNoMesmoEvento = () =>
      geracaoDetalhe === eventoDetalheConsultaSeq.current && eventoDetalheIdRef.current === eventoId
    setSalvandoConviteExterno(true)
    setErroConviteExterno(null)
    try {
      const novo = await postWithAuth<ParticipanteExterno>(
        `/eventos/${eventoId}/participantes-externos`,
        { membroId: membroConviteId, tipo: tipoConviteExterno },
      )
      if (!aindaNoMesmoEvento()) return
      setParticipantesExternos(atuais => [...atuais, novo])
      setMembroConviteId('')
    } catch (err: any) {
      if (aindaNoMesmoEvento()) setErroConviteExterno(err.message || 'Não foi possível incluir o participante.')
    } finally {
      if (aindaNoMesmoEvento()) setSalvandoConviteExterno(false)
    }
  }

  const fecharDetalheEvento = () => {
    eventoDetalheConsultaSeq.current += 1
    buscaConviteSeq.current += 1
    eventoDetalheIdRef.current = null
    setBuscaConviteExecutada(false)
    setEventoDetalhe(null)
    setFuncoesConvocadasDetalhe([])
  }

  const abrirFormEditar = async (id: string, serieId: string | null) => {
    setPaBloqueadoPorConvocacao(false)
    setPaOriginalEditado(null)
    setSetorOriginalEditado(null)
    const consultaAtual = ++eventoFormConsultaSeq.current
    setEventoEditandoId(id)
    setEventoEditandoSerieId(serieId)
    setCarregandoDetalhes(true)
    setErrosForm({})
    setErro(null)
    setFormOpen(true)
    setEscolhaSerieAberto(null)

    try {
      const item = await fetchWithAuth<Evento>(`/eventos/${id}`)
      if (consultaAtual !== eventoFormConsultaSeq.current) return

      // A listagem padrão traz apenas espaços ativos. Ao editar um evento
      // histórico, preserve o espaço inativo já vinculado sem torná-lo
      // disponível para novas atribuições.
      if (item.espacoId && item.localId && !espacos.some(espaco => espaco.id === item.espacoId)) {
        const espacosDoLocal = await fetchWithAuth<EspacoLocal[]>(`/espacos-locais?localId=${item.localId}`)
        if (consultaAtual !== eventoFormConsultaSeq.current) return

        const espacoAtual = (espacosDoLocal || []).find(espaco => espaco.id === item.espacoId)
        if (espacoAtual) {
          setEspacos(prev => prev.some(espaco => espaco.id === espacoAtual.id) ? prev : [...prev, espacoAtual])
        }
      }

      if (consultaAtual !== eventoFormConsultaSeq.current) return
      setPaBloqueadoPorConvocacao(item.podeGerenciar === true && item.possuiConvocacaoPublicada === true && !!item.setorId)
      setPaOriginalEditado(item.pontoAtendimentoId ?? null)
      setSetorOriginalEditado(item.setorId ?? null)

      let tipo: any = ''
      if (item.abrangencia === 'NACIONAL') tipo = 'nacional'
      else if (item.abrangencia === 'INTERNACIONAL') tipo = 'internacional'
      else if (item.regionalId) tipo = 'regional'
      else if (item.administracaoId) tipo = 'administracao'
      else if (item.setorId) tipo = 'setor'
      else if (item.casaId) tipo = 'casa'
      else if (item.grupoTrabalhoId) tipo = 'grupoTrabalho'
      
      setTipoEscopo(tipo)
      setCasaSetorFiltro(tipo === 'casa' ? (casas.find(casa => casa.id === item.casaId)?.setorId ?? '') : '')
      setFormData({
        pessoal: item.pessoal ?? false,
        titulo: item.titulo || '',
        descricao: item.descricao || '',
        pauta: item.pauta || '',
        modalidade: item.modalidade,
        inicioEm: formatDatetimeLocal(item.inicioEm),
        fimEm: formatDatetimeLocal(item.fimEm),
        localId: item.localId || '',
        espacoId: item.espacoId || '',
        urlOnline: item.urlOnline || '',
        organizadorMembroId: item.organizadorMembroId || '',
        abrangencia: item.abrangencia || 'TERRITORIAL',
        destinoUf: item.destinoUf || '',
        destinoPaisCodigo: item.destinoPaisCodigo || '',
        destinoCidadeLocal: item.destinoCidadeLocal || '',
        regionalId: item.regionalId || '',
        administracaoId: item.administracaoId || '',
        setorId: item.setorId || '',
        pontoAtendimentoId: item.pontoAtendimentoId ?? null,
        tipoReuniaoId: item.tipoReuniaoId ?? null,
        grupoEquivalenciaId: item.grupoEquivalenciaId ?? null,
        casaId: item.casaId || '',
        grupoTrabalhoId: item.grupoTrabalhoId || '',
        observacoes: item.observacoes || '',
        ativo: item.ativo ?? true,
      })
    } catch (err: any) {
      if (consultaAtual !== eventoFormConsultaSeq.current) return
      setErro(err.message || 'Erro ao carregar evento.')
      setFormOpen(false)
    } finally {
      if (consultaAtual === eventoFormConsultaSeq.current) {
        setCarregandoDetalhes(false)
      }
    }
  }

  const abrirFormEditarThisAndFuture = async (evento: Evento) => {
    if (!evento.serieRecorrenciaId) return;
    setPaBloqueadoPorConvocacao(false)
    setPaOriginalEditado(null)
    setSetorOriginalEditado(null)
    setEventoEditandoId(evento.id)
    setEventoEditandoSerieId(evento.serieRecorrenciaId)
    setCarregandoDetalhes(true)
    setErro(null)
    
    try {
      const serie = await fetchWithAuth<SerieResponse>(`/series-recorrencia/${evento.serieRecorrenciaId}`)
      setSerieOriginal(serie)
      
      let tipo: TipoEscopo = ''
      if (serie.regionalId) tipo = 'regional'
      else if (serie.administracaoId) tipo = 'administracao'
      else if (serie.setorId) tipo = 'setor'
      else if (serie.casaId) tipo = 'casa'
      else if (serie.grupoTrabalhoId) tipo = 'grupoTrabalho'
      
      setSerieInitialTipoEscopo(tipo)
      setSerieInitialData({
        titulo: serie.titulo || '',
        descricao: serie.descricao || '',
        pauta: serie.pauta || '',
        modalidade: serie.modalidade,
        dataInicio: serie.dataInicio || '',
        dataFim: serie.dataFim || '',
        horarioInicio: serie.horarioInicio || '',
        horarioFim: serie.horarioFim || '',
        frequencia: serie.frequencia,
        intervalo: 1,
        diaSemana: serie.diaSemana,
        diaMes: serie.diaMes,
        posicaoSemanaMes: serie.posicaoSemanaMes,
        localId: serie.localId || '',
        espacoId: serie.espacoId || '',
        urlOnline: serie.urlOnline || '',
        organizadorMembroId: serie.organizadorMembroId || '',
        regionalId: serie.regionalId || '',
        administracaoId: serie.administracaoId || '',
        setorId: serie.setorId || '',
        casaId: serie.casaId || '',
        grupoTrabalhoId: serie.grupoTrabalhoId || '',
        observacoes: serie.observacoes || '',
        ativo: serie.ativo ?? true,
      })
      setSerieFormOpen(true)
    } catch (err: unknown) {
      if (err instanceof ApiError && err.body?.error) {
        setErro(typeof err.body.error === 'string' ? err.body.error : 'Dados inválidos')
      } else if (err instanceof Error) {
        setErro(err.message || 'Erro ao carregar série.')
      } else {
        setErro('Erro ao carregar série.')
      }
    } finally {
      setCarregandoDetalhes(false)
    }
  }

  const handleSerieSubmit = async (data: SerieCreateInput) => {
    setConfirmacaoFutureAberto(data)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (envioEventoEmAndamento.current) return
    if (eventoEditandoId && paBloqueadoPorConvocacao &&
      ((formData.pontoAtendimentoId ?? null) !== paOriginalEditado || (formData.setorId ?? null) !== setorOriginalEditado || tipoEscopo !== 'setor')) {
      setErro('O Ponto de Atendimento e o Setor não podem ser alterados após a publicação da convocação. Para outro Ponto, siga o procedimento institucional de cancelamento e nova reunião.')
      return
    }
    setErrosForm({})

    // O calendário mobile permite preencher a data e o horário em qualquer ordem.
    // Bloquear valores parciais antes de convertê-los em UTC e validar a duração.
    const errosDatas: Record<string, string> = {}
    for (const campo of ['inicioEm', 'fimEm'] as const) {
      const [data, hora] = (formData[campo] || '').split('T')
      if (!/^\d{4}-\d{2}-\d{2}$/.test(data || '')) {
        errosDatas[campo] = 'Selecione a data.'
      } else if (!/^\d{2}:\d{2}$/.test(hora || '')) {
        errosDatas[campo] = 'Selecione o horário.'
      }
    }
    if (Object.keys(errosDatas).length > 0) {
      setErrosForm(errosDatas)
      return
    }

    const payload = {
      ...formData,
      descricao: formData.descricao || null,
      pauta: formData.pauta || null,
      localId: formData.localId || null,
      espacoId: formData.espacoId || null,
      urlOnline: formData.urlOnline || null,
      organizadorMembroId: formData.pessoal && !eventoEditandoId ? null : (eventoEditandoId ? formData.organizadorMembroId : identidade?.id) || null,
      abrangencia: formData.abrangencia || 'TERRITORIAL',
      destinoUf: formData.destinoUf || null,
      destinoPaisCodigo: formData.destinoPaisCodigo || null,
      destinoCidadeLocal: formData.destinoCidadeLocal || null,
      regionalId: formData.regionalId || null,
      administracaoId: formData.administracaoId || null,
      setorId: formData.setorId || null,
      casaId: formData.casaId || null,
      grupoTrabalhoId: formData.grupoTrabalhoId || null,
      pontoAtendimentoId: tipoEscopo === 'setor' ? formData.pontoAtendimentoId || null : null,
      tipoReuniaoId: formData.pessoal ? null : formData.tipoReuniaoId || null,
      grupoEquivalenciaId: podeVisualizarGruposAlternativos && tipoEscopo === 'setor' && formData.pontoAtendimentoId && formData.tipoReuniaoId ? formData.grupoEquivalenciaId || null : null,
      observacoes: formData.observacoes || null,
      inicioEm: parseDatetimeLocal(formData.inicioEm as string),
      fimEm: parseDatetimeLocal(formData.fimEm as string),
    }

    // O campo oculto não pode apagar um agrupamento existente em eventos editados.
    const payloadValidacao = podeVisualizarGruposAlternativos
      ? payload
      : Object.fromEntries(Object.entries(payload).filter(([campo]) => campo !== 'grupoEquivalenciaId'))

    try {
      const parsed = eventoEditandoId 
        ? EventoUpdate.safeParse(payloadValidacao) 
        : EventoCreate.safeParse(payloadValidacao)

      if (!parsed.success) {
        const errors: any = {}
        parsed.error.issues.forEach((e: any) => {
          if (e.path[0]) {
            errors[e.path[0].toString()] = e.message
          }
        })
        setErrosForm(errors)
        return
      }

      envioEventoEmAndamento.current = true
      setSalvando(true)

      // Ensure that for PATCH, fields that are not relevant (like localId for ONLINE) are explicitly null
      if (eventoEditandoSerieId) {
        setConfirmacaoThisAberto({
          ...parsed.data,
          localId: parsed.data.modalidade === 'ONLINE' ? null : parsed.data.localId,
          espacoId: parsed.data.modalidade === 'ONLINE' ? null : parsed.data.espacoId,
          urlOnline: parsed.data.modalidade === 'PRESENCIAL' ? null : parsed.data.urlOnline,
        })
        return
      }

      if (eventoEditandoId) {
        const updatePayload = {
          ...parsed.data,
          localId: parsed.data.modalidade === 'ONLINE' ? null : parsed.data.localId,
          espacoId: parsed.data.modalidade === 'ONLINE' ? null : parsed.data.espacoId,
          urlOnline: parsed.data.modalidade === 'PRESENCIAL' ? null : parsed.data.urlOnline,
        }
        await patchWithAuth(`/eventos/${eventoEditandoId}`, updatePayload)
      } else {
        const criado = await postWithAuth<Evento>('/eventos', parsed.data)
        fecharFormularioEvento()
        if (criado.pessoal && onEventoPessoalCriado) {
          onEventoPessoalCriado()
          return
        }
        if (!criado.pessoal && (criado.abrangencia === 'NACIONAL' || criado.abrangencia === 'INTERNACIONAL')) {
          void carregarDados()
          void abrirDetalheEvento(criado)
          return
        }
        if (onEventoCriado && !criado.pessoal) {
          onEventoCriado(criado.id)
          return
        }
      }

      fecharFormularioEvento()
      await carregarDados()
    } catch (err: any) {
      if (err instanceof ApiError && err.body?.error) {
        setErro(typeof err.body.error === 'string' ? err.body.error : 'Dados inválidos')
      } else {
        setErro(err.message || 'Erro ao salvar evento.')
      }
    } finally {
      envioEventoEmAndamento.current = false
      setSalvando(false)
    }
  }

  const formatarCepRapido = (valor: string) => {
    const digitos = valor.replace(/\D/g, '').slice(0, 8)
    return digitos.length > 5 ? `${digitos.slice(0, 5)}-${digitos.slice(5)}` : digitos
  }

  const buscarCepRapido = async (cepInformado: string) => {
    const cep = cepInformado.replace(/\D/g, '')
    if (cep.length !== 8) return

    cepRapidoAbortControllerRef.current?.abort()
    const controller = new AbortController()
    cepRapidoAbortControllerRef.current = controller
    const seq = ++cepRapidoConsultaSeq.current
    const timeout = window.setTimeout(() => controller.abort(), 8000)

    setConsultandoCepRapido(true)
    setCepRapidoMensagem(null)
    setCepRapidoErro(false)

    try {
      const response = await fetch(`https://viacep.com.br/ws/${cep}/json/`, { signal: controller.signal })
      if (!response.ok) throw new Error('Falha ao consultar CEP')

      const data = await response.json() as {
        cep?: string
        logradouro?: string
        bairro?: string
        localidade?: string
        uf?: string
        erro?: boolean
      }
      if (seq !== cepRapidoConsultaSeq.current) return

      if (data.erro) {
        setCepRapidoMensagem('CEP não encontrado. Preencha o endereço manualmente.')
        setCepRapidoErro(true)
        return
      }

      setLocalRapido(atual => ({
        ...atual,
        cep: data.cep || formatarCepRapido(cep),
        endereco: data.logradouro || atual.endereco,
        bairro: data.bairro || atual.bairro,
        cidade: data.localidade || atual.cidade,
        uf: (data.uf || atual.uf).toUpperCase(),
      }))
      setCepRapidoMensagem('Endereço preenchido automaticamente pelo CEP.')
    } catch {
      if (seq !== cepRapidoConsultaSeq.current) return
      setCepRapidoMensagem('Consulta de CEP encerrada. Você pode preencher o endereço manualmente.')
      setCepRapidoErro(false)
    } finally {
      window.clearTimeout(timeout)
      if (cepRapidoAbortControllerRef.current === controller) {
        cepRapidoAbortControllerRef.current = null
      }
      if (seq === cepRapidoConsultaSeq.current) {
        setConsultandoCepRapido(false)
      }
    }
  }

  const handleCepRapidoChange = (valor: string) => {
    const cepFormatado = formatarCepRapido(valor)
    setLocalRapido(atual => ({ ...atual, cep: cepFormatado }))
    setCepRapidoMensagem(null)
    setCepRapidoErro(false)

    if (cepFormatado.replace(/\D/g, '').length === 8) {
      void buscarCepRapido(cepFormatado)
    } else {
      cepRapidoAbortControllerRef.current?.abort()
      cepRapidoAbortControllerRef.current = null
      cepRapidoConsultaSeq.current += 1
      setConsultandoCepRapido(false)
    }
  }

  const cancelarConsultaCepRapido = () => {
    cepRapidoAbortControllerRef.current?.abort()
    cepRapidoAbortControllerRef.current = null
    cepRapidoConsultaSeq.current += 1
    setConsultandoCepRapido(false)
    setCepRapidoMensagem('Consulta de CEP cancelada. Preencha o endereço manualmente.')
    setCepRapidoErro(false)
  }

  const fecharLocalRapido = () => {
    cepRapidoAbortControllerRef.current?.abort()
    cepRapidoAbortControllerRef.current = null
    cepRapidoConsultaSeq.current += 1
    setConsultandoCepRapido(false)
    setCepRapidoMensagem(null)
    setCepRapidoErro(false)
    setLocalRapidoOpen(false)
  }

  const salvarLocalRapido = async (e: React.FormEvent) => {
    e.preventDefault()
    if (consultandoCepRapido) {
      setCepRapidoMensagem('Aguarde a consulta do CEP terminar antes de criar o local.')
      return
    }
    if (!formData.pessoal && (!tipoEscopo || !(tipoEscopo === 'regional' ? formData.regionalId : tipoEscopo === 'administracao' ? formData.administracaoId : tipoEscopo === 'setor' ? formData.setorId : tipoEscopo === 'casa' ? formData.casaId : tipoEscopo === 'grupoTrabalho' ? formData.grupoTrabalhoId : null))) {
      setLocalRapidoErro('Selecione o escopo territorial da reunião antes de cadastrar o local.')
      return
    }
    const parsed = LocalCreate.safeParse({
      nome: localRapido.nome,
      endereco: localRapido.endereco,
      numero: localRapido.numero,
      bairro: localRapido.bairro || null,
      cidade: localRapido.cidade,
      uf: localRapido.uf,
      cep: localRapido.cep || null,
      complemento: null,
      referencia: null,
      latitude: null,
      longitude: null,
      urlMaps: null,
      urlWaze: null,
      ativo: true,
    })
    if (!parsed.success) {
      setLocalRapidoErro(parsed.error.issues[0]?.message || 'Dados inválidos')
      return
    }

    setSalvandoLocalRapido(true)
    setLocalRapidoErro(null)
    try {
      const escopoTipoOriginal = tipoEscopo === 'grupoTrabalho' ? 'GRUPO_TRABALHO' : tipoEscopo.toUpperCase()
      const escopoIdOriginal = tipoEscopo === 'regional' ? formData.regionalId : tipoEscopo === 'administracao' ? formData.administracaoId : tipoEscopo === 'setor' ? formData.setorId : tipoEscopo === 'casa' ? formData.casaId : tipoEscopo === 'grupoTrabalho' ? formData.grupoTrabalhoId : null
      let escopoTipoCadastro = escopoTipoOriginal
      let escopoIdCadastro = escopoIdOriginal
      if (!formData.pessoal && tipoEscopo === 'casa') {
        const setorCasa = casas.find(item => item.id === formData.casaId)?.setorId
        if (setorCasa) {
          const autorizados = await fetchWithAuth<{ escopos: Array<{ escopoTipo: string; escopoId: string }> }>('/locais/escopos-autorizados')
          if (!autorizados.escopos.some(item => item.escopoTipo === 'CASA' && item.escopoId === formData.casaId) &&
              autorizados.escopos.some(item => item.escopoTipo === 'SETOR' && item.escopoId === setorCasa)) {
            escopoTipoCadastro = 'SETOR'
            escopoIdCadastro = setorCasa
          }
        }
      }
      const criado = await postWithAuth<Local>(formData.pessoal ? '/locais/particulares' : '/locais', formData.pessoal ? parsed.data : { ...parsed.data, escopoTipo: escopoTipoCadastro, escopoId: escopoIdCadastro })
      setLocais(atuais => [...atuais.filter(item => item.id !== criado.id), criado]
        .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')))
      setFormData(atual => ({ ...atual, localId: criado.id, espacoId: '' }))
      fecharLocalRapido()
      setLocalRapido({ nome: '', endereco: '', numero: '', bairro: '', cidade: 'São Paulo', uf: 'SP', cep: '' })
    } catch (err: unknown) {
      setLocalRapidoErro(err instanceof Error ? err.message : 'Erro ao criar local')
    } finally {
      setSalvandoLocalRapido(false)
    }
  }

  const salvarEspacoRapido = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!formData.localId) return
    const parsed = EspacoLocalCreate.safeParse({
      localId: formData.localId,
      nome: espacoRapidoNome,
      descricao: null,
      capacidade: null,
      ativo: true,
    })
    if (!parsed.success) {
      setEspacoRapidoErro(parsed.error.issues[0]?.message || 'Dados inválidos')
      return
    }

    setSalvandoEspacoRapido(true)
    setEspacoRapidoErro(null)
    try {
      const localSelecionado = locais.find(local => local.id === formData.localId)
      if (formData.pessoal && !localSelecionado?.proprietarioMembroId) {
        setEspacoRapidoErro('Espaços em locais institucionais devem ser cadastrados por um administrador autorizado.')
        return
      }
      const criado = await postWithAuth<EspacoLocal>(localSelecionado?.proprietarioMembroId ? '/espacos-locais/particulares' : '/espacos-locais', parsed.data)
      setEspacos(atuais => [...atuais.filter(item => item.id !== criado.id), criado]
        .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')))
      setFormData(atual => ({ ...atual, espacoId: criado.id }))
      setEspacoRapidoOpen(false)
      setEspacoRapidoNome('')
    } catch (err: unknown) {
      setEspacoRapidoErro(err instanceof Error ? err.message : 'Erro ao criar espaço')
    } finally {
      setSalvandoEspacoRapido(false)
    }
  }

  const handleCancelarEvento = async (item: Evento, _origem: 'lista' | 'detalhe' = 'lista') => {
    const dataExibida = new Date(item.inicioEm).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })
    const confirmou = window.confirm(
      `Cancelar o evento "${item.titulo}" de ${dataExibida}? Confirme a data antes de cancelar. Se houver convocação em rascunho, as funções serão removidas e a convocação também será cancelada.`
    )
    if (!confirmou) return

    setErro(null)
    setErroCancelamento(null)

    try {
      await postWithAuth(`/eventos/${item.id}/cancelar`, { expectedInicioEm: item.inicioEm })
      setEventos(atuais => atuais.filter(evento => evento.id !== item.id))
      if (eventoDetalheIdRef.current === item.id) {
        fecharDetalheEvento()
      }
    } catch (err: unknown) {
      const mensagem =
        err instanceof ApiError && err.body?.error
          ? (typeof err.body.error === 'string' ? err.body.error : 'Não foi possível cancelar o evento.')
          : err instanceof Error
            ? (err.message || 'Não foi possível cancelar o evento.')
            : 'Não foi possível cancelar o evento.'
      setErroCancelamento(mensagem)
      // O servidor rejeitou um cartão desatualizado: recarregar antes de
      // qualquer nova tentativa, preservando a mensagem para o operador.
      if (err instanceof ApiError &&
        (err.body?.code === 'EVENTO_DATA_DESATUALIZADA' ||
         err.body?.code === 'EVENTO_DATA_ESPERADA_OBRIGATORIA')) {
        // A lista e o modal mantêm estados independentes. Fechar o detalhe
        // obsoleto impede uma nova tentativa com a data anterior enquanto
        // recarregamos os dados persistidos. O alerta permanece na listagem.
        if (eventoDetalheIdRef.current === item.id) fecharDetalheEvento()
        void carregarDados().catch(() => undefined)
      }
    }
  }

  const handleReativarEvento = async (item: Evento) => {
    if (!window.confirm(`Reativar o evento "${item.titulo}"? A convocação cancelada, se houver, não será reaberta automaticamente.`)) return
    setErro(null)
    setErroCancelamento(null)
    try {
      const atualizado = await patchWithAuth<Evento>(`/eventos/${item.id}`, { ativo: true })
      setEventos(atuais => atuais.map(evento => evento.id === item.id ? { ...evento, ...atualizado, ativo: true } : evento))
      if (eventoDetalheIdRef.current === item.id) {
        setEventoDetalhe(atual => atual?.id === item.id ? { ...atual, ...atualizado, ativo: true } : atual)
      }
    } catch (err: unknown) {
      const mensagem = err instanceof ApiError && err.body?.error
        ? (typeof err.body.error === 'string' ? err.body.error : 'Não foi possível reativar o evento.')
        : err instanceof Error ? (err.message || 'Não foi possível reativar o evento.') : 'Não foi possível reativar o evento.'
      setErroCancelamento(mensagem)
    }
  }

  const confirmarEditarThis = async () => {
    if (!eventoEditandoId || !eventoEditandoSerieId || !confirmacaoThisAberto) return
    setSalvando(true)
    setErro(null)
    try {
      const updatePayload = {
        updateMode: 'THIS',
        fromEventId: eventoEditandoId,
        changes: confirmacaoThisAberto
      }
      await patchWithAuth(`/series-recorrencia/${eventoEditandoSerieId}`, updatePayload)
      setConfirmacaoThisAberto(null)
      setFormOpen(false)
      carregarDados()
    } catch (err: unknown) {
      if (err instanceof ApiError && err.body?.error) {
        setErro(typeof err.body.error === 'string' ? err.body.error : 'Dados inválidos')
      } else if (err instanceof Error) {
        setErro(err.message || 'Erro ao salvar evento.')
      } else {
        setErro('Erro ao salvar evento.')
      }
      setConfirmacaoThisAberto(null)
    } finally {
      setSalvando(false)
    }
  }

  const confirmarEditarThisAndFuture = async () => {
    if (!eventoEditandoId || !eventoEditandoSerieId || !confirmacaoFutureAberto) return
    setSalvando(true)
    setErro(null)
    try {
      const normalizar = (valor: unknown) => valor === '' || valor === undefined ? null : valor
      const baseline = serieOriginal ?? serieInitialData
      const changes = Object.fromEntries(
        Object.entries(confirmacaoFutureAberto).filter(([campo, valor]) => {
          // O contrato atual não permite editar intervalo (SerieCreate usa literal 1).
          // Em séries legadas, nunca transformar esse valor técnico em delta estrutural.
          if (campo === 'intervalo') return false
          return normalizar(valor) !== normalizar((baseline as Record<string, unknown>)[campo])
        })
      ) as Partial<SerieCreateInput>

      if (Object.keys(changes).length === 0) {
        setConfirmacaoFutureAberto(null)
        setSerieFormOpen(false)
        return
      }

      const updatePayload = {
        updateMode: 'THIS_AND_FUTURE',
        fromEventId: eventoEditandoId,
        changes
      }
      await patchWithAuth(`/series-recorrencia/${eventoEditandoSerieId}`, updatePayload)
      setConfirmacaoFutureAberto(null)
      setSerieFormOpen(false)
      carregarDados()
    } catch (err: unknown) {
      if (err instanceof ApiError && err.body?.error) {
        setErro(typeof err.body.error === 'string' ? err.body.error : 'Dados inválidos')
      } else if (err instanceof Error) {
        setErro(err.message || 'Erro ao salvar série.')
      } else {
        setErro('Erro ao salvar série.')
      }
      setConfirmacaoFutureAberto(null)
    } finally {
      setSalvando(false)
    }
  }

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-6">
      {erroCancelamento && !formOpen && !eventoDetalhe && (
        <div
          role="alert"
          aria-live="assertive"
          className="fixed left-4 right-4 top-4 z-[100] mx-auto max-w-3xl rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-800 shadow-xl"
        >
          <div className="flex items-start justify-between gap-4">
            <span>{erroCancelamento}</span>
            <button
              type="button"
              onClick={() => setErroCancelamento(null)}
              className="shrink-0 rounded px-2 py-1 font-semibold text-red-800 hover:bg-red-100"
              aria-label="Fechar erro de cancelamento"
            >
              Fechar
            </button>
          </div>
        </div>
      )}
      <div className="bg-brand-900 text-white p-6 rounded-2xl shadow-lg flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h2 className="text-2xl font-bold">Gestão de Eventos</h2>
          <p className="text-brand-200 text-sm mt-1">Administração de eventos da agenda</p>
        </div>
        <button
          onClick={abrirFormCriar}
          className="px-5 py-2.5 bg-white text-brand-900 font-semibold rounded-lg text-sm hover:bg-brand-50 transition-colors shadow-sm whitespace-nowrap"
        >
          + Novo Evento
        </button>
      </div>

      {!formOpen && !eventoDetalhe && <div className="space-y-3">
        <button type="button" aria-expanded={importacaoAberta} aria-controls="painel-importacao-agenda"
          className="rounded-lg border border-brand-900 text-brand-900 px-4 py-2 text-sm font-semibold"
          onClick={() => setImportacaoAberta(v => !v)}>
          {importacaoAberta ? 'Fechar pré-validação' : 'Importar Agenda 2027 (prévia)'}
        </button>
        <div id="painel-importacao-agenda" hidden={!importacaoAberta}>
          {importacaoAberta && <ImportacaoAgenda2027 />}
        </div>
      </div>}

      {!formOpen && !eventoDetalhe && <div className="flex flex-wrap gap-4 rounded-xl border border-slate-200 bg-white p-4">
        {(filtros.master || filtros.filtrarEscopo) && <>
          <label className="flex flex-col gap-1 text-sm text-slate-700 min-w-0 w-full sm:w-auto">Abrangência
            <select aria-label="Filtrar por tipo de escopo" value={tipoEscopoFiltro} onChange={e => alterarTipoEscopo(e.target.value)} className="min-w-0 w-full sm:max-w-64 rounded-lg border border-slate-300 p-2">
              <option value="">Todos os escopos autorizados</option>
              <option value="regionalId">Regional</option>
              <option value="administracaoId">Administração</option>
              <option value="setorId">Setor</option>
              <option value="casaId">Casa de Oração</option>
              <option value="grupoTrabalhoId">Grupo de Trabalho</option>
              <option value="NACIONAL">Nacional</option>
              <option value="INTERNACIONAL">Internacional</option>
            </select>
          </label>
          {['regionalId', 'administracaoId', 'setorId', 'casaId', 'grupoTrabalhoId'].includes(tipoEscopoFiltro) && <label className="flex flex-col gap-1 text-sm text-slate-700 min-w-0 w-full sm:w-auto">Regional
            <select aria-label="Filtrar por Regional" value={regionalFiltroId} onChange={e => selecionarRegionalFiltro(e.target.value)} className="min-w-0 w-full sm:max-w-64 rounded-lg border border-slate-300 p-2">
              <option value="">Todas as regionais</option>
              {regionais.map(item => <option key={item.id} value={item.id}>{item.nome}</option>)}
            </select>
          </label>}
          {['administracaoId', 'setorId', 'casaId'].includes(tipoEscopoFiltro) && <label className="flex flex-col gap-1 text-sm text-slate-700 min-w-0 w-full sm:w-auto">Administração
            <select aria-label="Filtrar por Administração" value={administracaoFiltroId} onChange={e => selecionarAdministracaoFiltro(e.target.value)} className="min-w-0 w-full sm:max-w-64 rounded-lg border border-slate-300 p-2">
              <option value="">Todas as administrações</option>
              {administracoesEscopo.map(item => <option key={item.id} value={item.id}>{item.nome}</option>)}
            </select>
          </label>}
          {['setorId', 'casaId'].includes(tipoEscopoFiltro) && <label className="flex flex-col gap-1 text-sm text-slate-700 min-w-0 w-full sm:w-auto">Setor
            <select aria-label="Filtrar por Setor" value={setorFiltroId} onChange={e => selecionarSetorFiltro(e.target.value)} className="min-w-0 w-full sm:max-w-64 rounded-lg border border-slate-300 p-2">
              <option value="">Todos os setores</option>
              {setoresEscopo.map(item => <option key={item.id} value={item.id}>{item.nome}</option>)}
            </select>
          </label>}
          {tipoEscopoFiltro === 'casaId' && <label className="flex flex-col gap-1 text-sm text-slate-700 min-w-0 w-full sm:w-auto">Casa de Oração
            <select aria-label="Filtrar por Casa de Oração" value={escopoFiltro.startsWith('casaId:') ? escopoFiltro.slice(7) : ''} onChange={e => setEscopoFiltro(e.target.value ? `casaId:${e.target.value}` : setorFiltroId ? `setorId:${setorFiltroId}` : administracaoFiltroId ? `administracaoId:${administracaoFiltroId}` : regionalFiltroId ? `regionalId:${regionalFiltroId}` : '')} className="min-w-0 w-full sm:max-w-64 rounded-lg border border-slate-300 p-2">
              <option value="">Todas as casas</option>
              {casasEscopo.map(item => <option key={item.id} value={item.id}>{item.nome}</option>)}
            </select>
          </label>}
          {tipoEscopoFiltro === 'grupoTrabalhoId' && <label className="flex flex-col gap-1 text-sm text-slate-700 min-w-0 w-full sm:w-auto">Grupo de Trabalho
            <select aria-label="Filtrar por Grupo de Trabalho" value={escopoFiltro.startsWith('grupoTrabalhoId:') ? escopoFiltro.slice(16) : ''} onChange={e => setEscopoFiltro(e.target.value ? `grupoTrabalhoId:${e.target.value}` : regionalFiltroId ? `regionalId:${regionalFiltroId}` : '')} className="min-w-0 w-full sm:max-w-64 rounded-lg border border-slate-300 p-2">
              <option value="">Todos os grupos</option>
              {gruposEscopo.map(item => <option key={item.id} value={item.id}>{item.nome}</option>)}
            </select>
          </label>}
        </>}
        {filtros.master && <label className="flex flex-col gap-1 text-sm text-slate-700">Pessoa
          <select aria-label="Filtrar por pessoa" value={pessoaFiltro} onChange={e => void selecionarPessoa(e.target.value)} className="rounded-lg border border-slate-300 p-2">
            <option value="">Todas as pessoas</option>
            {filtros.pessoas.map(item => <option key={item.id} value={item.id}>{item.nome}</option>)}
          </select>
        </label>}
        <label className="flex flex-col gap-1 text-sm text-slate-700">Status
          <select
            aria-label="Filtrar por status do evento"
            value={statusEventoFiltro}
            onChange={e => setStatusEventoFiltro(e.target.value as 'ATIVOS' | 'CANCELADOS' | 'TODOS')}
            className="rounded-lg border border-slate-300 p-2"
          >
            <option value="ATIVOS">Ativos</option>
            <option value="CANCELADOS">Cancelados</option>
            <option value="TODOS">Todos</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm text-slate-700">Período
          <select aria-label="Filtrar eventos por período" value={periodoFiltro} onChange={e => setPeriodoFiltro(e.target.value as typeof periodoFiltro)} className="rounded-lg border border-slate-300 p-2">
            <option value="FUTUROS">Futuros e em andamento</option>
            <option value="PASSADOS">Passados</option>
            <option value="TODOS">Todos os períodos</option>
          </select>
        </label>
        <p className="self-end py-2 text-sm text-slate-500">{eventosFiltrados.length} evento(s)</p>
      </div>}

      {erro && !formOpen && (
        <div className="p-4 bg-red-50 border border-red-200 text-red-700 rounded-xl text-sm animate-in fade-in">
          {erro}
        </div>
      )}

      {acessoPortariaUrl && !formOpen && (() => {
        const matrix = generateQrMatrix(acessoPortariaUrl)
        const quiet = 4
        const size = matrix.length + quiet * 2
        return (
          <div className="p-4 bg-brand-50 border border-brand-200 text-brand-900 rounded-xl text-sm">
            <p className="font-semibold">Acesso temporário de Portaria gerado</p>
            <p className="mt-1 text-xs">Envie o link ou mostre este QR Code ao voluntário. Ele não precisa estar cadastrado no sistema.</p>
            <div className="mt-4 flex flex-col sm:flex-row gap-4 items-center sm:items-start">
              <svg viewBox={`0 0 ${size} ${size}`} className="h-44 w-44 bg-white p-2 rounded-lg border" shapeRendering="crispEdges" role="img" aria-label="QR Code de acesso temporário da Portaria">
                <rect width={size} height={size} fill="#fff" />
                {matrix.map((row, r) => row.map((cell, col) => cell
                  ? <rect key={`${r}-${col}`} x={col + quiet} y={r + quiet} width="1" height="1" fill="#000" />
                  : null))}
              </svg>
              <div className="min-w-0 flex-1">
                <a href={acessoPortariaUrl} target="_blank" rel="noreferrer" className="block break-all font-mono text-xs underline">
                  {acessoPortariaUrl}
                </a>
                <button
                  type="button"
                  onClick={() => void navigator.clipboard.writeText(acessoPortariaUrl)}
                  className="mt-3 rounded-lg border border-brand-300 bg-white px-3 py-2 text-xs font-semibold text-brand-800"
                >
                  Copiar link
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      {loading && !formOpen && !eventoDetalhe ? (
        <div className="flex justify-center items-center py-12">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-brand-600"></div>
        </div>
      ) : eventosFiltrados.length === 0 ? (
        <div className="text-center py-16 bg-white rounded-xl border border-slate-200 shadow-sm">
          <p className="text-slate-500 mb-4">Nenhum evento encontrado neste filtro.</p>
          <button onClick={abrirFormCriar} className="text-brand-600 font-medium hover:text-brand-700">
            Cadastrar primeiro evento
          </button>
        </div>
      ) : (
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-slate-600 font-medium border-b border-slate-200">
                <tr>
                  <th className="px-6 py-4" aria-sort={ordenacaoEventos === 'titulo-asc' ? 'ascending' : ordenacaoEventos === 'titulo-desc' ? 'descending' : 'none'}>
                    <button type="button" onClick={() => alterarOrdenacaoEventos('titulo')} aria-label="Ordenar eventos por título" className="inline-flex items-center gap-1 hover:underline">
                      Título {ordenacaoEventos === 'titulo-asc' ? '↑' : ordenacaoEventos === 'titulo-desc' ? '↓' : '↕'}
                    </button>
                  </th>
                  <th className="px-6 py-4" aria-sort={ordenacaoEventos === 'inicio-asc' ? 'ascending' : ordenacaoEventos === 'inicio-desc' ? 'descending' : 'none'}>
                    <button type="button" onClick={() => alterarOrdenacaoEventos('inicio')} aria-label="Ordenar eventos por início" className="inline-flex items-center gap-1 hover:underline">
                      Início {ordenacaoEventos === 'inicio-asc' ? '↑' : ordenacaoEventos === 'inicio-desc' ? '↓' : '↕'}
                    </button>
                  </th>
                  <th className="px-6 py-4">Modalidade</th>
                  <th className="px-6 py-4 text-center">Status</th>
                  <th className="px-6 py-4 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {eventosOrdenados.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/50 transition-colors">
                    <td className="px-6 py-4 font-medium text-slate-900">
                      {item.titulo}{item.pessoal && <span className="ml-2 text-xs text-brand-700">Próprio</span>}
                      {(item.abrangencia === 'NACIONAL' || item.abrangencia === 'INTERNACIONAL') && (
                        <p className="mt-1 text-xs font-normal text-slate-600">
                          {item.abrangencia === 'NACIONAL'
                            ? [item.destinoCidadeLocal, item.destinoUf].filter(Boolean).join(' — ')
                            : [item.destinoCidadeLocal, PAISES_ISO.find(([codigo]) => codigo === item.destinoPaisCodigo)?.[1] || item.destinoPaisCodigo].filter(Boolean).join(' — ')}
                        </p>
                      )}
                    </td>
                    <td className="px-6 py-4 text-slate-600">
                      {new Date(item.inicioEm).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}
                    </td>
                    <td className="px-6 py-4 text-slate-600">{item.modalidade}</td>
                    <td className="px-6 py-4 text-center">
                      <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                        item.ativo ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-800'
                      }`}>
                        {item.ativo ? 'Ativo' : 'Inativo'}
                      </span>
                    </td>
                    <td className="px-4 sm:px-6 py-4">
                      <div className="flex flex-wrap items-center justify-end gap-2 sm:gap-3 min-w-[220px]">
                        <button
                          type="button"
                          onClick={() => void abrirDetalheEvento(item)}
                          className="inline-flex min-h-10 items-center rounded-lg px-3 py-2 text-brand-700 hover:bg-brand-50 hover:text-brand-900 font-medium"
                        >
                          Ver
                        </button>
                        {item.podeGerenciar !== false && !item.pessoal && <button
                          type="button"
                          onClick={() => void gerarAcessoPortaria(item.id)}
                          className="inline-flex min-h-10 items-center rounded-lg px-3 py-2 text-green-800 hover:bg-green-50 hover:text-green-950 font-medium"
                        >
                          Gerar acesso de Portaria
                        </button>}
                        {item.podeGerenciar !== false && <button
                          type="button"
                          onClick={() => handleClickEditar(item)}
                          className="inline-flex min-h-10 items-center rounded-lg px-3 py-2 text-amber-700 hover:bg-amber-50 hover:text-amber-900 font-medium"
                        >
                          Editar
                        </button>}
                        {item.ativo && item.podeGerenciar !== false && (
                          <button
                            type="button"
                            onClick={() => void handleCancelarEvento(item)}
                            className="inline-flex min-h-10 items-center rounded-lg px-3 py-2 text-red-700 hover:bg-red-50 hover:text-red-900 font-medium"
                          >
                            Cancelar Evento
                          </button>
                        )}
                        {!item.ativo && item.podeGerenciar !== false && new Date(item.fimEm).getTime() > Date.now() && (
                          <button
                            type="button"
                            onClick={() => void handleReativarEvento(item)}
                            className="inline-flex min-h-10 items-center rounded-lg px-3 py-2 text-emerald-700 hover:bg-emerald-50 hover:text-emerald-900 font-medium"
                          >
                            Reativar Evento
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Modal Formulário */}
      {formOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-in fade-in overflow-y-auto">
          <div role="dialog" aria-modal="true" aria-labelledby="modal-form-title" className="bg-white rounded-2xl shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden my-8">
            <AjudaContextual /><span data-screen-code={eventoEditandoId ? 'AGD-ADM-017' : 'AGD-ADM-016'} aria-label={`Código da subtela ${eventoEditandoId ? 'AGD-ADM-017' : 'AGD-ADM-016'}`} className="block text-right px-4 pt-2 text-[10px] font-medium tracking-wide text-slate-500">Tela {eventoEditandoId ? 'AGD-ADM-017' : 'AGD-ADM-016'}</span>
            <div className="px-6 py-4 border-b border-slate-100 flex justify-between items-center bg-slate-50">
              <h3 id="modal-form-title" className="text-lg font-semibold text-slate-900">
                {eventoEditandoId ? 'Editar Evento' : 'Novo Evento'}
              </h3>
              <button onClick={fecharFormularioEvento} className="text-slate-400 hover:text-slate-600">✕</button>
            </div>
            
            <form onSubmit={handleSubmit} noValidate className="p-6 overflow-y-auto space-y-6">
              {erroCancelamento && (
                <div role="alert" aria-live="assertive" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">
                  <div className="flex items-start justify-between gap-4">
                    <span>{erroCancelamento}</span>
                    <button type="button" onClick={() => setErroCancelamento(null)} className="shrink-0 font-semibold" aria-label="Fechar erro de cancelamento">
                      Fechar
                    </button>
                  </div>
                </div>
              )}
              {erro && (
                <div role="alert" className="p-3 rounded-lg border border-red-200 bg-red-50 text-sm text-red-700">
                  {erro}
                </div>
              )}
              {carregandoDetalhes ? (
                <div className="flex justify-center items-center h-32">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-brand-600"></div>
                </div>
              ) : (
                <>
                  {!formData.pessoal && <label className="block text-sm font-medium text-slate-700">Tipo de Reunião
                    <select value={formData.tipoReuniaoId || ''} onChange={e => setFormData({ ...formData, tipoReuniaoId: e.target.value || null })} className="mt-1 w-full rounded-lg border border-slate-300 bg-slate-50 p-2.5">
                      <option value="">Sem tipo padronizado</option>
                      {tiposReuniao.filter(t => t.ativo || t.id === formData.tipoReuniaoId).map(t => <option key={t.id} value={t.id}>{t.nome}{t.ativo ? '' : ' (inativo)'}</option>)}
                    </select>
                  </label>}
                  <div className="space-y-4">
                    <div>
                      <label htmlFor="titulo" className="block text-sm font-medium text-slate-700 mb-1">Título *</label>
                      <input
                        id="titulo"
                        type="text"
                        value={formData.titulo}
                        onChange={e => setFormData({ ...formData, titulo: e.target.value })}
                        className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                      />
                      {errosForm.titulo && <p role="alert" className="text-red-500 text-xs mt-1">{errosForm.titulo}</p>}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <div className="sm:hidden space-y-2 mb-3">
                          <label htmlFor="inicioEm-data-calendario" className="block text-sm font-medium text-slate-700">Dia inicial — calendário *</label>
                          <input
                            id="inicioEm-data-calendario"
                            type="date"
                            required
                            aria-invalid={!!errosForm.inicioEm}
                            aria-describedby={errosForm.inicioEm ? 'descricao-inicioEm-dia-semana erro-inicioEm' : 'descricao-inicioEm-dia-semana'}
                            aria-label="Dia inicial no calendário"
                            value={(formData.inicioEm || '').split('T')[0] || ''}
                            onChange={e => {
                              const horaAtual = (formData.inicioEm || '').split('T')[1] || ''
                              setFormData({ ...formData, inicioEm: e.target.value ? `${e.target.value}T${horaAtual}` : (horaAtual ? `T${horaAtual}` : '') })
                            }}
                            className="w-full min-w-0 p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                          />
                          <label htmlFor="inicioEm-hora-mobile" className="block text-sm font-medium text-slate-700">Hora inicial *</label>
                          <input
                            id="inicioEm-hora-mobile"
                            type="time"
                            required
                            aria-invalid={!!errosForm.inicioEm}
                            aria-describedby={errosForm.inicioEm ? 'descricao-inicioEm-dia-semana erro-inicioEm' : 'descricao-inicioEm-dia-semana'}
                            aria-label="Hora inicial"
                            value={(formData.inicioEm || '').split('T')[1] || ''}
                            onChange={e => {
                              const dataAtual = (formData.inicioEm || '').split('T')[0]
                              setFormData({ ...formData, inicioEm: dataAtual ? `${dataAtual}T${e.target.value}` : (e.target.value ? `T${e.target.value}` : '') })
                            }}
                            className="w-full min-w-0 p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                          />
                        </div>
                        <div className="hidden sm:block">
                        <label htmlFor="inicioEm" className="block text-sm font-medium text-slate-700 mb-1">Início *</label>
                        <input
                          id="inicioEm"
                          aria-describedby="descricao-inicioEm-dia-semana"
                          type="datetime-local"
                          value={formData.inicioEm}
                          onChange={e => setFormData({ ...formData, inicioEm: e.target.value })}
                          className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                        />
                        </div>
                        <p id="descricao-inicioEm-dia-semana" className="mt-1 text-sm font-medium text-brand-700" aria-live="polite" aria-atomic="true">{formatarDiaSemana(formData.inicioEm || '')}</p>
                        {errosForm.inicioEm && <p id="erro-inicioEm" role="alert" className="text-red-500 text-xs mt-1">{errosForm.inicioEm}</p>}
                      </div>
                      <div>
                        <div className="sm:hidden space-y-2 mb-3">
                          <label htmlFor="fimEm-data-calendario" className="block text-sm font-medium text-slate-700">Dia final — calendário *</label>
                          <input
                            id="fimEm-data-calendario"
                            type="date"
                            required
                            aria-invalid={!!errosForm.fimEm}
                            aria-describedby={errosForm.fimEm ? 'descricao-fimEm-dia-semana erro-fimEm' : 'descricao-fimEm-dia-semana'}
                            aria-label="Dia final no calendário"
                            value={(formData.fimEm || '').split('T')[0] || ''}
                            onChange={e => {
                              const horaAtual = (formData.fimEm || '').split('T')[1] || ''
                              setFormData({ ...formData, fimEm: e.target.value ? `${e.target.value}T${horaAtual}` : (horaAtual ? `T${horaAtual}` : '') })
                            }}
                            className="w-full min-w-0 p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                          />
                          <label htmlFor="fimEm-hora-mobile" className="block text-sm font-medium text-slate-700">Hora final *</label>
                          <input
                            id="fimEm-hora-mobile"
                            type="time"
                            required
                            aria-invalid={!!errosForm.fimEm}
                            aria-describedby={errosForm.fimEm ? 'descricao-fimEm-dia-semana erro-fimEm' : 'descricao-fimEm-dia-semana'}
                            aria-label="Hora final"
                            value={(formData.fimEm || '').split('T')[1] || ''}
                            onChange={e => {
                              const dataAtual = (formData.fimEm || '').split('T')[0]
                              setFormData({ ...formData, fimEm: dataAtual ? `${dataAtual}T${e.target.value}` : (e.target.value ? `T${e.target.value}` : '') })
                            }}
                            className="w-full min-w-0 p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                          />
                        </div>
                        <div className="hidden sm:block">
                        <label htmlFor="fimEm" className="block text-sm font-medium text-slate-700 mb-1">Fim *</label>
                        <input
                          id="fimEm"
                          aria-describedby="descricao-fimEm-dia-semana"
                          type="datetime-local"
                          value={formData.fimEm}
                          onChange={e => setFormData({ ...formData, fimEm: e.target.value })}
                          className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                        />
                        </div>
                        <p id="descricao-fimEm-dia-semana" className="mt-1 text-sm font-medium text-brand-700" aria-live="polite" aria-atomic="true">{formatarDiaSemana(formData.fimEm || '')}</p>
                        {errosForm.fimEm && <p id="erro-fimEm" role="alert" className="text-red-500 text-xs mt-1">{errosForm.fimEm}</p>}
                      </div>
                    </div>

                    <div className="border-t pt-4">
                      <h4 className="font-medium text-sm text-slate-900 mb-3">Escopo / Destino do Evento</h4>
                      
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label htmlFor="tipoEscopo" className="block text-xs font-medium text-slate-700 mb-1">Tipo de Escopo</label>
                          <select
                            id="tipoEscopo"
                            value={tipoEscopo}
                            disabled={(!!eventoEditandoId && !!formData.pessoal) || paBloqueadoPorConvocacao}
                            onChange={e => handleTipoEscopoChange(e.target.value as any)}
                            className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                          >
                            <option value="">Selecione...</option>
                            <option value="regional">Regional</option>
                            <option value="administracao">Administração</option>
                            <option value="setor">Setor</option>
                            <option value="casa">Casa de Oração</option>
                            <option value="grupoTrabalho">Grupo de Trabalho</option>
                            <option value="nacional">Nacional</option>
                            <option value="internacional">Internacional</option>
                          </select>
                        </div>
                        
                        <div>
                          {tipoEscopo === 'regional' && (
                            <>
                              <label htmlFor="regionalId" className="block text-xs font-medium text-slate-700 mb-1">Regional *</label>
                              <select
                                id="regionalId"
                                value={formData.regionalId || ''}
                                onChange={e => setFormData({ ...formData, regionalId: e.target.value })}
                                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                              >
                                <option value="">Selecione...</option>
                                {regionais.map(r => <option key={r.id} value={r.id}>{r.nome}</option>)}
                              </select>
                            </>
                          )}
                          {tipoEscopo === 'administracao' && (
                            <>
                              <label htmlFor="administracaoId" className="block text-xs font-medium text-slate-700 mb-1">Administração *</label>
                              <select
                                id="administracaoId"
                                value={formData.administracaoId || ''}
                                onChange={e => setFormData({ ...formData, administracaoId: e.target.value })}
                                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                              >
                                <option value="">Selecione...</option>
                                {administracoes.map(a => <option key={a.id} value={a.id}>{a.nome}</option>)}
                              </select>
                            </>
                          )}
                          {tipoEscopo === 'setor' && (
                            <>
                              <label htmlFor="setorId" className="block text-xs font-medium text-slate-700 mb-1">Setor *</label>
                              <select
                                id="setorId"
                                disabled={paBloqueadoPorConvocacao}
                                value={formData.setorId || ''}
                                onChange={e => setFormData({ ...formData, setorId: e.target.value, pontoAtendimentoId: null, grupoEquivalenciaId: null })}
                                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                              >
                                <option value="">Selecione...</option>
                                {setores.map(s => <option key={s.id} value={s.id}>{s.nome}</option>)}
                              </select>
                            </>
                          )}
                          {tipoEscopo === 'setor' && formData.setorId && (
                            <div className="mt-3">
                              <label htmlFor="pontoAtendimentoId" className="mb-1 block text-xs font-medium text-slate-700">Ponto de Atendimento</label>
                              <select id="pontoAtendimentoId" disabled={paBloqueadoPorConvocacao} aria-describedby={paBloqueadoPorConvocacao ? 'aviso-pa-convocacao-publicada' : undefined} value={formData.pontoAtendimentoId || ''} onChange={e => setFormData({ ...formData, pontoAtendimentoId: e.target.value || null, grupoEquivalenciaId: null })} className="w-full rounded-lg border border-slate-300 bg-slate-50 p-2.5 text-sm">
                                <option value="">Reunião de todo o Setor (sem Ponto)</option>
                                {pontosAtendimento.filter(p => p.setorId === formData.setorId && (p.ativo || p.id === formData.pontoAtendimentoId)).map(p => <option key={p.id} value={p.id}>{p.nome}{p.ativo ? '' : ' (inativo)'}</option>)}
                              </select>
                              {paBloqueadoPorConvocacao && (
                                <p id="aviso-pa-convocacao-publicada" role="status" className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
                                  Este Ponto de Atendimento não pode ser alterado porque a reunião já possui convocação publicada. Você pode editar o Local e o Espaço quando permitido. Para convocar outro Ponto, siga o procedimento institucional de cancelamento e criação de nova reunião; as confirmações de participação (RSVP) não são transferidas automaticamente.
                                </p>
                              )}
                            </div>
                          )}
                          {podeVisualizarGruposAlternativos && tipoEscopo === 'setor' && formData.pontoAtendimentoId && formData.tipoReuniaoId && (
                            <div className="mt-3 space-y-2">
                              <label htmlFor="grupoEquivalenciaId" className="block text-xs font-medium text-slate-700">Grupo de reuniões alternativas (opcional)</label>
                              <input id="grupoEquivalenciaId" value={formData.grupoEquivalenciaId || ''} onChange={e => setFormData({ ...formData, grupoEquivalenciaId: e.target.value.trim() || null })} placeholder="UUID compartilhado entre reuniões" className="w-full rounded-lg border border-slate-300 bg-slate-50 p-2.5 text-sm" />
                              <button type="button" onClick={() => setFormData(prev => ({ ...prev, grupoEquivalenciaId: crypto.randomUUID() }))} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium">Criar novo grupo</button>
                              <p className="text-xs text-slate-600">Use o mesmo identificador em reuniões equivalentes de Pontos diferentes do mesmo Setor e Tipo.</p>
                              {errosForm.grupoEquivalenciaId && <p role="alert" className="text-xs text-red-700">{errosForm.grupoEquivalenciaId}</p>}
                            </div>
                          )}
                          {tipoEscopo === 'casa' && (
                            <div className="space-y-2">
                              <label htmlFor="casaSetorFiltro" className="block text-xs font-medium text-slate-700">Filtrar Casa por Setor</label>
                              <select
                                id="casaSetorFiltro"
                                value={casaSetorFiltro}
                                onChange={e => {
                                  setCasaSetorFiltro(e.target.value)
                                  setFormData({ ...formData, casaId: '' })
                                }}
                                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                              >
                                <option value="">Todos os Setores</option>
                                {[...setores].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')).map(s => (
                                  <option key={s.id} value={s.id}>{s.nome}</option>
                                ))}
                              </select>
                              <label htmlFor="casaId" className="block text-xs font-medium text-slate-700">Casa de Oração *</label>
                              <select
                                id="casaId"
                                value={formData.casaId || ''}
                                onChange={e => setFormData({ ...formData, casaId: e.target.value })}
                                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                              >
                                <option value="">Selecione...</option>
                                {casas
                                  .filter(casa => !casaSetorFiltro || casa.setorId === casaSetorFiltro)
                                  .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))
                                  .map(casa => <option key={casa.id} value={casa.id}>{casa.nome}</option>)}
                              </select>
                            </div>
                          )}
                          {tipoEscopo === 'grupoTrabalho' && (
                            <>
                              <label htmlFor="grupoTrabalhoId" className="block text-xs font-medium text-slate-700 mb-1">GT *</label>
                              <select
                                id="grupoTrabalhoId"
                                value={formData.grupoTrabalhoId || ''}
                                onChange={e => setFormData({ ...formData, grupoTrabalhoId: e.target.value })}
                                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                              >
                                <option value="">Selecione...</option>
                                {gruposTrabalho.map(g => <option key={g.id} value={g.id}>{g.nome}</option>)}
                              </select>
                            </>
                          )}
                          {tipoEscopo === 'nacional' && (
                            <div className="space-y-3">
                              <div>
                                <label htmlFor="destinoUf" className="block text-xs font-medium text-slate-700 mb-1">UF *</label>
                                <select
                                  id="destinoUf"
                                  value={formData.destinoUf || ''}
                                  onChange={e => setFormData({ ...formData, destinoUf: e.target.value as (typeof UF_BRASIL)[number] })}
                                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                                >
                                  <option value="">Selecione...</option>
                                  {UF_BRASIL.map(uf => <option key={uf} value={uf}>{uf}</option>)}
                                </select>
                                {errosForm.destinoUf && <p role="alert" className="text-red-500 text-xs mt-1">{errosForm.destinoUf}</p>}
                              </div>
                              <div>
                                <label htmlFor="destinoCidadeLocal" className="block text-xs font-medium text-slate-700 mb-1">Cidade / Local de Atendimento *</label>
                                <input
                                  id="destinoCidadeLocal"
                                  value={formData.destinoCidadeLocal || ''}
                                  onChange={e => setFormData({ ...formData, destinoCidadeLocal: e.target.value })}
                                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                                />
                                {errosForm.destinoCidadeLocal && <p role="alert" className="text-red-500 text-xs mt-1">{errosForm.destinoCidadeLocal}</p>}
                              </div>
                            </div>
                          )}
                          {tipoEscopo === 'internacional' && (
                            <div className="space-y-3">
                              <div>
                                <label htmlFor="destinoPaisCodigo" className="block text-xs font-medium text-slate-700 mb-1">País *</label>
                                <select
                                  id="destinoPaisCodigo"
                                  value={formData.destinoPaisCodigo || ''}
                                  onChange={e => setFormData({ ...formData, destinoPaisCodigo: e.target.value })}
                                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                                >
                                  <option value="">Selecione...</option>
                                  {PAISES_ISO.map(([codigo, nome]) => <option key={codigo} value={codigo}>{nome}</option>)}
                                </select>
                                {errosForm.destinoPaisCodigo && <p role="alert" className="text-red-500 text-xs mt-1">{errosForm.destinoPaisCodigo}</p>}
                              </div>
                              <div>
                                <label htmlFor="destinoCidadeLocal" className="block text-xs font-medium text-slate-700 mb-1">Cidade / Local de Atendimento *</label>
                                <input
                                  id="destinoCidadeLocal"
                                  value={formData.destinoCidadeLocal || ''}
                                  onChange={e => setFormData({ ...formData, destinoCidadeLocal: e.target.value })}
                                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                                />
                                {errosForm.destinoCidadeLocal && <p role="alert" className="text-red-500 text-xs mt-1">{errosForm.destinoCidadeLocal}</p>}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                      {(tipoEscopo === 'casa' || tipoEscopo === 'nacional' || tipoEscopo === 'internacional') && !eventoEditandoSerieId && (
                        <div className="mt-4">
                          <label htmlFor="publicoEvento" className="block text-sm font-medium text-slate-700 mb-1">Público do evento</label>
                          <select id="publicoEvento" value={formData.pessoal ? 'PROPRIO' : 'INSTITUCIONAL'} disabled={!!eventoEditandoId}
                            onChange={e => {
                              const pessoal = e.target.value === 'PROPRIO'
                              const localPrivado = locais.some(local => local.id === formData.localId && !!local.proprietarioMembroId)
                              setFormData(prev => ({
                                ...prev,
                                pessoal,
                                localId: !pessoal && localPrivado ? '' : prev.localId,
                                espacoId: !pessoal && localPrivado ? '' : prev.espacoId,
                              }))
                            }}
                            className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm">
                            <option value="INSTITUCIONAL">{tipoEscopo === 'nacional' || tipoEscopo === 'internacional' ? 'Institucional — convites nominais' : 'Institucional — com convocação'}</option>
                            <option value="PROPRIO">Próprio — somente para mim</option>
                          </select>
                          {formData.pessoal && <p className="mt-2 text-sm text-brand-700">Ao salvar, o evento entra diretamente na sua agenda, sem convocação.</p>}
                        </div>
                      )}
                      {errosForm.pessoal && <p role="alert" className="text-red-500 text-xs mt-1">{errosForm.pessoal}</p>}
                      {errosForm.escopo && <p role="alert" className="text-red-500 text-xs mt-1">{errosForm.escopo}</p>}
                    </div>

                    <div>
                      <label htmlFor="modalidade" className="block text-sm font-medium text-slate-700 mb-1">Modalidade *</label>
                      <select
                        id="modalidade"
                        value={formData.modalidade}
                        onChange={e => handleModalidadeChange(e.target.value as 'PRESENCIAL'|'ONLINE'|'HIBRIDO')}
                        className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                      >
                        <option value="PRESENCIAL">Presencial</option>
                        <option value="ONLINE">Online</option>
                        <option value="HIBRIDO">Híbrido</option>
                      </select>
                      {errosForm.modalidade && <p role="alert" className="text-red-500 text-xs mt-1">{errosForm.modalidade}</p>}
                    </div>

                    {(formData.modalidade === 'PRESENCIAL' || formData.modalidade === 'HIBRIDO') && formData.abrangencia !== 'NACIONAL' && formData.abrangencia !== 'INTERNACIONAL' && (
                      <div>
                        <div className="mb-1 flex items-center justify-between gap-3">
                          <label htmlFor="localId" className="block text-sm font-medium text-slate-700">Local *</label>
                          <button
                              type="button"
                              onClick={event => {
                                localRapidoTriggerRef.current = event.currentTarget
                                setLocalRapidoErro(null)
                                setCepRapidoMensagem(null)
                                setCepRapidoErro(false)
                                setLocalRapidoOpen(true)
                              }}
                              className="text-xs font-semibold text-brand-700 hover:text-brand-900"
                            >
                              + Criar local sem sair
                            </button>
                        </div>
                        <select
                          id="localId"
                          value={formData.localId || ''}
                          onChange={e => setFormData({ ...formData, localId: e.target.value, espacoId: '' })}
                          className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                        >
                          <option value="">Selecione...</option>
                          {[...locais].filter(l => formData.pessoal || !l.proprietarioMembroId).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')).map(l => (
                            <option key={l.id} value={l.id}>{l.nome}</option>
                          ))}
                        </select>
                        {errosForm.localId && <p role="alert" className="text-red-500 text-xs mt-1">{errosForm.localId}</p>}
                      </div>
                    )}

                    {(formData.modalidade === 'PRESENCIAL' || formData.modalidade === 'HIBRIDO') && formData.abrangencia !== 'NACIONAL' && formData.abrangencia !== 'INTERNACIONAL' && formData.localId && (
                      <div>
                        <div className="mb-1 flex items-center justify-between gap-3">
                          <label htmlFor="espacoId" className="block text-sm font-medium text-slate-700">Espaço</label>
                          <button
                              type="button"
                              onClick={event => {
                                espacoRapidoTriggerRef.current = event.currentTarget
                                setEspacoRapidoErro(null)
                                setEspacoRapidoNome('')
                                setEspacoRapidoOpen(true)
                              }}
                              className="text-xs font-semibold text-brand-700 hover:text-brand-900"
                            >
                              + Criar espaço sem sair
                            </button>
                        </div>
                        <select
                          id="espacoId"
                          value={formData.espacoId || ''}
                          onChange={e => setFormData({ ...formData, espacoId: e.target.value })}
                          className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                        >
                          <option value="">Local inteiro / não especificado</option>
                          {espacos
                            .filter(espaco =>
                              espaco.localId === formData.localId &&
                              (espaco.ativo || (Boolean(eventoEditandoId) && espaco.id === formData.espacoId))
                            )
                            .map(espaco => (
                              <option key={espaco.id} value={espaco.id}>
                                {espaco.nome}{espaco.ativo ? '' : ' (inativo)'}
                              </option>
                            ))}
                        </select>
                        {errosForm.espacoId && <p role="alert" className="text-red-500 text-xs mt-1">{errosForm.espacoId}</p>}
                      </div>
                    )}

                    {(formData.modalidade === 'ONLINE' || formData.modalidade === 'HIBRIDO') && (
                      <div>
                        <label htmlFor="urlOnline" className="block text-sm font-medium text-slate-700 mb-1">URL Online *</label>
                        <input
                          id="urlOnline"
                          type="url"
                          value={formData.urlOnline || ''}
                          onChange={e => setFormData({ ...formData, urlOnline: e.target.value })}
                          className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                          placeholder="https://..."
                        />
                        {errosForm.urlOnline && <p role="alert" className="text-red-500 text-xs mt-1">{errosForm.urlOnline}</p>}
                      </div>
                    )}

                    {!formData.pessoal && <div className="border-t pt-4">
                      <label htmlFor="organizadorMembroId" className="block text-sm font-medium text-slate-700 mb-1">Organizador (Membro)</label>
                      <p id="organizadorMembroId" className="w-full p-2.5 bg-slate-100 border border-slate-200 rounded-lg text-sm">
                        {eventoEditandoId
                          ? (membros.find(m => m.id === formData.organizadorMembroId)?.nome || 'Organizador não informado')
                          : (identidade?.nome || 'Identificando usuário...')}
                      </p>
                      {!eventoEditandoId && <p className="text-xs text-slate-500 mt-1">Vinculado automaticamente ao usuário logado.</p>}
                      {errosForm.organizadorMembroId && <p role="alert" className="text-red-500 text-xs mt-1">{errosForm.organizadorMembroId}</p>}
                    </div>}

                    <div>
                      <label htmlFor="descricao" className="block text-sm font-medium text-slate-700 mb-1">Descrição</label>
                      <textarea
                        id="descricao"
                        value={formData.descricao || ''}
                        onChange={e => setFormData({ ...formData, descricao: e.target.value })}
                        className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                        rows={3}
                      />
                      {errosForm.descricao && <p role="alert" className="text-red-500 text-xs mt-1">{errosForm.descricao}</p>}
                    </div>

                    <div>
                      <label htmlFor="pauta" className="block text-sm font-medium text-slate-700 mb-1">Pauta</label>
                      <textarea
                        id="pauta"
                        value={formData.pauta || ''}
                        onChange={e => setFormData({ ...formData, pauta: e.target.value })}
                        className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                        rows={2}
                      />
                      {errosForm.pauta && <p role="alert" className="text-red-500 text-xs mt-1">{errosForm.pauta}</p>}
                    </div>

                    <div>
                      <label htmlFor="observacoes" className="block text-sm font-medium text-slate-700 mb-1">Observações</label>
                      <textarea
                        id="observacoes"
                        value={formData.observacoes || ''}
                        onChange={e => setFormData({ ...formData, observacoes: e.target.value })}
                        className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-lg text-sm"
                        rows={2}
                      />
                      {errosForm.observacoes && <p role="alert" className="text-red-500 text-xs mt-1">{errosForm.observacoes}</p>}
                    </div>

                    <div className="flex items-center space-x-2">
                      <input
                        type="checkbox"
                        id="ativo"
                        checked={formData.ativo}
                        onChange={e => setFormData({ ...formData, ativo: e.target.checked })}
                        className="h-4 w-4 text-brand-600 rounded border-slate-300 focus:ring-brand-500"
                      />
                      <label htmlFor="ativo" className="text-sm text-slate-700">Ativo</label>
                      {errosForm.ativo && <p role="alert" className="text-red-500 text-xs mt-1">{errosForm.ativo}</p>}
                    </div>
                  </div>

                  <div className="pt-4 border-t border-slate-100 flex justify-end gap-3">
                    <button
                      type="button"
                      onClick={fecharFormularioEvento}
                      className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={salvando}
                      className="px-4 py-2 text-sm font-medium text-white bg-brand-600 rounded-lg hover:bg-brand-700 disabled:opacity-50"
                    >
                      {salvando ? 'Salvando...' : 'Salvar Evento'}
                    </button>
                  </div>
                </>
              )}
            </form>
          </div>
        </div>
      )}

      {localRapidoOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/60 p-4">
          <div ref={localRapidoDialogRef} role="dialog" aria-modal="true" aria-labelledby="local-rapido-title" className="w-full max-w-lg rounded-2xl bg-white shadow-xl">
            <span data-screen-code={'AGD-ADM-019'} aria-label={`Código da subtela ${'AGD-ADM-019'}`} className="block text-right px-4 pt-2 text-[10px] font-medium tracking-wide text-slate-500">Tela {'AGD-ADM-019'}</span>
            <div className="border-b border-slate-200 px-5 py-4">
              <h3 id="local-rapido-title" className="font-semibold text-slate-900">Criar Local</h3>
              <p className="mt-1 text-xs text-slate-500">O novo local será selecionado automaticamente no evento.</p>
            </div>
            <form onSubmit={salvarLocalRapido} className="space-y-3 p-5">
              {localRapidoErro && <p role="alert" className="rounded-lg bg-red-50 p-2 text-sm text-red-700">{localRapidoErro}</p>}
              <div>
                <input autoFocus aria-label="CEP do novo local" placeholder="CEP" value={localRapido.cep} onChange={e => handleCepRapidoChange(e.target.value)} className="w-full rounded-lg border border-slate-300 p-2.5 text-sm" />
                <p className="mt-1 text-xs text-slate-500">Informe o CEP primeiro para preencher o endereço automaticamente.</p>
              </div>
              {(consultandoCepRapido || cepRapidoMensagem) && (
                <div className="flex items-center justify-between gap-3">
                  <p role={cepRapidoErro ? 'alert' : undefined} className={`text-xs ${cepRapidoErro ? 'text-red-700' : 'text-slate-500'}`}>
                    {consultandoCepRapido ? 'Consultando CEP...' : cepRapidoMensagem}
                  </p>
                  {consultandoCepRapido && (
                    <button type="button" onClick={cancelarConsultaCepRapido} className="text-xs font-semibold text-brand-700 hover:text-brand-900">
                      Usar endereço manualmente
                    </button>
                  )}
                </div>
              )}
              <input aria-label="Nome do novo local" placeholder="Nome *" value={localRapido.nome} onChange={e => setLocalRapido({ ...localRapido, nome: e.target.value })} className="w-full rounded-lg border border-slate-300 p-2.5 text-sm" />
              <div className="grid grid-cols-[1fr_110px] gap-3">
                <input aria-label="Endereço do novo local" placeholder="Endereço *" value={localRapido.endereco} onChange={e => {
                  if (consultandoCepRapido) cancelarConsultaCepRapido()
                  setLocalRapido({ ...localRapido, endereco: e.target.value })
                }} className="w-full rounded-lg border border-slate-300 p-2.5 text-sm" />
                <input aria-label="Número do novo local" placeholder="Número *" value={localRapido.numero} onChange={e => setLocalRapido({ ...localRapido, numero: e.target.value })} className="w-full rounded-lg border border-slate-300 p-2.5 text-sm" />
              </div>
              <input aria-label="Bairro do novo local" placeholder="Bairro" value={localRapido.bairro} onChange={e => {
                if (consultandoCepRapido) cancelarConsultaCepRapido()
                setLocalRapido({ ...localRapido, bairro: e.target.value })
              }} className="w-full rounded-lg border border-slate-300 p-2.5 text-sm" />
              <div className="grid grid-cols-[1fr_80px] gap-3">
                <input aria-label="Cidade do novo local" placeholder="Cidade *" value={localRapido.cidade} onChange={e => {
                  if (consultandoCepRapido) cancelarConsultaCepRapido()
                  setLocalRapido({ ...localRapido, cidade: e.target.value })
                }} className="w-full rounded-lg border border-slate-300 p-2.5 text-sm" />
                <input aria-label="UF do novo local" placeholder="UF *" maxLength={2} value={localRapido.uf} onChange={e => {
                  if (consultandoCepRapido) cancelarConsultaCepRapido()
                  setLocalRapido({ ...localRapido, uf: e.target.value.toUpperCase() })
                }} className="w-full rounded-lg border border-slate-300 p-2.5 text-sm uppercase" />
              </div>
              <div className="flex justify-end gap-3 border-t border-slate-100 pt-4">
                <AjudaContextual /><button type="button" disabled={salvandoLocalRapido} onClick={fecharLocalRapido} className="rounded-lg border border-slate-300 px-4 py-2 text-sm">Voltar ao evento</button>
                <button type="submit" disabled={salvandoLocalRapido || consultandoCepRapido} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{salvandoLocalRapido ? 'Criando...' : consultandoCepRapido ? 'Consultando CEP...' : 'Criar e selecionar'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {espacoRapidoOpen && formData.localId && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/60 p-4">
          <div ref={espacoRapidoDialogRef} role="dialog" aria-modal="true" aria-labelledby="espaco-rapido-title" className="w-full max-w-md rounded-2xl bg-white shadow-xl">
            <span data-screen-code={'AGD-ADM-020'} aria-label={`Código da subtela ${'AGD-ADM-020'}`} className="block text-right px-4 pt-2 text-[10px] font-medium tracking-wide text-slate-500">Tela {'AGD-ADM-020'}</span>
            <div className="border-b border-slate-200 px-5 py-4">
              <h3 id="espaco-rapido-title" className="font-semibold text-slate-900">Criar Espaço</h3>
              <p className="mt-1 text-xs text-slate-500">O novo espaço será selecionado automaticamente.</p>
            </div>
            <form onSubmit={salvarEspacoRapido} className="space-y-3 p-5">
              {espacoRapidoErro && <p role="alert" className="rounded-lg bg-red-50 p-2 text-sm text-red-700">{espacoRapidoErro}</p>}
              <input autoFocus aria-label="Nome do novo espaço" placeholder="Nome do espaço *" value={espacoRapidoNome} onChange={e => setEspacoRapidoNome(e.target.value)} className="w-full rounded-lg border border-slate-300 p-2.5 text-sm" />
              <div className="flex justify-end gap-3 border-t border-slate-100 pt-4">
                <AjudaContextual /><button type="button" disabled={salvandoEspacoRapido} onClick={() => setEspacoRapidoOpen(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm">Voltar ao evento</button>
                <button type="submit" disabled={salvandoEspacoRapido} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{salvandoEspacoRapido ? 'Criando...' : 'Criar e selecionar'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Detalhe */}
      {eventoDetalhe && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-in fade-in">
          <div role="dialog" aria-modal="true" aria-labelledby="modal-detalhe-title" className="bg-white rounded-2xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto animate-in zoom-in-95">
            <AjudaContextual /><span data-screen-code={'AGD-ADM-018'} aria-label={`Código da subtela ${'AGD-ADM-018'}`} className="block text-right px-4 pt-2 text-[10px] font-medium tracking-wide text-slate-500">Tela {'AGD-ADM-018'}</span>
            <div className="px-6 py-4 border-b border-slate-100 flex justify-between items-center bg-slate-50">
              <h3 id="modal-detalhe-title" className="text-lg font-semibold text-slate-900">
                Detalhes do Evento
              </h3>
              <button onClick={fecharDetalheEvento} className="text-slate-400 hover:text-slate-600">✕</button>
            </div>
            <div className="p-6 space-y-4">
              {erroCancelamento && (
                <div role="alert" aria-live="assertive" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">
                  <div className="flex items-start justify-between gap-4">
                    <span>{erroCancelamento}</span>
                    <button type="button" onClick={() => setErroCancelamento(null)} className="shrink-0 font-semibold" aria-label="Fechar erro de cancelamento">
                      Fechar
                    </button>
                  </div>
                </div>
              )}
              <div>
                <span className="block text-xs font-medium text-slate-500 uppercase tracking-wider mb-1">Título</span>
                <p className="text-slate-900 font-medium">{eventoDetalhe.titulo}</p>
                <p className="mt-1 text-xs text-slate-500">Código da reunião: <span className="font-mono" title="Identificador para conferência com a Portaria">{eventoDetalhe.id.slice(0, 12)}</span></p>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <span className="block text-xs font-medium text-slate-500 uppercase tracking-wider mb-1">Início</span>
                  <p className="text-slate-900">{new Date(eventoDetalhe.inicioEm).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}</p>
                </div>
                <div>
                  <span className="block text-xs font-medium text-slate-500 uppercase tracking-wider mb-1">Fim</span>
                  <p className="text-slate-900">{new Date(eventoDetalhe.fimEm).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}</p>
                </div>
              </div>
              {funcoesConvocadasDetalhe.length > 0 && (
                <div>
                  <span className="block text-xs font-medium text-slate-500 uppercase tracking-wider mb-1">Funções convocadas</span>
                  <p className="text-slate-900">{funcoesConvocadasDetalhe.join(', ')}</p>
                </div>
              )}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <span className="block text-xs font-medium text-slate-500 uppercase tracking-wider mb-1">Modalidade</span>
                  <p className="text-slate-900">{eventoDetalhe.modalidade}</p>
                </div>
                <div>
                  <span className="block text-xs font-medium text-slate-500 uppercase tracking-wider mb-1">Status</span>
                  <p className="text-slate-900">{eventoDetalhe.ativo ? 'Ativo' : 'Inativo'}</p>
                </div>
              </div>
              {(eventoDetalhe.abrangencia === 'NACIONAL' || eventoDetalhe.abrangencia === 'INTERNACIONAL') && (
                <div>
                  <span className="block text-xs font-medium text-slate-500 uppercase tracking-wider mb-1">
                    {eventoDetalhe.abrangencia === 'NACIONAL' ? 'Destino Nacional' : 'Destino Internacional'}
                  </span>
                  <p className="text-slate-900">
                    {eventoDetalhe.destinoCidadeLocal}
                    {eventoDetalhe.abrangencia === 'NACIONAL' && eventoDetalhe.destinoUf ? ` — ${eventoDetalhe.destinoUf}` : ''}
                    {eventoDetalhe.abrangencia === 'INTERNACIONAL' && eventoDetalhe.destinoPaisCodigo
                      ? ` — ${PAISES_ISO.find(([codigo]) => codigo === eventoDetalhe.destinoPaisCodigo)?.[1] || eventoDetalhe.destinoPaisCodigo}`
                      : ''}
                  </p>
                </div>
              )}
              {(eventoDetalhe.abrangencia === 'NACIONAL' || eventoDetalhe.abrangencia === 'INTERNACIONAL') && !eventoDetalhe.pessoal && podeVerParticipantesExternos && (
                <section className="rounded-xl border border-brand-200 bg-brand-50 p-4 space-y-3" aria-label="Convocação nominal externa">
                  <h4 className="font-semibold text-brand-900">Convocação nominal de Diáconos e Membros</h4>
                  <p className="text-xs text-slate-600">Para eventos externos, selecione pessoas diretamente. Não há seleção de cargos ou funções.</p>
                  <ul className="text-sm space-y-1">
                    {participantesExternos.map(part => (
                      <li key={part.membroId}>
                        {part.membroNome || candidatosConviteExterno.find(m => m.id === part.membroId)?.nome || membros.find(m => m.id === part.membroId)?.nome || part.membroId} — {part.status === 'CONVIDADO' ? 'Aguardando resposta' : part.status === 'ATRIBUIDO' ? 'Atribuído' : part.status === 'CONFIRMADO' ? 'Confirmado' : 'Recusado'}
                      </li>
                    ))}
                    {listaParticipantesCarregada && participantesExternos.length === 0 && <li className="text-slate-500">Nenhum participante incluído ainda.</li>}
                  </ul>
                  {erroListaParticipantes && <p role="alert" className="text-sm text-red-700">Não foi possível consultar os participantes deste evento. A inclusão ficará indisponível até que a lista seja carregada. {erroListaParticipantes}</p>}
                  {eventoDetalhe.ativo && eventoDetalhe.podeGerenciar !== false && (<>
                  <label htmlFor="buscaConviteExterno" className="block text-sm font-medium">Buscar membro cadastrado (mínimo três letras)</label>
                   <div className="flex gap-2">
                     <input id="buscaConviteExterno" type="search" value={buscaConviteExterno} onChange={e => {
                       setBuscaConviteExterno(e.target.value)
                       buscaConviteSeq.current += 1
                       setBuscandoConviteExterno(false)
                       setBuscaConviteExecutada(false)
                       setCandidatosConviteExterno([])
                       setMembroConviteId('')
                     }}
                       onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void buscarParticipanteExterno() } }}
                       className="min-w-0 flex-1 rounded-lg border border-slate-300 p-2 text-sm" placeholder="Nome do convidado" />
                     <button type="button" disabled={buscaConviteExterno.trim().length < 3 || buscandoConviteExterno}
                       onClick={() => void buscarParticipanteExterno()} className="rounded-lg border border-brand-400 px-3 text-sm font-medium disabled:opacity-50">
                       {buscandoConviteExterno ? 'Buscando...' : 'Buscar'}
                     </button>
                   </div>
                   <label htmlFor="membroConviteId" className="block text-sm font-medium">Diácono ou Membro</label>
                  <select id="membroConviteId" disabled={!listaParticipantesCarregada} value={membroConviteId} onChange={e => setMembroConviteId(e.target.value)} className="w-full rounded-lg border border-slate-300 p-2 text-sm">
                    <option value="">Selecione uma pessoa</option>
                    {candidatosConviteExterno.filter(m => !participantesExternos.some(p => p.membroId === m.id)).sort((a,b) => a.nome.localeCompare(b.nome, 'pt-BR')).map(m => <option key={m.id} value={m.id}>{m.nome}</option>)}
                  </select>
                  {buscaConviteExecutada && candidatosConviteExterno.every(m => participantesExternos.some(p => p.membroId === m.id)) && (
                    <p role="status" className="text-sm text-slate-600">Nenhum membro ativo encontrado na Regional responsável por este evento. Confira o nome ou tente outra busca.</p>
                  )}
                  <label htmlFor="tipoConviteExterno" className="block text-sm font-medium">Tipo de participação</label>
                  <select id="tipoConviteExterno" value={tipoConviteExterno} onChange={e => setTipoConviteExterno(e.target.value as 'CONVIDADO' | 'ATRIBUIDO')} className="w-full rounded-lg border border-slate-300 p-2 text-sm">
                    <option value="CONVIDADO">Convidar — solicita confirmação</option>
                    <option value="ATRIBUIDO">Registrar participação — sem confirmação do convidado</option>
                  </select>
                  <button type="button" disabled={!listaParticipantesCarregada || !membroConviteId || salvandoConviteExterno} onClick={() => void incluirParticipanteExterno()} className="rounded-lg bg-brand-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
                    {salvandoConviteExterno ? 'Incluindo...' : 'Incluir participante'}
                  </button>
                  </>)}
                  {!eventoDetalhe.ativo && <p className="text-sm text-slate-500">Evento cancelado: participantes disponíveis somente para consulta.</p>}
                  {erroConviteExterno && <p role="alert" className="text-sm text-red-700">{erroConviteExterno}</p>}
                </section>
              )}
              {(eventoDetalhe.modalidade === 'PRESENCIAL' || eventoDetalhe.modalidade === 'HIBRIDO') && eventoDetalhe.abrangencia !== 'NACIONAL' && eventoDetalhe.abrangencia !== 'INTERNACIONAL' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <span className="block text-xs font-medium text-slate-500 uppercase tracking-wider mb-1">Local</span>
                    <p className="text-slate-900">
                      {eventoDetalhe.localId
                        ? (locais.find(local => local.id === eventoDetalhe.localId)?.nome || 'Local não encontrado')
                        : 'Não informado'}
                    </p>
                  </div>
                  <div>
                    <span className="block text-xs font-medium text-slate-500 uppercase tracking-wider mb-1">Espaço</span>
                    <p className="text-slate-900">
                      {eventoDetalhe.espacoId
                        ? (espacos.find(espaco => espaco.id === eventoDetalhe.espacoId)?.nome || 'Espaço não encontrado')
                        : 'Local inteiro / não especificado'}
                    </p>
                  </div>
                </div>
              )}
              {(eventoDetalhe.modalidade === 'ONLINE' || eventoDetalhe.modalidade === 'HIBRIDO') && eventoDetalhe.urlOnline && (
                <div>
                  <span className="block text-xs font-medium text-slate-500 uppercase tracking-wider mb-1">Acesso online</span>
                  <a
                    href={eventoDetalhe.urlOnline}
                    target="_blank"
                    rel="noreferrer"
                    className="break-all text-brand-700 underline"
                  >
                    {eventoDetalhe.urlOnline}
                  </a>
                </div>
              )}
              {eventoDetalhe.descricao && (
                <div>
                  <span className="block text-xs font-medium text-slate-500 uppercase tracking-wider mb-1">Descrição</span>
                  <p className="text-slate-900">{eventoDetalhe.descricao}</p>
                </div>
              )}
              {eventoDetalhe.ativo && (
                <div className="flex flex-wrap justify-end gap-3 border-t border-slate-100 pt-4">
                  <button type="button" onClick={fecharDetalheEvento} className="inline-flex min-h-10 items-center rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                    Concluir e voltar aos Eventos
                  </button>
                  {eventoDetalhe.podeGerenciar !== false && <button
                    type="button"
                    onClick={() => void handleCancelarEvento(eventoDetalhe, 'detalhe')}
                    className="inline-flex min-h-10 items-center rounded-lg border border-red-200 px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50"
                  >
                    Cancelar Evento
                  </button>}
                </div>
              )}
              {!eventoDetalhe.ativo && eventoDetalhe.podeGerenciar !== false && new Date(eventoDetalhe.fimEm).getTime() > Date.now() && (
                <div className="flex justify-end border-t border-slate-100 pt-4">
                  <button
                    type="button"
                    onClick={() => void handleReativarEvento(eventoDetalhe)}
                    className="inline-flex min-h-10 items-center rounded-lg border border-emerald-200 px-4 py-2 text-sm font-semibold text-emerald-700 hover:bg-emerald-50"
                  >
                    Reativar Evento
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Modal Escolha Edição Série */}
      {escolhaSerieAberto && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-in fade-in">
          <div role="dialog" aria-modal="true" aria-labelledby="modal-escolha-title" className="bg-white rounded-2xl shadow-xl w-full max-w-md overflow-hidden animate-in zoom-in-95">
            <AjudaContextual /><span data-screen-code={'AGD-ADM-021'} aria-label={`Código da subtela ${'AGD-ADM-021'}`} className="block text-right px-4 pt-2 text-[10px] font-medium tracking-wide text-slate-500">Tela {'AGD-ADM-021'}</span>
            <div className="px-6 py-4 border-b border-slate-100 flex justify-between items-center bg-slate-50">
              <h3 id="modal-escolha-title" className="text-lg font-semibold text-slate-900">
                Editar Evento Recorrente
              </h3>
              <button onClick={() => setEscolhaSerieAberto(null)} className="text-slate-400 hover:text-slate-600">✕</button>
            </div>
            <div className="p-6">
              <p className="text-slate-700 mb-6">
                Este evento pertence a uma série recorrente. O que você deseja editar?
              </p>
              <div className="flex flex-col gap-3">
                <button
                  onClick={() => {
                    const item = escolhaSerieAberto
                    setEscolhaSerieAberto(null)
                    abrirFormEditar(item.id, item.serieRecorrenciaId || null)
                  }}
                  className="w-full px-4 py-2 text-sm font-medium text-white bg-brand-600 rounded-lg hover:bg-brand-700"
                >
                  Apenas este evento
                </button>
                <button
                  onClick={() => {
                    const item = escolhaSerieAberto
                    setEscolhaSerieAberto(null)
                    abrirFormEditarThisAndFuture(item)
                  }}
                  className="w-full px-4 py-2 text-sm font-medium text-brand-700 bg-brand-50 border border-brand-200 rounded-lg hover:bg-brand-100"
                >
                  Este e os próximos eventos
                </button>
                <button
                  onClick={() => setEscolhaSerieAberto(null)}
                  className="w-full px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                >
                  Cancelar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Confirmação THIS */}
      {confirmacaoThisAberto && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-in fade-in">
          <div role="dialog" aria-modal="true" aria-labelledby="modal-confirm-this-title" className="bg-white rounded-2xl shadow-xl w-full max-w-md overflow-hidden animate-in zoom-in-95">
            <AjudaContextual /><span data-screen-code={'AGD-ADM-022'} aria-label={`Código da subtela ${'AGD-ADM-022'}`} className="block text-right px-4 pt-2 text-[10px] font-medium tracking-wide text-slate-500">Tela {'AGD-ADM-022'}</span>
            <div className="px-6 py-4 border-b border-slate-100 flex justify-between items-center bg-slate-50">
              <h3 id="modal-confirm-this-title" className="text-lg font-semibold text-slate-900">
                Confirmar Exceção
              </h3>
              <button onClick={() => setConfirmacaoThisAberto(null)} className="text-slate-400 hover:text-slate-600">✕</button>
            </div>
            <div className="p-6">
              <p className="text-slate-700 mb-6">
                Tem certeza que deseja alterar <strong>apenas este evento</strong>? Ele se tornará uma exceção à série original.
              </p>
              <div className="flex justify-end gap-3">
                <button
                  onClick={() => setConfirmacaoThisAberto(null)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  onClick={confirmarEditarThis}
                  disabled={salvando}
                  className="px-4 py-2 text-sm font-medium text-white bg-brand-600 rounded-lg hover:bg-brand-700 disabled:opacity-50"
                >
                  {salvando ? 'Salvando...' : 'Confirmar e Salvar'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Confirmação FUTURE */}
      {confirmacaoFutureAberto && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-in fade-in">
          <div role="dialog" aria-modal="true" aria-labelledby="modal-confirm-future-title" className="bg-white rounded-2xl shadow-xl w-full max-w-md overflow-hidden animate-in zoom-in-95">
            <AjudaContextual /><span data-screen-code={'AGD-ADM-023'} aria-label={`Código da subtela ${'AGD-ADM-023'}`} className="block text-right px-4 pt-2 text-[10px] font-medium tracking-wide text-slate-500">Tela {'AGD-ADM-023'}</span>
            <div className="px-6 py-4 border-b border-slate-100 flex justify-between items-center bg-slate-50">
              <h3 id="modal-confirm-future-title" className="text-lg font-semibold text-slate-900">
                Confirmar Edição
              </h3>
              <button onClick={() => setConfirmacaoFutureAberto(null)} className="text-slate-400 hover:text-slate-600">✕</button>
            </div>
            <div className="p-6">
              <p className="text-slate-700 mb-6">
                Tem certeza que deseja alterar este e os próximos eventos a partir daqui? Alterações apenas de Local, Espaço, Modalidade ou acesso online preservarão os eventos e convocações existentes; mudanças estruturais podem exigir regeneração.
              </p>
              <div className="flex justify-end gap-3">
                <button
                  onClick={() => setConfirmacaoFutureAberto(null)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  onClick={confirmarEditarThisAndFuture}
                  disabled={salvando}
                  className="px-4 py-2 text-sm font-medium text-white bg-brand-600 rounded-lg hover:bg-brand-700 disabled:opacity-50"
                >
                  {salvando ? 'Salvando...' : 'Confirmar e Salvar'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <SerieFormModal
        isOpen={serieFormOpen}
        onClose={() => setSerieFormOpen(false)}
        title="Editar Evento Recorrente (Este e os próximos)"
        operation="editar"
        initialData={serieInitialData}
        initialTipoEscopo={serieInitialTipoEscopo}
        lookups={{ locais: locais.filter(local => !local.proprietarioMembroId), espacos, membros, regionais, administracoes, setores, casas, gruposTrabalho }}
        onSubmit={handleSerieSubmit}
        externalError={erro}
      />
    </div>
  )
}
