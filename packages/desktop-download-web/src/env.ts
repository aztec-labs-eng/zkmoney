/**
 * Whether this build shows FAQ entries that are still `draft`. True for `vite dev` and for any
 * build that sets `VITE_DOCS_SHOW_DRAFTS=true`; no deployed build sets it. Missing or malformed
 * means hidden: the failure mode is a local build without drafts, never a deployed page with them.
 */
export const SHOW_DRAFTS: boolean =
  import.meta.env.DEV || import.meta.env.VITE_DOCS_SHOW_DRAFTS === "true"
