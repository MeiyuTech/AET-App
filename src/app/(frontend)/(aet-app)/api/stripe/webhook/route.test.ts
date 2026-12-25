// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from './route'

const mock = vi.hoisted(() => ({
  list: vi.fn(),
  retrieve: vi.fn(),
  update: vi.fn(),
  session: vi.fn(),
  email: vi.fn(),
  formal: vi.fn(),
  pre: vi.fn(),
  client: vi.fn(),
}))
vi.mock('stripe', async (importOriginal) => {
  const { Stripe } = await importOriginal<typeof import('stripe')>()
  return {
    Stripe: class {
      webhooks = Stripe.webhooks
      paymentIntents = { update: mock.update, retrieve: mock.retrieve }
      checkout = { sessions: { list: mock.list, retrieve: mock.session } }
    },
  }
})
vi.mock('../../../utils/stripe/config', () => ({
  getStripeConfig: async () => ({
    secretKey: 'mock',
    webhookSecret: 'whsec_test_only',
    mode: 'test',
  }),
}))
vi.mock('../../../utils/actions', () => ({
  fetchFCEApplication: mock.formal,
  fetchAETCoreApplication: mock.pre,
}))
vi.mock('../../../utils/supabase/server', () => ({ createClient: mock.client }))
vi.mock('../../../utils/email/actions', () => ({ sendPaymentConfirmationEmail: mock.email }))
vi.mock('../../../components/FCEApplicationForm/utils', () => ({
  getEstimatedCompletionDate: () => '2026-01-02',
}))

const { Stripe } = await vi.importActual<typeof import('stripe')>('stripe')
const checkout = {
  id: 'cs_test',
  mode: 'payment',
  livemode: false,
  client_reference_id: 'app',
  payment_intent: 'pi_test',
  amount_total: 10330,
  currency: 'usd',
  metadata: { applicationId: 'app' },
  payment_status: 'paid',
}
const refund = {
  id: 'ch_test',
  payment_intent: 'pi_test',
  livemode: false,
  amount_refunded: 2000,
  metadata: {},
}
const completed = 'checkout.session.completed'
const expired = 'checkout.session.expired'
const refunded = 'charge.refunded'
async function post(object: object = checkout, type = completed, signature?: string, live = false) {
  const body = JSON.stringify({ id: 'evt_synthetic', type, livemode: live, data: { object } })
  const value =
    signature ??
    Stripe.webhooks.generateTestHeaderString({ payload: body, secret: 'whsec_test_only' })
  return (
    await POST(
      new Request('http://localhost/api/stripe/webhook', {
        method: 'POST',
        body,
        headers: value ? { 'stripe-signature': value } : {},
      })
    )
  ).status
}

