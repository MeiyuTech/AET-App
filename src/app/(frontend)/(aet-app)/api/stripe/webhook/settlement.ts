import type Stripe from 'stripe'
import { getEstimatedCompletionDate } from '../../../components/FCEApplicationForm/utils'
import type { ApplicationData } from '../../../components/FCEApplicationForm/types'
import { fetchFCEApplication, fetchAETCoreApplication } from '../../../utils/actions'
import { sendPaymentConfirmationEmail } from '../../../utils/email/actions'
import { createClient } from '../../../utils/supabase/server'

export class SettlementError extends Error {}
type Client = Awaited<ReturnType<typeof createClient>>
type Session = Stripe.Checkout.Session
type Table = 'fce_applications' | 'aet_core_payments'
type Payment = {
  id: string
  payment_id: string | null
  payment_status: string | null
  due_amount: number | null
}
const pilots = new Set([
  'aet-2026-production',
  'aet-2026-local',
  'aet-formal-2026-production',
  'aet-formal-2026-local',
])

// Both portals use the same client_reference_id and paymentType formats.
// Only trust metadata from a verified event or a Stripe lookup.
export function belongsToNewSite(object: Session | Stripe.Charge) {
  return (
    object.metadata?.source === 'legacy-formal-status' || pilots.has(object.metadata?.pilot ?? '')
  )
}

function reference(value: string | { id: string } | null) {
  return typeof value === 'string' ? value : value?.id
}

function settled(row: Pick<Payment, 'payment_status'>) {
  return ['paid', 'refunded', 'partially_refunded'].includes(row.payment_status ?? '')
}

function sameIntent(row: Payment, intent: string) {
  return row.payment_id === intent || row.payment_id?.startsWith(intent + ' (refunded $')
}

// Compare the payment we read in the same UPDATE that claims it. Concurrent
// deliveries, late expiry and a manual payment must not overwrite one another.
async function change(client: Client, table: Table, row: Payment, patch: Record<string, unknown>) {
  let query = client.from(table).update(patch).eq('id', row.id)
  for (const key of ['payment_status', 'payment_id', 'due_amount'] as const) {
    query = row[key] == null ? query.is(key, null) : query.eq(key, row[key])
  }
  if (table === 'fce_applications' && 'status' in row) query = query.eq('status', row.status)
  const { data, error } = await query.select('id').maybeSingle()
  if (error) throw new SettlementError('Payment update failed')
  if (data) return true
  const current = await client
    .from(table)
    .select('payment_id,payment_status')
    .eq('id', row.id)
    .single()
  if (current.error || !current.data) throw new SettlementError('Payment refresh failed')
  if (
    patch.payment_status === 'expired' &&
    (settled(current.data) || current.data.payment_status === 'expired')
  )
    return false
  if (
    current.data.payment_id === patch.payment_id &&
    current.data.payment_status === patch.payment_status
  )
    return false
  throw new SettlementError('Payment changed concurrently')
}

async function paymentFor(client: Client, key: 'id' | 'application_id', id: string) {
  const { data, error } = await client
    .from('aet_core_payments')
    .select('id,payment_id,payment_status,due_amount')
    .eq(key, id)
    .maybeSingle()
  if (error) throw new SettlementError('Ambiguous or unreadable payment')
  return data as Payment | null
}

function netAmount(cents: number) {
  const dollars = cents / 100
  return Number((dollars - Number((dollars * 0.029 + 0.3).toFixed(2))).toFixed(2))
}

async function confirm(
  stripe: Stripe,
  id: string,
  app: ApplicationData,
  intent: string,
  paidAt: string,
  cents: number
) {
  const { success } = await sendPaymentConfirmationEmail(
    id,
    app,
    paidAt,
    (cents / 100).toFixed(2),
    intent,
    getEstimatedCompletionDate(app, paidAt)
  )
  if (!success) throw new SettlementError('Confirmation pending')
  await stripe.paymentIntents.update(intent, { metadata: { aet_app_confirmation: 'sent' } })
}

