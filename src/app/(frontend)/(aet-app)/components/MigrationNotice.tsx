'use client'

import { ArrowRight } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useLanguage } from '@/contexts/LanguageContext'
import { newWebsiteUrl, type NoticeKind } from '../utils/newWebsite'
import styles from './MigrationNotice.module.css'

interface MigrationNoticeProps {
  kind: NoticeKind
  applicationId?: string
}

export default function MigrationNotice({ kind, applicationId }: MigrationNoticeProps) {
  const { locale } = useLanguage()
  const t = useTranslations('migration')
  const destination = newWebsiteUrl(locale, kind, applicationId)
  const isForm = kind === 'evaluation' || kind === 'pre-evaluation'
  const needsId = !isForm && kind !== 'home' && !destination.searchParams.has('applicationId')

  return (
    <section className={styles.background} lang={locale} aria-labelledby="migration-title">
      <div className={styles.card}>
        <div aria-hidden="true" className={styles.illustration} />
        <h1 id="migration-title">{t(`${kind}.title`)}</h1>
        <p className={styles.description}>{t(`${kind}.${needsId ? 'lookup' : 'description'}`)}</p>
        <div className={styles.actions}>
          <a className={styles.primary} href={destination.href} rel="noreferrer">
            {t(`${kind}.action`)}
            <ArrowRight size={19} aria-hidden="true" />
          </a>
          {kind === 'home' && (
            <a
              className={styles.secondary}
              href={newWebsiteUrl(locale, 'status').href}
              rel="noreferrer"
            >
              {t('checkStatus')}
            </a>
          )}
        </div>
        {isForm && (
          <p className={styles.existing}>
            {t('alreadyApplied')}{' '}
            <a href={newWebsiteUrl(locale, 'status').href} rel="noreferrer">
              {t('checkStatus')}
            </a>
          </p>
        )}
      </div>
    </section>
  )
}
