#!/usr/bin/env node
/**
 * Maps a changed-file list onto the domain flags ci.yml's `detect` job routes on.
 *
 * Two entry points: the default export for actions/github-script, and a CLI for checking
 * what a diff would trigger before pushing —
 *   git diff --name-only origin/next... | node .github/scripts/detect-domains.mjs
 */

import { pathToFileURL } from "node:url"

/** "We could not read the diff" — every flag fails open. */
export const ALL = "_all_"

/** listFiles pages at 100; past this we can't see the whole diff, so gating on it is unsafe. */
export const PAGE_BUDGET = 300

// ── Documentation ────────────────────────────────────────────────────────────────────────
// The repo's single doc exclusion, applied before any flag is computed. ci.yml cannot use
// `paths-ignore` instead: a filtered-out workflow never reports `ci / gate`, and branch
// protection strands the required check at "Expected" forever.

/** Top-level `docs/` is the documentation vault — its .obsidian config and stray .txt included. */
export const DOC_PREFIXES = ["docs/"]

/**
 * Markdown that a deployed page bundles at build time is that page's source, not vault prose: the
 * download page imports it with `?raw`, and its route/link tests read it. Editing one changes what
 * ships, so it must not be stripped before the flags are computed.
 */
export const BUNDLED_DOC_PATHS = [
  "packages/desktop-download-web/content/",
  "packages/web-wallet-desktop/USER-GUIDE.md",
  "packages/web-wallet-desktop/HOW-IT-WORKS.md",
]

export const isBundledDoc = (f) => BUNDLED_DOC_PATHS.some((p) => f.startsWith(p))

export const isDoc = (f) =>
  !isBundledDoc(f) && (/\.mdx?$/.test(f) || DOC_PREFIXES.some((p) => f.startsWith(p)))

export const stripDocs = (files) => (files.includes(ALL) ? files : files.filter((f) => !isDoc(f)))

// ── The domain table ─────────────────────────────────────────────────────────────────────

