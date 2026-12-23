// @vitest-environment node
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server'
import { NextRequest } from 'next/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { config, middleware } from './middleware'

const destination = 'https://www.americantranslationservice.com/admin/CRM'

function visit(path: string, method = 'GET') {
  return middleware(
    new NextRequest('https://app.americantranslationservice.com' + path, { method })
  )
}

afterEach(() => vi.unstubAllEnvs())

describe('Staff entry points during migration', () => {
  it.each([
    '/admin/CRM',
    '/admin/crm',
    '/admin/Crm',
    '/admin/CRM?source=preview&application=private',
    '/admin/login',
    '/admin/login?redirect=%2Fadmin%2FCRM',
    '/admin/login?redirect=https%3A%2F%2Fexample.org&token=private',
    '/admin/login?redirect=%2Fadmin%2FCRM%2Fimport-order&redirect=%2Fadmin%2FCRM',
    '/admin/login?redirect=%2Fadmin%2FCRM%2Fimport-order-extra',
    '/admin/CRM?redirect=%2Fadmin%2FCRM%2Fgpa-calculator',
  ])('redirects %s directly to the fixed CRM URL', (path) => {
    vi.stubEnv('AET_MIGRATION_ENABLED', 'true')
    expect(unstable_doesMiddlewareMatch({ config, url: path })).toBe(true)
    const response = visit(path)
    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe(destination)
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  })

  it('redirects HEAD without forwarding form submissions or unrelated routes', () => {
    vi.stubEnv('AET_MIGRATION_ENABLED', 'true')
    expect(visit('/admin/CRM', 'HEAD').headers.get('location')).toBe(destination)
    expect(visit('/admin/login', 'POST').headers.get('location')).toBeNull()
    for (const path of ['/api/users/login', '/admin/forgot', '/status', '/api/stripe/webhook']) {
      expect(visit(path).headers.get('location')).toBeNull()
    }
  })

  it.each(['create-payment-link', 'import-order', 'gpa-calculator', 'degree-equivalency-tool'])(
    'leaves %s and its own login flow on the old site',
    (tool) => {
      vi.stubEnv('AET_MIGRATION_ENABLED', 'true')
      const path = '/admin/CRM/' + tool
      expect(visit(path).headers.get('location')).toBeNull()
      expect(
        visit('/admin/login?redirect=' + encodeURIComponent(path)).headers.get('location')
      ).toBeNull()
    }
  )

  it.each([undefined, 'false'])('leaves both entries unchanged with flag %s', (flag) => {
    vi.stubEnv('AET_MIGRATION_ENABLED', flag)
    for (const path of ['/admin/CRM', '/admin/login']) {
      expect(visit(path).headers.get('location')).toBeNull()
    }
  })
})
