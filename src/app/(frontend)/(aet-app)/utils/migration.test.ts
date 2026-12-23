// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { POST as createCheckout } from '../api/stripe/create-payment/route'
import { POST as createPreEvaluationCheckout } from '../api/stripe/create-degree-equivalency-payment/route'
import { POST as createLink } from '../api/stripe/create-payment-link/route'
import { submitAETApplication, submitAETCoreApplication } from './actions'
import { migrationEnabled, migrationMessage } from './migration'
import { newWebsiteUrl } from './newWebsite'
import { getStripeConfig } from './stripe/config'
import { postStripeSession } from './stripe/session'
import { createClient } from './supabase/server'

vi.mock('./email/actions', () => ({}))
vi.mock('./stripe/config', () => ({ getStripeConfig: vi.fn() }))
vi.mock('./supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('stripe', () => ({
  Stripe: class {
    products = { create: async () => ({ id: 'product' }) }
    prices = { create: async () => ({ id: 'price' }) }
    paymentLinks = { create: async () => ({ id: 'link', url: 'https://example.org/pay' }) }
  },
}))

const origin = 'https://www.americantranslationservice.com'
const applicationId = '11111111-2222-4333-8444-555555555555'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe('Migration destinations', () => {
  it.each(['en', 'zh', 'es'] as const)('uses the correct service and locale for %s', (locale) => {
    const base = locale === 'en' ? origin : origin + '/' + locale
    expect(newWebsiteUrl(locale, 'home', applicationId).href).toBe(base + '/application')
    for (const kind of ['evaluation', 'pre-evaluation'] as const) {
      expect(newWebsiteUrl(locale, kind, applicationId).href).toBe(
        base + '/application?service=' + kind
      )
    }
    for (const kind of ['status', 'checkout', 'results'] as const) {
      expect(newWebsiteUrl(locale, kind, applicationId).href).toBe(
        base + '/status?applicationId=' + applicationId
      )
    }
  })

  it('falls back to the lookup form for missing, duplicate, or malformed IDs', () => {
    for (const id of [
      undefined,
      '',
      [applicationId, applicationId],
      applicationId + '&next=other',
      'invalid',
    ]) {
      expect(newWebsiteUrl('zh', 'status', id).href).toBe(origin + '/zh/status')
    }
  })
})

function request(id: string | null) {
  return new Request('http://localhost', {
    method: 'POST',
    body: JSON.stringify({ applicationId: id, amount: 1 }),
  })
}

describe('Legacy submissions and payments', () => {
  it('only enables the migration on explicit opt-in', () => {
    for (const value of [undefined, 'false', '0', '1']) {
      vi.stubEnv('AET_MIGRATION_ENABLED', value)
      expect(migrationEnabled()).toBe(false)
    }
    vi.stubEnv('AET_MIGRATION_ENABLED', 'true')
    expect(migrationEnabled()).toBe(true)
  })

  it('blocks stale tabs before any database or payment calls', async () => {
    vi.stubEnv('AET_MIGRATION_ENABLED', 'true')
    for (const post of [createCheckout, createPreEvaluationCheckout, createLink]) {
      const response = await post(request(applicationId))
      expect(response.status).toBe(410)
      expect(await response.json()).toEqual({ error: migrationMessage })
    }
    await expect(postStripeSession({ applicationId, priceId: 'price' })).rejects.toThrow(
      migrationMessage
    )
    await expect(
      submitAETApplication({} as Parameters<typeof submitAETApplication>[0])
    ).rejects.toThrow(migrationMessage)
    await expect(
      submitAETCoreApplication({} as Parameters<typeof submitAETCoreApplication>[0])
    ).rejects.toThrow(migrationMessage)
    expect(getStripeConfig).not.toHaveBeenCalled()
    expect(createClient).not.toHaveBeenCalled()
  })

  it.each([
    ['true', null],
    ['true', ''],
    ['false', applicationId],
  ] as const)('preserves allowed CRM links with switch %s and ID %s', async (enabled, id) => {
    vi.stubEnv('AET_MIGRATION_ENABLED', enabled)
    vi.mocked(getStripeConfig).mockResolvedValue({
      mode: 'test',
      secretKey: 'test',
      webhookSecret: 'test',
    })
    const insert = vi.fn().mockResolvedValue({ error: null })
    vi.mocked(createClient).mockResolvedValue({ from: () => ({ insert }) } as unknown as Awaited<
      ReturnType<typeof createClient>
    >)
    const response = await createLink(request(id))
    expect(response.status).toBe(200)
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ application_id: id || null }))
  })
})
