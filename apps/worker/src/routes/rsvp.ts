import { erroContem, erroPublico } from '../security/database-errors'
import { Hono } from 'hono'
import { eq, and, sql } from 'drizzle-orm'
import { rsvp, convocacoes, convocacaoDestinatarios, eventos, membros, casas, agendaPrioridadesConflito } from '../db/schema'
import { authMiddleware, Variables } from '../middleware/auth'
import { RsvpUpsert } from '@piedade/shared'
import { executeAtomic } from '../db/batch'
import { criarAuditQuery, extrairEscopoDoEvento } from '../services/auditoria'

export const rsvpRouter = new Hono<{ Variables: Variables }>()

rsvpRouter.use('*', authMiddleware)

rsvpRouter.get('/:destinatarioId', async (c) => {
  const db = c.get('db')
  const membroId = c.get('membroId')
  const destinatarioId = c.req.param('destinatarioId')

  if (!db || !membroId) {
    return c.json({ error: 'Sessão ou banco indisponível', code: 'INTERNAL_ERROR' }, 500)
  }

  try {
    // Busca destinatário garantindo que pertence ao membro autenticado
    const destinatario = await db.select().from(convocacaoDestinatarios)
      .where(and(
        eq(convocacaoDestinatarios.id, destinatarioId),
        eq(convocacaoDestinatarios.membroId, membroId)
      ))
      .get()

    if (!destinatario) {
      return c.json({ error: 'Destinatário não encontrado' }, 404)
    }

    const rsvpRecord = await db.select().from(rsvp)
      .where(eq(rsvp.convocacaoDestinatarioId, destinatarioId))
      .get()

    if (!rsvpRecord) {
      return c.json({ error: 'RSVP não encontrado' }, 404)
    }

    return c.json(rsvpRecord, 200)
  } catch (error: any) {
    return c.json({ error: erroPublico(error, 'Falha ao buscar RSVP') }, 500)
  }
})

