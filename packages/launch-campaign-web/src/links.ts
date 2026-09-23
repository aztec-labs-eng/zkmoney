/**
 * Where the campaign sends readers for anything it does not host itself.
 *
 * The campaign has no path routing, so these are absolute links to the docs host — which is also
 * the canonical one, so a reader who lands there is where the pages say they should be. The docs
 * host's root redirects to `/docs`, so the documentation link names `/docs` outright; the legal
 * pages are top-level on that host, not under `/docs`.
 */
export const DOCS_ORIGIN = "https://docs.zk.money"
export const DOCS_URL = `${DOCS_ORIGIN}/docs`
export const TERMS_URL = `${DOCS_ORIGIN}/terms`
export const PRIVACY_POLICY_URL = `${DOCS_ORIGIN}/privacy-policy`
