import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { redirect } from 'next/navigation'
import CRMPage from './page'

const auth = vi.hoisted(() => vi.fn())
vi.mock('payload', () => ({ getPayload: async () => ({ auth }) }))
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('next/navigation', () => ({
  redirect: vi.fn(() => {
    throw new Error('Login required')
  }),
}))
vi.mock('@/app/(frontend)/(aet-app)/components/ApplicationsTable', () => ({ default: () => null }))
vi.mock('@/app/(frontend)/(aet-app)/components/PaymentsTable', () => ({ default: () => null }))
vi.mock('@/app/(frontend)/(aet-app)/components/DegreeEquivalencyTable', () => ({
  default: () => null,
}))

const tools = [
  '/admin/CRM/create-payment-link',
  '/admin/CRM/import-order',
  '/admin/CRM/gpa-calculator',
  '/admin/CRM/degree-equivalency-tool',
]

async function renderPage(signedIn: boolean) {
  const user = signedIn ? { email: 'staff@example.org' } : null
  auth.mockResolvedValue({ user })
  const main = document.createElement('main')
  main.innerHTML = renderToStaticMarkup(await CRMPage())
  return main
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe('Legacy CRM homepage', () => {
  it.each(['true', 'false'])('keeps the login gate with migration set to %s', async (flag) => {
    vi.stubEnv('AET_MIGRATION_ENABLED', flag)
    await expect(renderPage(false)).rejects.toThrow('Login required')
    expect(redirect).toHaveBeenCalledWith('/admin/login?redirect=%2Fadmin%2FCRM')
  })

  it('shows the new staff destination and the four old tools without exposing account details', async () => {
    vi.stubEnv('AET_MIGRATION_ENABLED', 'true')
    const main = await renderPage(true)
    const links = Array.from(main.querySelectorAll('a'))
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      'https://www.americantranslationservice.com/admin/CRM',
      ...tools,
    ])
    expect(links[0].rel).toContain('noreferrer')
    expect(main.querySelector('[role="tablist"]')).toBeNull()
    expect(main.textContent).not.toContain('staff@example.org')
  })

  it('keeps the existing dashboard and tools by default', async () => {
    vi.stubEnv('AET_MIGRATION_ENABLED', undefined)
    const main = await renderPage(true)
    expect(main.querySelector('[role="tablist"]')).not.toBeNull()
    expect(Array.from(main.querySelectorAll('a'), (link) => link.getAttribute('href'))).toEqual(
      tools
    )
  })
})
