import { NextIntlClientProvider } from 'next-intl'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import UscisPage from './page'

vi.mock('next-intl/server', () => ({ getTranslations: vi.fn() }))
vi.mock('../components/FCEApplicationForm', () => ({ default: () => <form /> }))
vi.mock('@/contexts/LanguageContext', () => ({
  useLanguage: () => ({ locale: language.current }),
}))

const language = vi.hoisted(() => ({ current: 'en' }))

afterEach(() => vi.unstubAllEnvs())

it.each(['en', 'zh', 'es'])(
  'shows the formal migration notice for USCIS bookmarks in %s',
  async (locale) => {
    vi.stubEnv('AET_MIGRATION_ENABLED', 'true')
    language.current = locale
    const { migration } = await import(`../../../../../messages/${locale}.json`)
    const page = document.createElement('main')
    page.innerHTML = renderToStaticMarkup(
      <NextIntlClientProvider locale={locale} messages={{ migration }} timeZone="UTC">
        <UscisPage />
      </NextIntlClientProvider>
    )

    const base =
      'https://www.americantranslationservice.com' + (locale === 'en' ? '' : '/' + locale)
    expect(page.querySelector('h1')?.textContent).toBe(migration.evaluation.title)
    expect(Array.from(page.querySelectorAll('a'), (link) => link.href)).toEqual([
      base + '/application?service=evaluation',
      base + '/status',
    ])
    expect(page.querySelector('form')).toBeNull()
  }
)