export async function handleCheckout(
  stripe: Stripe,
  session: Session,
  expired: boolean
): Promise<void> {
  const intent = reference(session.payment_intent)
  const link = reference(session.payment_link)
  const cents = session.amount_total
  if (!expired && session.payment_status === 'unpaid') {
    // Older endpoints may not subscribe to async_payment_succeeded. A retry
    // receives the same original payload, so recheck its current state.
    const current = await stripe.checkout.sessions.retrieve(session.id)
    if (
      current.id !== session.id ||
      current.livemode !== session.livemode ||
      current.payment_status !== 'paid' ||
      belongsToNewSite(current)
    ) {
      throw new SettlementError('Awaiting payment confirmation')
    }
    return handleCheckout(stripe, current, false)
  }
  if (!expired && (!intent || !cents || session.payment_status !== 'paid')) {
    throw new SettlementError('Missing payment evidence')
  }
  const client = await createClient()
  const paidAt = new Date().toISOString()
  if (link) {
    if (expired) return
    const row = await paymentFor(client, 'id', link)
    if (!row) throw new SettlementError('Payment link not found')
    if (settled(row)) {
      if (sameIntent(row, intent!)) return
      throw new SettlementError('Payment link already settled')
    }
    await change(client, 'aet_core_payments', row, {
      payment_status: 'paid',
      payment_id: intent,
      paid_at: paidAt,
    })
    return
  }

  const id = session.client_reference_id || session.metadata?.applicationId
  if (!id || (session.metadata?.applicationId && session.metadata.applicationId !== id)) {
    throw new SettlementError('Missing or conflicting reference')
  }
  if (session.metadata?.paymentType === 'degree-equivalency') {
    const { success, applicationData: app } = await fetchAETCoreApplication(id)
    if (!success || !app) throw new SettlementError('Pre-evaluation not found')
    const row = await paymentFor(client, 'application_id', id)
    if (expired) {
      if (row && !settled(row) && row.id === session.id && row.payment_status !== 'expired') {
        await change(client, 'aet_core_payments', row, { payment_status: 'expired' })
      }
      return
    }
    if (row?.id.startsWith('plink_') && !settled(row))
      throw new SettlementError('Separate payment link exists')
    if (row && settled(row)) {
      if (!sameIntent(row, intent!)) throw new SettlementError('Pre-evaluation already settled')
      if (row.payment_status !== 'paid' || row.payment_id !== intent) return
    } else {
      if (app.email) {
        await stripe.paymentIntents.update(
          intent!,
          { receipt_email: app.email },
          { idempotencyKey: 'aet-app-receipt-' + intent }
        )
      }
      const patch = {
        due_amount: netAmount(cents!),
        payment_status: 'paid',
        paid_at: paidAt,
        payment_id: intent,
        source: 'Stripe Payment',
        notes: 'Degree Equivalency Payment',
      }
      if (row) {
        await change(client, 'aet_core_payments', row, patch)
      } else {
        // The checkout session ID is the primary key, including on a concurrent retry.
        const { error } = await client.from('aet_core_payments').insert({
          ...patch,
          id: session.id,
          application_id: id,
        })
        if (error) {
          if (error.code !== '23505')
            throw new SettlementError('Pre-evaluation payment insert failed')
          const existing = await paymentFor(client, 'application_id', id)
          if (
            existing?.id !== session.id ||
            existing.payment_id !== intent ||
            existing.payment_status !== 'paid'
          )
            throw new SettlementError('Conflicting pre-evaluation settlement')
        }
      }
    }
    if (app.status === 'submitted') {
      const { error } = await client
        .from('aet_core_applications')
        .update({ status: 'processing' })
        .eq('id', id)
        .eq('status', 'submitted')
      if (error) throw new SettlementError('Pre-evaluation status update failed')
    }
    return
  }

  const { success, applicationData: app } = await fetchFCEApplication(id)
  if (!success || !app) throw new SettlementError('Formal application not found')
  const row = { ...app, id }
  if (expired) {
    if (!settled(row) && row.payment_status !== 'expired') {
      await change(client, 'fce_applications', row, { payment_status: 'expired' })
    }
    return
  }
  if (settled(row)) {
    if (!sameIntent(row, intent!)) throw new SettlementError('Formal application already settled')
    if (row.payment_status !== 'paid' || row.payment_id !== intent || !row.paid_at) return
    // Only resume a failed delivery that this handler explicitly started.
    const pi = await stripe.paymentIntents.retrieve(intent!)
    if (pi.metadata.aet_app_confirmation === 'pending') {
      // Past the provider's idempotency window, reconcile manually.
      const age = Date.now() - Date.parse(row.paid_at)
      if (!Number.isFinite(age) || age >= 23 * 3600 * 1000)
        throw new SettlementError('Review pending confirmation')
      await confirm(stripe, id, app, intent!, row.paid_at, cents!)
    }
    return
  }
  if (['completed', 'cancelled'].includes(app.status))
    throw new SettlementError('Closed formal application')
  await stripe.paymentIntents.update(
    intent!,
    {
      receipt_email: app.email,
      metadata: { aet_app_confirmation: 'pending' },
    },
    { idempotencyKey: 'aet-app-receipt-' + intent }
  )
  const won = await change(client, 'fce_applications', row, {
    status: 'processing',
    payment_status: 'paid',
    payment_id: intent,
    paid_at: paidAt,
    due_amount: netAmount(cents!),
  })
  if (won) await confirm(stripe, id, app, intent!, paidAt, cents!)
}

