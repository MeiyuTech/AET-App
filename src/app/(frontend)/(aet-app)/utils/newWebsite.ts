import type { Locale } from '@/i18n'
import { z } from 'zod'

const origin = 'https://www.americantranslationservice.com'
// Staff pages always use the unprefixed English route.
export const newCrmUrl = new URL('/admin/CRM', origin).href

const prefixes = { en: '', zh: '/zh', es: '/es' }
const applicationIdSchema = z.string().uuid()

export type NoticeKind =
  | 'home'
  | 'evaluation'
  | 'pre-evaluation'
  | 'status'
  | 'results'
  | 'checkout'

export function newWebsiteUrl(locale: Locale, kind: NoticeKind, applicationId?: unknown) {
  const apply = kind === 'home' || kind === 'evaluation' || kind === 'pre-evaluation'
  const url = new URL(prefixes[locale] + (apply ? '/application' : '/status'), origin)
  if (kind === 'evaluation' || kind === 'pre-evaluation') {
    url.searchParams.set('service', kind)
  } else if (!apply) {
    // Rebuild the URL from an allowlist. Next passes repeated query keys as an array.
    const id = applicationIdSchema.safeParse(applicationId)
    if (id.success) url.searchParams.set('applicationId', id.data)
  }
  return url
}
