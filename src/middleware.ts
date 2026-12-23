import { NextResponse, type NextRequest } from 'next/server'
import { migrationEnabled } from './app/(frontend)/(aet-app)/utils/migration'
import { newCrmUrl } from './app/(frontend)/(aet-app)/utils/newWebsite'
import { crmTools } from './app/(payload)/admin/CRM/tools'

// Intercept navigation before Payload initializes or renders the legacy login form.
export function middleware(request: NextRequest) {
  if (!migrationEnabled() || !['GET', 'HEAD'].includes(request.method)) {
    return NextResponse.next()
  }

  const { pathname, searchParams } = request.nextUrl
  const path = pathname.replace(/\/$/, '').toLowerCase()
  if (path !== '/admin/login' && path !== '/admin/crm') return NextResponse.next()

  // Only an exact return path for a retained tool may use the old login.
  const returnPaths = searchParams.getAll('redirect')
  if (
    path === '/admin/login' &&
    returnPaths.length === 1 &&
    crmTools.some(({ href }) => href === returnPaths[0])
  ) {
    return NextResponse.next()
  }

  return NextResponse.redirect(newCrmUrl, {
    status: 307,
    headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' },
  })
}

// Next matches paths case-sensitively. Check the entry name above for older bookmarks.
export const config = { matcher: '/admin/:entry' }
