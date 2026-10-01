/**
 * Where the campaign sends readers for anything it does not host itself.
 *
 * The campaign has no path routing, so these are absolute links to the docs host — which is also
 * the canonical one, so a reader who lands there is where the pages say they should be.
 */
export const DOCS_URL = "https://docs.zk.money"
export const TERMS_URL = `${DOCS_URL}/terms`
export const PRIVACY_POLICY_URL = `${DOCS_URL}/privacy-policy`
export const PASSKEYS_DOCS_URL = `${DOCS_URL}/docs/passkeys`
