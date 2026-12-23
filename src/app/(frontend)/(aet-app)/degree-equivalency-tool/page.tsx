import MigrationNotice from '@/app/(frontend)/(aet-app)/components/MigrationNotice'
import { migrationEnabled } from '@/app/(frontend)/(aet-app)/utils/migration'
import DegreeEquivalencyIntro from './DegreeEquivalencyIntro'

export const dynamic = 'force-dynamic'

export default function Page() {
  return migrationEnabled() ? <MigrationNotice kind="pre-evaluation" /> : <DegreeEquivalencyIntro />
}