// The same charge can be delivered more than once, with cumulative refunded
// amounts. Preserve the portal's partial refund notation and net fee calculation.
export async function handleRefund(stripe: Stripe, charge: Stripe.Charge) {
  const intent = reference(charge.payment_intent)
  if (!intent || !/^pi_[a-zA-Z0-9_]+$/.test(intent) || !charge.amount_refunded) {
    throw new SettlementError('Unresolved refund')
  }
  // Checkout metadata is not always copied to the charge. The original
  // Checkout, including those opened before cutover, identifies the owner.
  const sessions = await stripe.checkout.sessions.list({ payment_intent: intent, limit: 2 })
  if (sessions.has_more || sessions.data.length !== 1)
    throw new SettlementError('Unresolved refund owner')
  const session = sessions.data[0]
  if (reference(session.payment_intent) !== intent || session.livemode !== charge.livemode) {
    throw new SettlementError('Invalid refund reference')
  }
  if (belongsToNewSite(session)) return
  const client = await createClient()
  const matches = await Promise.all(
    (['fce_applications', 'aet_core_payments'] as const).map(async (table) => {
      const { data, error } = await client
        .from(table)
        .select('id,payment_id,payment_status,due_amount')
        .or('payment_id.eq.' + intent + ',payment_id.like."' + intent + ' (refunded $*"')
        .maybeSingle()
      if (error) throw new SettlementError('Refund lookup failed')
      return data ? { table, row: data as Payment } : null
    })
  )
  const found = matches.filter((m) => m !== null)
  if (found.length !== 1 || !sameIntent(found[0].row, intent))
    throw new SettlementError('Unknown or ambiguous refund')
  const { table, row } = found[0]
  if (row.payment_status === 'refunded') return
  if (row.payment_status !== 'paid' || row.due_amount == null)
    throw new SettlementError('Payment not settled')
  const suffix = row.payment_id?.slice(intent.length)
  const previous = suffix
    ? Math.round(Number(/^ \(refunded \$(\d+\.\d{2})\)$/.exec(suffix)?.[1]) * 100)
    : 0
  if (!Number.isSafeInteger(previous)) throw new SettlementError('Unknown refund history')
  const cents = charge.amount_refunded
  if (cents <= previous) return
  const original = Number(row.due_amount) + (previous ? Math.max(0, netAmount(previous)) : 0)
  const full = charge.refunded || cents >= Math.round(original * 100)
  await change(client, table, row, {
    payment_status: full ? 'refunded' : 'paid',
    due_amount: full ? null : Number((original - Math.max(0, netAmount(cents))).toFixed(2)),
    payment_id: full ? intent : intent + ' (refunded $' + (cents / 100).toFixed(2) + ')',
  })
}