/** @param {string[]} rawFiles changed paths, or [ALL] @returns {Record<string, boolean>} */
export function computeFlags(rawFiles) {
  const files = stripDocs(rawFiles)

  const any = (...prefixes) => files.some((f) => prefixes.some((p) => f.startsWith(p)))
  const exact = (...names) => files.some((f) => names.includes(f))

  // Fail open on what can change every suite's inputs: a root manifest, a shared build script,
  // a dependency patch, or a diff too large to read. `.github/**` is deliberately absent — a
  // workflow or CI-script edit lands in nearly every PR of the CI stack, and catching it here
  // books the whole suite each time.
  // "We could not read the diff", shared by the three catch-alls below.
  const blind = files.includes(ALL) || files.length >= PAGE_BUDGET

  const all =
    blind ||
    any("scripts/", "patches/") ||
    exact("package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.json")

  // Mobile keeps its own catch-all: macos-15 minutes are the scarcest resource in the repo, so
  // only the parity suite's own definition earns a run, never a lockfile-adjacent CI edit.
  const allMobile =
    blind ||
    any(
      ".github/workflows/ci-bb-rn.yml",
      ".github/scripts/bbrn-",
      ".github/scripts/pick-ios-simulator.sh",
      ".github/scripts/select-xcode.sh",
    ) ||
    exact("pnpm-lock.yaml")

  // Terraform gets its own catch-all for the opposite reason to mobile's: `all` is true for a
  // lockfile or `patches/` edit, and `iac` assumes an AWS role and runs a plan.
  const allIac =
    blind ||
    any(
      "iac/modules/",
      ".github/workflows/ci-infra.yml",
      ".github/workflows/deploy-infra.yml",
      ".github/scripts/tf-check.sh",
      ".github/scripts/tf-plan.sh",
      ".github/scripts/tf-apply.sh",
    )

  return {
    // Unit + isolation suites (ci-unit.yml). The mobile wrappers and packages/mobile/package.json
    // are in scope because the nested workspace's pnpm.overrides map decides which sources the
    // vitest suite resolves (@obsidion/front-core -> front-core-mobile -> packages/front-core).
    app:
      all ||
      any(
        "packages/backend/",
        "packages/config-client/",
        "packages/passkey-web/",
        "packages/core/",
        "packages/sdk/",
        "packages/contracts/",
        "packages/mobile/wallet-mobile/",
        // The web wallet's CloudFront edge function has a node test in the unit workflow.
        "iac/modules/backend-tier/modules/web-wallet/function/",
        "packages/front-core/",
        "packages/mobile/obsidion/",
        "packages/mobile/noir/",
        "packages/mobile/patches/",
        "packages/mobile/scripts/",
        "packages/paylink-web/",
      ) ||
      exact(
        "packages/mobile/package.json",
        "packages/mobile/pnpm-lock.yaml",
        "packages/mobile/pnpm-workspace.yaml",
        ".github/scripts/detect-domains.mjs",
        ".github/scripts/detect-domains.test.mjs",
        ".github/scripts/check-manifest-factory.sh",
        ".github/scripts/check-manifest-factory.test.mjs",
        ".github/scripts/publish-manifest.sh",
        ".github/scripts/publish-manifest.seed-envelope.test.mjs",
      ),

    sdk:
      all ||
      any(
        "packages/sdk/",
        "packages/core/",
        "packages/contracts/",
        "packages/proving-progress/",
        "vendor/oxide",
      ),

    contracts: all || any("packages/contracts/", "vendor/oxide/noir-projects/"),

    wallet:
      all ||
      any(
        "packages/web-wallet/",
        "packages/design-system/",
        "packages/front-core/",
        "packages/passkey-web/",
      ),

    // The Electron launcher's fast checks (ci.yml's desktop-checks job: syntax + the
    // electron-free smoke test). Not a pnpm workspace member, so no other suite reaches it;
    // installer builds stay on release-web-wallet-desktop.yml's tag/dispatch cadence.
    desktop: all || any("packages/web-wallet-desktop/"),

    cloud_console:
      all ||
      any(
        "packages/cloud-console/",
        "packages/backend/cloud-console-api/",
        "packages/backend/zkmoney-api/",
        "packages/core/",
        "packages/front-core/",
        "packages/design-system/",
        "packages/sdk/",
        "packages/contracts/",
        "packages/proving-progress/",
        "vendor/oxide",
        "iac/modules/cloud-console",
        "iac/modules/lib/cloudfront-origin/",
        "iac/modules/lib/ecs-service/",
        "iac/cloud-console/",
        ".github/workflows/ci-cloud-console.yml",
        ".github/workflows/deploy-cloud-console.yml",
        "packages/backend/Dockerfile.cloud-console",
      ),

    // The desktop download page's typecheck + vite build (ci.yml's desktop-download-page-checks
    // job) — the only per-PR CI that reaches the package; deploys live on
    // deploy-desktop-download-web.yml. design-system is in scope because main.tsx bundles its
    // CSS + fonts via relative imports.
    desktop_download_page:
      all ||
      any(
        "packages/desktop-download-web/",
        "packages/design-system/",
        "packages/web-wallet-desktop/USER-GUIDE.md",
        "packages/web-wallet-desktop/HOW-IT-WORKS.md",
      ),

    // bb-rn parity on macos-15 (ci-bb-rn.yml) — the scarcest runner minutes in the repo, so this
    // list stays tight.
    mobile:
      allMobile ||
      any(
        "packages/mobile/aztec/bb-rn.js/",
        "packages/mobile/bb-rn-tester/",
        "packages/mobile/aztec/foundation/",
        "packages/contracts/contracts/alpha/alpha_account/Nargo.toml",
      ),

    // Drift guard (ci-drift-guards.yml).
    drift_pay:
      all ||
      any(
        "packages/contracts/contracts/paylink/",
        "packages/contracts/contracts/libs/paylink_note/",
        "packages/contracts/circuits/zkJWT/",
        "packages/core/src/constants/",
      ) ||
      exact(
        "packages/backend/src/deploy.ts",
        "packages/backend/scripts/check-paylink-freshness.ts",
        "packages/backend/src/checkPaylinkFreshness.test.ts",
        "packages/backend/package.json",
        "packages/core/package.json",
        "packages/contracts/package.json",
      ),

    // front-core/src/oxide is here because account-service duplicates front-core's manifest loader
    // (it cannot take the @aztec weight) and a parity test in the backend suite is what holds the two
    // together. Editing front-core must run that test, and `app` alone would not reach it.
    backend:
      all ||
      any(
        "packages/backend/",
        "packages/web-wallet/",
        "packages/cloud-console/",
        "packages/core/src/types/cloudConsole.ts",
        "packages/front-core/src/cloud-console/",
        ".github/workflows/ci-postgres.yml",
        "packages/config-client/",
        "packages/core/src/constants/",
        "packages/front-core/src/oxide/",
      ),

    // Routes core (the PRF salt) and the passkey-web leaf (the passkey ceremony and rules the
    // campaign runs). Its tests carry their own fresh-start migration coverage for both SQL
    // dialects (ci-launch-campaign.yml). tests/walletBridge.test.ts proves its bridge message
    // against the wallet's own validator and fixtures by relative path, so a change there must
    // run this suite too.
    launch_campaign:
      all ||
      any(
        "packages/launch-campaign-web/",
        "packages/core/",
        "packages/passkey-web/",
        "packages/web-wallet/src/bridge/",
      ),

    // Any terraform change. Wider than the root CI applies, because `check` validates the
    // account roots too — credential-free, and the only coverage they get.
    iac: allIac || any("iac/"),

    // ci-sandbox.yml gates each of its jobs on its own input. Only sdk-tests, fpc-helpers and
    // web-wallet-e2e start a sandbox; the rest are in that workflow for the contract artifact
    // and the sdk build chain, which is what `chain` below stands for.
    ...sandboxFlags(all, any, exact),
  }
}