rsvpRouter.put('/:destinatarioId', async (c) => {
  const db = c.get('db')
  const membroId = c.get('membroId')
  const destinatarioId = c.req.param('destinatarioId')

  if (!db || !membroId) {
    return c.json({ error: 'Sessão ou banco indisponível', code: 'INTERNAL_ERROR' }, 500)
  }

  try {
    const body = await c.req.json()
    const parsed = RsvpUpsert.parse(body)

    // Busca destinatário garantindo que pertence ao membro + infos da convocação e evento
    const record = await db.select({
      destinatarioId: convocacaoDestinatarios.id,
      convocacaoStatus: convocacoes.status,
      eventoId: eventos.id,
      eventoInicio: eventos.inicioEm,
      pontoAtendimentoId: eventos.pontoAtendimentoId,
      casaPontoAtendimentoId: casas.pontoAtendimentoId,
      possuiManha: eventos.possuiManha,
      possuiTarde: eventos.possuiTarde,
      possuiNoite: eventos.possuiNoite,
      regionalId: eventos.regionalId,
      administracaoId: eventos.administracaoId,
      setorId: eventos.setorId,
      casaId: eventos.casaId,
      grupoTrabalhoId: eventos.grupoTrabalhoId,
    })
    .from(convocacaoDestinatarios)
    .innerJoin(convocacoes, eq(convocacaoDestinatarios.convocacaoId, convocacoes.id))
    .innerJoin(eventos, eq(convocacoes.eventoId, eventos.id))
    .innerJoin(membros, eq(membros.id, convocacaoDestinatarios.membroId))
    .innerJoin(casas, eq(casas.id, membros.casaId))
    .where(and(
      eq(convocacaoDestinatarios.id, destinatarioId),
      eq(convocacaoDestinatarios.membroId, membroId)
    ))
    .get()

    if (!record) {
      return c.json({ error: 'Destinatário não encontrado' }, 404) // Proteção de recurso
    }

    if (record.convocacaoStatus !== 'PUBLICADA') {
      return c.json({ error: 'Convocação não está publicada' }, 400)
    }

    // Permite apenas retirar uma confirmação anterior (PARTICIPAREI) depois
    // da transferência da Casa. Criar/confirmar RSVP fora do PA segue vedado.
    const existingRsvp = await db.select().from(rsvp)
      .where(eq(rsvp.convocacaoDestinatarioId, destinatarioId)).get()
    const liberacaoLegada = parsed.resposta === 'NAO_PARTICIPAREI' &&
      existingRsvp?.resposta === 'PARTICIPAREI'

    if (record.pontoAtendimentoId &&
        record.casaPontoAtendimentoId !== record.pontoAtendimentoId &&
        !liberacaoLegada) {
      return c.json({
        error: 'Esta convocação não corresponde ao Ponto de Atendimento atual da sua Casa.',
        code: 'DESTINATARIO_FORA_DO_PONTO',
      }, 403)
    }

    const nowIso = new Date().toISOString()

    if (record.eventoInicio <= nowIso) {
      return c.json({ error: 'O evento já iniciou. Não é possível alterar a resposta.' }, 400)
    }

    // Validações S09 (Worker-side)
    let finalPeriodos: string[] | null = null

    if (parsed.resposta === 'PARTICIPAREI') {
      const periodosConfigurados: string[] = []
      if (record.possuiManha) periodosConfigurados.push('MANHA')
      if (record.possuiTarde) periodosConfigurados.push('TARDE')
      if (record.possuiNoite) periodosConfigurados.push('NOITE')

      if (periodosConfigurados.length === 0) {
        finalPeriodos = null
      } else if (periodosConfigurados.length === 1) {
        finalPeriodos = periodosConfigurados
      } else {
        if (!parsed.periodosParticipacao || parsed.periodosParticipacao.length === 0) {
          return c.json({ error: 'É necessário selecionar pelo menos um período de participação.' }, 400)
        }
        for (const p of parsed.periodosParticipacao) {
          if (!periodosConfigurados.includes(p)) {
             return c.json({ error: `O período ${p} não está configurado para este evento.` }, 400)
          }
        }
        finalPeriodos = parsed.periodosParticipacao
      }
    }

    // O RSVP anterior foi consultado antes do bloqueio territorial.
    const rsvpId = existingRsvp ? existingRsvp.id : crypto.randomUUID()

    const { escopoTipo, escopoId } = extrairEscopoDoEvento(record)

    // A elegibilidade do PA é conferida novamente NO PRÓPRIO INSERT/UPDATE do RSVP.
    // Se a Casa for transferida entre a leitura preliminar e a transação, o valor
    // sentinela viola o CHECK de resposta e todo o batch (inclusive auditoria) reverte.
    const respostaComGuardaTerritorial = sql`CASE WHEN EXISTS (
      SELECT 1
      FROM ${convocacaoDestinatarios} cd
      JOIN ${convocacoes} cv ON cv.id = cd.convocacao_id
      JOIN ${eventos} ev ON ev.id = cv.evento_id
      JOIN ${membros} m ON m.id = cd.membro_id
      JOIN ${casas} ca ON ca.id = m.casa_id
      WHERE cd.id = ${destinatarioId}
        AND cd.membro_id = ${membroId}
        AND cv.status = 'PUBLICADA'
        AND (
          ev.ponto_atendimento_id IS NULL OR ca.ponto_atendimento_id = ev.ponto_atendimento_id
          OR (
            ${parsed.resposta} = 'NAO_PARTICIPAREI'
            AND EXISTS (
              SELECT 1 FROM ${rsvp} old
              WHERE old.convocacao_destinatario_id = cd.id
                AND old.resposta = 'PARTICIPAREI'
            )
          )
        )
    ) THEN ${parsed.resposta} ELSE 'RSVP_PONTO_INVALIDO' END`

    // Execute de forma atômica (D1 Batch ou Transaction local)
    await executeAtomic(db, (tx) => {
      const txQueries = []
      
      const txRsvp = tx.insert(rsvp)
        .values({
          id: rsvpId,
          convocacaoDestinatarioId: destinatarioId,
          resposta: respostaComGuardaTerritorial,
          justificativa: parsed.justificativa,
          periodosParticipacao: finalPeriodos,
          respondidoEm: existingRsvp ? existingRsvp.respondidoEm : nowIso,
          atualizadoEm: nowIso,
          createdAt: existingRsvp ? existingRsvp.createdAt : nowIso,
          updatedAt: nowIso
        })
        .onConflictDoUpdate({
          target: rsvp.convocacaoDestinatarioId,
          set: {
            resposta: respostaComGuardaTerritorial,
            justificativa: parsed.justificativa,
            periodosParticipacao: finalPeriodos,
            atualizadoEm: nowIso,
            updatedAt: nowIso
          }
        })
      txQueries.push(txRsvp)

      if (parsed.resposta === 'NAO_PARTICIPAREI') {
        txQueries.push(
          tx.delete(agendaPrioridadesConflito).where(
            and(
              eq(agendaPrioridadesConflito.membroId, membroId),
              sql`(
                substr(${agendaPrioridadesConflito.conflitoParChave}, 1, instr(${agendaPrioridadesConflito.conflitoParChave}, '|') - 1) = ${record.eventoId}
                OR substr(${agendaPrioridadesConflito.conflitoParChave}, instr(${agendaPrioridadesConflito.conflitoParChave}, '|') + 1) = ${record.eventoId}
              )`
            )
          )
        )
      }

      const auditQuery = criarAuditQuery(tx, {
        acao: 'RSVP_REGISTRADO',
        atorMembroId: membroId,
        recursoTipo: 'RSVP',
        recursoId: rsvpId,
        escopoTipo,
        escopoId,
        contexto: {
          convocacaoDestinatarioId: destinatarioId,
          resposta: parsed.resposta,
          periodosParticipacao: finalPeriodos || []
        },
      })
      txQueries.push(auditQuery)

      return txQueries
    })

    const updated = await db.select().from(rsvp)
      .where(eq(rsvp.convocacaoDestinatarioId, destinatarioId))
      .get()

    // O status HTTP poderia ser 200 (se atualizou) ou 201 (se criou),
    // vamos padronizar 200 para upserts simplificados para facilitar teste,
    // a menos que haja necessidade estrita de diferenciar.
    return c.json(updated, 200)

  } catch (err: any) {
    if (erroContem(err, 'check_rsvp_resposta')) {
      return c.json({
        error: 'Esta convocação não corresponde ao Ponto de Atendimento atual da sua Casa.',
        code: 'DESTINATARIO_FORA_DO_PONTO',
      }, 403)
    }
    if (erroContem(err, 'RSVP_ALTERNATIVA_JA_CONFIRMADA')) {
      return c.json({ error: 'Você já confirmou participação em outra reunião alternativa deste grupo. Recuse a anterior antes de escolher esta.', code: 'RSVP_ALTERNATIVA_JA_CONFIRMADA' }, 409)
    }
    if (erroContem(err, 'EVENTO_COM_RSVP_CONFIRMADO_NAO_PODE_MUDAR_ESCOPO')) {
      return c.json({ error: 'Confirmação indisponível após mudança de escopo do evento', code: 'EVENTO_COM_RSVP_CONFIRMADO_NAO_PODE_MUDAR_ESCOPO' }, 409)
    }
    if (err.issues) {
      return c.json({ error: err.issues }, 400)
    }
    return c.json({ error: erroPublico(err, 'Erro interno') }, 400)
  }
})
