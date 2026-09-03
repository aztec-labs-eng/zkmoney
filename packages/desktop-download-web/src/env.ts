/**
 * Whether this build shows FAQ entries that are still `draft`. True for `vite dev` and for any
 * build that sets `VITE_DOCS_SHOW_DRAFTS=true` — the CI workflow does for PR previews. Production
 * and staging build inside `vercel build`, which never sets it, so drafts are hidden unless a build
 * opts in. Missing or malformed means hidden: the failure mode is a preview without drafts, never a
 * production page with them.
 */
export const SHOW_DRAFTS: boolean =
  import.meta.env.DEV || import.meta.env.VITE_DOCS_SHOW_DRAFTS === "true"