/**
 * The sdk build chain every sandbox job but contracts-unit rebuilds:
 * proving-progress -> contracts -> build-oxide-tee (vendor/oxide) -> sdk, over @obsidion/core.
 */
function sandboxFlags(all, any, exact) {
  // The sandbox workflow defines every suite below and gates each on its own input, so a change to
  // it has to be exercised by all of them — nothing else books them for a CI-only change. Narrower
  // than the `.github/**` catch-all, which stays absent: editing another workflow books nothing.
  const sandboxCi = exact(".github/workflows/ci-sandbox.yml")

  const chain = any(
    "packages/core/",
    "packages/contracts/",
    "packages/sdk/",
    "packages/proving-progress/",
    "vendor/oxide",
  )
  // The config-client and passkey-web leaves are runtime dependencies of the web wallet: one
  // resolves the profile the e2e suite boots from, the other runs its passkey ceremonies, so a
  // leaf-only change has to reach the jobs that exercise that boot.
  const web = any(
    "packages/front-core/",
    "packages/web-wallet/",
    "packages/design-system/",
    "packages/config-client/",
    "packages/passkey-web/",
  )

  return {
    // vitest over packages/contracts/test — @obsidion/core and the artifact only. The class-id
    // suites pin ids of contracts compiled out of vendor/oxide, so a submodule bump reddens them.
    sbx_contracts_unit:
      sandboxCi || all || any("packages/contracts/", "packages/core/", "vendor/oxide"),

    // oidc-jwk-cron is imported by the sdk email-paylink suites (OidcKeyRegistryServer source).
    // No shard imports front-core — the vitest `src` alias serves test/testnet only.
    sbx_sdk: sandboxCi || all || chain || any("packages/backend/oidc-jwk-cron/"),

    // Reads packages/backend's src/, scripts/ and test/ — not the nine service sub-packages.
    sbx_fpc:
      sandboxCi ||
      all ||
      chain ||
      any("packages/backend/src/", "packages/backend/scripts/", "packages/backend/test/") ||
      exact(
        "packages/backend/package.json",
        "packages/backend/tsconfig.fpc.json",
        "packages/backend/vitest.unit.config.ts",
      ),

    // No @obsidion/web-ds dependency, so design-system does not reach it.
    sbx_front_core: sandboxCi || all || chain || any("packages/front-core/"),
    sbx_profile_consumers:
      sandboxCi ||
      all ||
      chain ||
      any(
        "packages/cli/xmtp-bot/",
        "packages/web-bench/",
        "packages/config-client/",
        // xmtp-bot imports front-core's built dist, and this job builds it for that reason — a
        // breaking export there must run the typecheck that catches it.
        "packages/front-core/",
      ),

    // @obsidion/web-ds is aliased to design-system source in vitest.config.ts and vite.config.ts.
    sbx_web_wallet: sandboxCi || all || chain || web,

    // sandbox:up starts anvil, an aztec node and seven backend services, so the whole backend
    // tree counts here — the only job for which it does. The workflow itself is named too: it
    // defines this suite, so a change to it has to be exercised by it, and nothing else books
    // the suite for a CI-only change. That is narrower than the `.github/**` catch-all above,
    // which stays absent on purpose.
    sbx_e2e: sandboxCi || all || chain || web || any("packages/backend/"),
  }
}

