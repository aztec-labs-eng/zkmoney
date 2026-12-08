/**
 * Whether this build shows FAQ entries that are still `draft`. True under `docusaurus start` and for
 * any build that sets `DOCS_SHOW_DRAFTS=true`; no deployed build sets it. Missing or malformed means
 * hidden: the failure mode is a local build without drafts, never a deployed page with them.
 */
export function showDrafts(env: Record<string, string | undefined>): boolean {
  return env.NODE_ENV === "development" || env.DOCS_SHOW_DRAFTS === "true"
}
