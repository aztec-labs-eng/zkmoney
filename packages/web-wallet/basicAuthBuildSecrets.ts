// Build-time credentials for the site gate, baked into the edge middleware bundle.
//
// KEEP BOTH EMPTY IN GIT. `deploy-web-wallet.yml` overwrites this file from the
// WEB_WALLET_BASIC_AUTH_{USER,PASS} repo secrets before `vercel build`, so a real value committed
// here would be both a leak and dead weight. Empty leaves the gate off, which is what local builds
// and `pnpm dev` want.
//
// Baked rather than read from Vercel project env because the edge function resolves `process.env` per
// request, and nothing in a prebuilt deploy carries CI's shell env there — the Build Output API's
// `.vc-config.json` exposes no `environment` for the `v8-worker` runtime. Baking also keeps the
// deployment self-contained: no dashboard state to drift from the repo. The values land only in
// `.vercel/output/functions`, never in `static`, so they are not served to a browser.

export const BASIC_AUTH_BUILD_USER = ""
export const BASIC_AUTH_BUILD_PASS = ""