// Emulate PostgREST's atomic filtered updates, including a lost concurrent claim.
type Row = Record<string, unknown>
let rows: Record<string, Row[]>
const writes = vi.fn()
let failTable: string | null
let marker: string | undefined
function from(table: string) {
  const filters: ((r: Row) => boolean)[] = []
  let patch: Row | undefined
  const result = () => {
    if (failTable === table) return { data: null, error: { code: 'permission_denied' } }
    const hits = rows[table].filter((r) => filters.every((f) => f(r)))
    if (hits.length > 1) return { data: null, error: { code: 'PGRST116' } }
    const row = hits[0]
    if (row && patch) {
      writes(table, patch)
      Object.assign(row, patch)
    }
    return { data: row ? { ...row } : null, error: null }
  }
  const query = {
    select: () => query,
    eq: (k: string, v: unknown) => {
      filters.push((r) => r[k] === v)
      return query
    },
    is: (k: string) => {
      filters.push((r) => r[k] == null)
      return query
    },
    or: (condition: string) => {
      expect(condition).toContain('payment_id.eq.pi_test,')
      filters.push((r) => String(r.payment_id).startsWith('pi_test'))
      return query
    },
    update: (data: Row) => {
      patch = data
      return query
    },
    insert: (data: Row) => {
      if (rows[table].some((r) => r.id === data.id)) return { error: { code: '23505' } }
      rows[table].push(data)
      writes(table, data)
      return { error: null }
    },
    maybeSingle: result,
    single: result,
    then: (resolve: (v: unknown) => void) => resolve(result()),
  }
  return query
}
const formal = () => rows.fce_applications[0]
const payment = () => rows.aet_core_payments[0]
beforeEach(() => {
  vi.resetAllMocks()
  failTable = null
  marker = undefined
  rows = {
    fce_applications: [
      {
        id: 'app',
        status: 'submitted',
        payment_status: 'pending',
        payment_id: null,
        paid_at: null,
        due_amount: 100,
        email: 'payer@example.invalid',
      },
    ],
    aet_core_applications: [{ id: 'app', status: 'submitted', email: 'pre@example.invalid' }],
    aet_core_payments: [],
  }
  mock.client.mockResolvedValue({ from })
  mock.formal.mockImplementation(async () => ({ success: true, applicationData: { ...formal() } }))
  mock.pre.mockImplementation(async () => ({
    success: true,
    applicationData: { ...rows.aet_core_applications[0] },
  }))
  mock.email.mockResolvedValue({ success: true })
  mock.update.mockImplementation(async (_id, patch) => {
    marker = patch.metadata?.aet_app_confirmation
  })
  mock.retrieve.mockImplementation(async () => ({ metadata: { aet_app_confirmation: marker } }))
  mock.list.mockResolvedValue({ data: [checkout], has_more: false })
})
describe('Signed Stripe events at cutover', () => {
  it.each(['', 'invalid'])(
    'rejects missing or invalid signatures even with a migration tag %s',
    async (sig) => {
      expect(
        await post({ ...checkout, metadata: { source: 'legacy-formal-status' } }, completed, sig)
      ).toBe(400)
      expect(mock.client).not.toHaveBeenCalled()
    }
  )
  it('rejects a different Stripe mode', async () => {
    expect(await post(checkout, completed, undefined, true)).toBe(400)
    expect(mock.client).not.toHaveBeenCalled()
  })
  it.each([
    'aet-2026-production',
    'aet-formal-2026-production',
    'aet-2026-local',
    'aet-formal-2026-local',
  ])('leaves %s to the new site with either portal setting', async (pilot) => {
    try {
      for (const flag of ['true', 'false']) {
        vi.stubEnv('AET_MIGRATION_ENABLED', flag)
        for (const t of [completed, expired, 'checkout.session.async_payment_succeeded']) {
          expect(await post({ ...checkout, metadata: { pilot, applicationId: 'app' } }, t)).toBe(
            200
          )
        }
        expect(await post({ ...refund, metadata: { pilot } }, refunded)).toBe(200)
      }
    } finally {
      vi.unstubAllEnvs()
    }
    expect(mock.client).not.toHaveBeenCalled()
    expect(mock.formal).not.toHaveBeenCalled()
    expect(mock.pre).not.toHaveBeenCalled()
    expect(mock.update).not.toHaveBeenCalled()
    expect(mock.email).not.toHaveBeenCalled()
  })
  it('ignores new historical checkout and refund before legacy lookups', async () => {
    const metadata = { source: 'legacy-formal-status', receipt: 'receipt', legacy_id: 'app' }
    expect(await post({ metadata })).toBe(200)
    expect(await post({ ...refund, metadata }, refunded)).toBe(200)
    expect(mock.list).not.toHaveBeenCalled()
    expect(mock.client).not.toHaveBeenCalled()
  })
  it('resolves an unmarked charge from the original Checkout before touching shared data', async () => {
    mock.list.mockResolvedValue({
      data: [{ ...checkout, metadata: { pilot: 'aet-2026-production' } }],
    })
    expect(await post(refund, refunded)).toBe(200)
    expect(mock.client).not.toHaveBeenCalled()
  })
  it('acknowledges a legacy payment only once across concurrent and later retries', async () => {
    vi.stubEnv('AET_MIGRATION_ENABLED', 'true')
    try {
      expect(await Promise.all([post(), post()])).toEqual([200, 200])
      expect(await post()).toBe(200)
      expect(formal()).toMatchObject({
        status: 'processing',
        payment_status: 'paid',
        payment_id: 'pi_test',
        due_amount: 100,
      })
      expect(mock.email).toHaveBeenCalledTimes(1)
      expect(writes).toHaveBeenCalledTimes(1)
      expect(marker).toBe('sent')
    } finally {
      vi.unstubAllEnvs()
    }
  })
  it('a failed confirmation retries without applying the payment twice', async () => {
    mock.email.mockRejectedValueOnce(new Error('offline'))
    expect(await post()).toBe(500)
    expect(await post()).toBe(200)
    expect(await post()).toBe(200)
    expect(writes).toHaveBeenCalledTimes(1)
    expect(mock.email).toHaveBeenCalledTimes(2)
    expect(marker).toBe('sent')
  })
  it('does not resend a receipt from before migration or regress a released report', async () => {
    Object.assign(formal(), {
      payment_status: 'paid',
      status: 'completed',
      paid_at: '2026-01-01',
      payment_id: 'pi_test',
    })
    expect(await post()).toBe(200)
    expect(await post(checkout, expired)).toBe(200)
    expect(writes).not.toHaveBeenCalled()
    expect(mock.email).not.toHaveBeenCalled()
    expect(mock.update).not.toHaveBeenCalled()
  })
  it('marks a pending formal checkout expired without expiring a paid one', async () => {
    expect(await post(checkout, expired)).toBe(200)
    expect(formal().payment_status).toBe('expired')
    expect(await post()).toBe(200)
    expect(await post(checkout, expired)).toBe(200)
    expect(formal().payment_status).toBe('paid')
  })
  it('keeps previously issued links operational and idempotent', async () => {
    rows.aet_core_payments.push({
      id: 'plink',
      payment_status: 'pending',
      payment_id: null,
      due_amount: 100,
    })
    for (let i = 0; i < 2; i++) expect(await post({ ...checkout, payment_link: 'plink' })).toBe(200)
    expect(payment().payment_status).toBe('paid')
    expect(writes).toHaveBeenCalledTimes(1)
    expect(mock.formal).not.toHaveBeenCalled()
  })
  it('rechecks delayed payments using the original session', async () => {
    const delayed = { ...checkout, payment_status: 'unpaid' }
    mock.session.mockResolvedValueOnce(delayed).mockResolvedValueOnce(checkout)
    expect(await post(delayed)).toBe(500)
    expect(writes).not.toHaveBeenCalled()
    expect(await post(delayed)).toBe(200)
    expect(writes).toHaveBeenCalledTimes(1)
  })
  it('does not overwrite a competing settlement', async () => {
    Object.assign(formal(), { payment_status: 'paid', payment_id: 'pi_other' })
    expect(await post()).toBe(500)
    expect(writes).not.toHaveBeenCalled()
  })
  it('does not acknowledge failed data reads or writes', async () => {
    mock.formal.mockResolvedValueOnce({ success: false })
    expect(await post()).toBe(500)
    failTable = 'fce_applications'
    expect(await post()).toBe(500)
    expect(mock.email).not.toHaveBeenCalled()
  })
  it('keeps historical pre-evaluation payments separate from their application state', async () => {
    const pre = { ...checkout, metadata: { paymentType: 'degree-equivalency' } }
    expect(await post(pre)).toBe(200)
    expect(payment().payment_status).toBe('paid')
    expect(rows.aet_core_applications[0].status).toBe('processing')
    rows.aet_core_applications[0].status = 'completed'
    expect(await post(pre)).toBe(200)
    expect(await post(pre, expired)).toBe(200)
    expect(rows.aet_core_payments).toHaveLength(1)
    expect(rows.aet_core_applications[0]).toEqual({
      id: 'app',
      status: 'completed',
      email: 'pre@example.invalid',
    })
    expect(await post({ ...refund, refunded: true, amount_refunded: 10330 }, refunded)).toBe(200)
    expect(mock.update).toHaveBeenCalledExactlyOnceWith(
      'pi_test',
      { receipt_email: 'pre@example.invalid' },
      { idempotencyKey: 'aet-app-receipt-pi_test' }
    )
    expect(payment().payment_status).toBe('refunded')
    expect(rows.aet_core_applications[0]).toEqual({
      id: 'app',
      status: 'completed',
      email: 'pre@example.invalid',
    })
  })
  it('preserves a partial refund and a later full refund across stale events', async () => {
    await post()
    for (const amount_refunded of [2000, 2000, 1000, 3000]) {
      expect(await post({ ...refund, amount_refunded }, refunded)).toBe(200)
    }
    expect(formal().due_amount).toBe(71.17)
    expect(await post({ ...refund, refunded: true, amount_refunded: 10330 }, refunded)).toBe(200)
    expect(await post()).toBe(200)
    expect(await post(refund, refunded)).toBe(200)
    expect(formal().payment_status).toBe('refunded')
    expect(writes).toHaveBeenCalledTimes(4)
    expect(mock.email).toHaveBeenCalledTimes(1)
  })

  it('holds an unresolvable refund for retry instead of guessing its owner', async () => {
    mock.list.mockResolvedValue({ data: [], has_more: false })
    expect(await post(refund, refunded)).toBe(500)
    expect(mock.client).not.toHaveBeenCalled()
  })
  it('rejects a conflicting reference and missing payment evidence', async () => {
    expect(await post({ ...checkout, metadata: { applicationId: 'unrelated' } })).toBe(500)
    expect(await post({ ...checkout, amount_total: null })).toBe(500)
    expect(await post({ ...checkout, payment_intent: null })).toBe(500)
    expect(writes).not.toHaveBeenCalled()
    expect(mock.email).not.toHaveBeenCalled()
  })
  it('retries a pre-evaluation application update without charging or inserting again', async () => {
    const pre = { ...checkout, metadata: { paymentType: 'degree-equivalency' } }
    failTable = 'aet_core_applications'
    expect(await post(pre)).toBe(500)
    failTable = null
    expect(await post(pre)).toBe(200)
    expect(rows.aet_core_payments).toHaveLength(1)
    expect(rows.aet_core_applications[0].status).toBe('processing')
    expect(mock.update).toHaveBeenCalledTimes(1)
  })
  it('keeps a confirmation pending for review after the retry window', async () => {
    Object.assign(formal(), {
      payment_status: 'paid',
      paid_at: '2020-01-01',
      payment_id: 'pi_test',
    })
    marker = 'pending'
    expect(await post()).toBe(500)
    expect(mock.email).not.toHaveBeenCalled()
    expect(writes).not.toHaveBeenCalled()
  })
  it('fails closed on an ambiguous old payment or a database outage', async () => {
    const pre = { ...checkout, metadata: { paymentType: 'degree-equivalency' } }
    rows.aet_core_payments.push(
      { id: 'a', application_id: 'app' },
      { id: 'b', application_id: 'app' }
    )
    expect(await post(pre)).toBe(500)
    failTable = 'aet_core_payments'
    expect(await post(pre)).toBe(500)
    expect(writes).not.toHaveBeenCalled()
    expect(mock.update).not.toHaveBeenCalled()
  })
})