// ── IO ───────────────────────────────────────────────────────────────────────────────────

/** Every file in a pull request. paginate() returns the flattened item array, not a response. */
async function listPullRequestFiles({ github, context }, pull_number) {
  const items = await github.paginate(github.rest.pulls.listFiles, {
    owner: context.repo.owner,
    repo: context.repo.repo,
    pull_number,
    per_page: 100,
  })
  return items.map((f) => f.filename)
}

/**
 * pull_request: every file in the PR. push: every file across the whole pushed range — `next`
 * allows rebase merges, which push N commits, and comparing only the tip misses the first N-1.
 * workflow_dispatch: ci-draft.yml dispatches this workflow on a draft PR's branch, so resolve the
 * PR at the dispatched SHA and read its files. Without that a `ci-draft` label on a one-line PR
 * fails every flag open and books the whole suite, macos-15 parity and the infra plan included.
 */
export async function listChangedFiles({ github, context }) {
  if (context.eventName === "pull_request") {
    return listPullRequestFiles({ github, context }, context.payload.pull_request.number)
  }

  if (context.eventName === "workflow_dispatch") {
    try {
      const { data: prs } = await github.rest.repos.listPullRequestsAssociatedWithCommit({
        owner: context.repo.owner,
        repo: context.repo.repo,
        commit_sha: context.sha,
      })
      // A stacked PR above this one also contains the SHA; the dispatched ref resolves to this
      // PR's tip, so the head match picks the right one.
      const open = prs.find((p) => p.state === "open" && p.head.sha === context.sha)
      // A dispatch on a branch with no open PR is the manual backstop: run everything.
      if (open) return listPullRequestFiles({ github, context }, open.number)
    } catch {
      // The lookup failed — fall back to the catch-all rather than gate on a partial answer.
    }
    return [ALL]
  }

  const before = context.payload.before
  try {
    if (!before || /^0+$/.test(before)) throw new Error("no before SHA")
    const { data: cmp } = await github.rest.repos.compareCommitsWithBasehead({
      owner: context.repo.owner,
      repo: context.repo.repo,
      basehead: `${before}...${context.payload.after}`,
    })
    return (cmp.files || []).map((f) => f.filename)
  } catch {
    // Branch creation, or the compare failed — run everything.
    return [ALL]
  }
}

/** github-script entry point. */
export default async function detect({ github, context, core }) {
  const flags = computeFlags(await listChangedFiles({ github, context }))
  for (const [key, val] of Object.entries(flags)) {
    core.setOutput(key, val ? "true" : "false")
    core.info(`${key}: ${val}`)
  }
  return flags
}

// ── CLI ──────────────────────────────────────────────────────────────────────────────────

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const argv = process.argv.slice(2)
  let files = argv
  if (!files.length) {
    let buf = ""
    for await (const chunk of process.stdin) buf += chunk
    files = buf.split("\n").filter(Boolean)
  }
  console.error(`${files.length} changed, ${stripDocs(files).length} after the doc filter`)
  for (const [key, val] of Object.entries(computeFlags(files))) console.log(`${key}: ${val}`)
}
