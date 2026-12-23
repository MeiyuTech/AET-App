// Read the switch on the server so pages and stale form submissions agree at cutover.
export function migrationEnabled() {
  return process.env.AET_MIGRATION_ENABLED === 'true'
}

export const migrationMessage =
  'Applications and payments have moved. Refresh this page to continue on the new website.'

export function requireLegacyApplications() {
  if (migrationEnabled()) throw new Error(migrationMessage)
}
