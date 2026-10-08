import path from "node:path"
import { fileURLToPath } from "node:url"
import { captureTutorial, REPO } from "../_kit/lib/capture.mjs"
import { startViteServer, freePort } from "../_kit/lib/devserver.mjs"

/**
 * Create a zk.money account — the launch-campaign journey end to end:
 * pick a tag on the campaign site, watch it reserve, then the wallet's
 * /claim hand-off takes the passkey + first deposit to a ready wallet.
 *
 * Tier 1 capture — the campaign runs on a local vite dev server whose /api
 * calls answer from route stubs (availability, session, metrics), and the
 * wallet runs `?demo=` fixtures on the ui-capture server. No real account,
 * passkey, chain or service is touched; L1/service calls die at the
 * `*.ui-capture.invalid` sentinel (see shots/report.json → sentinelBlocked).
 *
 *   node capture.mjs            # capture beats + frames into .frames/, shots/
 *   node capture.mjs --mobile   # 390x844 phone-layout variant
 *
 * Then edit spec.js and `bash ../_kit/tools/build.sh .`
 */
const dir = path.dirname(fileURLToPath(import.meta.url))
const mobile = process.argv.includes("--mobile")
const campaignPort = await freePort()
const campaign = await startViteServer(path.join(REPO, "packages/launch-campaign-web"), {
  port: campaignPort,
  env: {
    // Fire-and-forget pings land on the dev origin's own /svc/usage proxy,
    // where a stub answers 204 — the only local URL the metrics policy takes.
    VITE_ZKMONEY_API_URL: `http://127.0.0.1:${campaignPort}/svc/usage`,
    VITE_ENABLE_DEV_TOOLS: "false",
  },
})

try {
  await captureTutorial(dir, {
    scenario: "onboarding",
    allowedOrigins: [campaign.origin],
    routeStubs: [
      // Broad first, specific last: Playwright matches newest handlers first.
      { url: `${campaign.origin}/api/**`, status: 204 },
      { url: `${campaign.origin}/svc/usage/**`, status: 204 },
      { url: `${campaign.origin}/api/registration/available**`, json: { status: "available" } },
    ],
    variant: mobile ? "mobile" : null,
    viewport: mobile ? { width: 390, height: 844 } : { width: 1920, height: 1080 },
    deviceScaleFactor: mobile ? 3 : 2, // 3840x2160 stills desktop, 1170x2532 mobile
    segments: [
      {
        origin: campaign.origin,
        bootstrap: "/",
        ready: { selector: ".lcw-landing" },
        steps: [
          // Dev builds show the dev-panel gear (import.meta.env.DEV always
          // enables it) — hide it; it is not product UI.
          {
            action: "eval",
            fn: () => {
              const s = document.createElement("style")
              s.textContent = ".lcw-dev__toggle,.lcw-dev{display:none!important}"
              document.head.appendChild(s)
            },
          },
          { beat: "landing", note: "campaign landing, coin ring backdrop" },
          { action: "click", role: "button", name: "Choose your tag" },
          { action: "waitFor", selector: ".lcw-field__raw" },
          { action: "wait", ms: 700 },
          { beat: "tag", note: "choose-your-tag sheet" },
          { action: "type", selector: ".lcw-field__raw", value: "demo" },
          { action: "waitFor", text: "Tag available" },
          { action: "wait", ms: 700 },
          { beat: "available", note: "live availability tick" },
          // On desktop the campaign walks a laptop through its phone-steps
          // sheet before the ceremony; the wallet runs the real ceremony after
          // hand-off, so the take ends here and the wallet picks it up.
          ...(mobile
            ? []
            : [
                { action: "click", role: "button", name: "Continue" },
                // Cut here, not when the sheet lands: settle: false keeps the
                // marker at the click, so the skipped segment drops the
                // "Checking your phone…" busy state and the entrance animation.
                { beat: "handoff", settle: false },
                { action: "waitFor", testId: "phone-steps" },
                // The beat's own settle() waits out the sheet's entrance
                // animation — an extra wait here only delays the caption cut.
                { beat: "phone", note: "passkey explainer sheet" },
              ]),
        ],
      },
      {
        // The campaign's real hand-off deep-links /claim/:handle — the tag
        // arrives prefilled and the availability probe runs on mount.
        bootstrap: "/claim/demo?demo=onboarding",
        ready: { selector: ".ww-invite" },
        steps: [
          { action: "wait", ms: 2400 }, // probe resolves against the fixture
          { beat: "claim-entry", note: "wallet picks up the reserved tag" },
          { action: "click", testId: "unlock-access" },
          { action: "wait", ms: 1800 },
          { beat: "claim", note: "instant-access claim card" },
          { action: "click", role: "button", name: "Deposit $", exact: false },
          { action: "wait", ms: 1500 },
          { beat: "passkey", note: "passkey choice card" },
          { action: "goto", path: "/claim?demo=onboarding&mock=deposit&handle=demo" },
          { action: "waitFor", selector: ".ww-invite" },
          { action: "wait", ms: 900 },
          { beat: "reg-deposit", note: "claim deposit panel, fresh L1 address" },
          { action: "goto", path: "/claim?demo=onboarding&mock=funded&handle=demo" },
          { action: "waitFor", selector: ".ww-invite" },
          { action: "wait", ms: 900 },
          { beat: "funded", note: "deposit received" },
          { action: "goto", path: "/?demo=funded" },
          { action: "waitFor", selector: ".ww-shell" },
          { action: "wait", ms: 900 },
          { beat: "home", note: "home with money, deposit in history" },
        ],
      },
    ],
  })
} finally {
  campaign.close()
}
