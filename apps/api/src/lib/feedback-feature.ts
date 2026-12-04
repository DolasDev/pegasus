// ---------------------------------------------------------------------------
// Feedback (magic-link surveys) link helpers. The feature's FEEDBACK_ENABLED
// master switch was retired once it was on in staging and prod.
// ---------------------------------------------------------------------------

/** Public base URL of the tenant SPA — used to build the capability link at mint. */
export function feedbackWebBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return (env['FEEDBACK_PUBLIC_WEB_URL'] ?? '').replace(/\/+$/, '')
}

/** Build the public capability URL a respondent opens for a given token. */
export function feedbackUrl(token: string, env: NodeJS.ProcessEnv = process.env): string {
  return `${feedbackWebBaseUrl(env)}/f/${token}`
}
