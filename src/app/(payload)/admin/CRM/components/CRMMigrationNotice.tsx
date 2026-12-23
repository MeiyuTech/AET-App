import { ArrowRight, ArrowUpRight, Calculator, FileInput, GraduationCap, Link2 } from 'lucide-react'
import { newCrmUrl } from '@/app/(frontend)/(aet-app)/utils/newWebsite'
import styles from '@/app/(frontend)/(aet-app)/components/MigrationNotice.module.css'

export const crmTools = [
  {
    href: '/admin/CRM/create-payment-link',
    label: 'Manually Create Payment Link',
    shortLabel: 'Standalone Payment Link',
    icon: Link2,
  },
  { href: '/admin/CRM/import-order', label: 'Import Orders', icon: FileInput },
  { href: '/admin/CRM/gpa-calculator', label: 'GPA Calculator', icon: Calculator },
  {
    href: '/admin/CRM/degree-equivalency-tool',
    label: 'Degree Equivalency AI Tester',
    shortLabel: 'Degree AI Tester',
    icon: GraduationCap,
  },
]

export default function CRMMigrationNotice() {
  return (
    <section className={`${styles.background} ${styles.crm}`} lang="en" aria-labelledby="crm-title">
      <div className={styles.card}>
        <div aria-hidden="true" className={styles.illustration} />
        <h1 id="crm-title">The AET CRM has moved</h1>
        <p className={styles.description}>
          Open the new CRM to manage applications and payments. Sign in with your staff account if
          prompted.
        </p>
        <div className={styles.actions}>
          <a className={styles.primary} href={newCrmUrl} rel="noreferrer">
            Open the new CRM
            <ArrowRight size={19} aria-hidden="true" />
          </a>
        </div>
        <nav className={styles.tools} aria-label="Tools on this site">
          <h2>Tools still available here</h2>
          <div>
            {crmTools.map(({ href, label, shortLabel, icon: Icon }) => (
              <a key={href} href={href} target="_blank" rel="noopener noreferrer">
                <Icon size={18} aria-hidden="true" />
                {shortLabel ?? label}
                <ArrowUpRight size={16} aria-hidden="true" />
              </a>
            ))}
          </div>
        </nav>
      </div>
    </section>
  )
}
