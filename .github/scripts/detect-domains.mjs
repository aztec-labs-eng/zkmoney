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

export const isDoc = (f) => /\.mdx?$/.test(f) || DOC_PREFIXES.some((p) => f.startsWith(p))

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
  const all =
    files.includes(ALL) ||
    files.length >= PAGE_BUDGET ||
    any("scripts/", "patches/") ||
    exact("package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.json")

  // Mobile keeps its own catch-all: macos-15 minutes are the scarcest resource in the repo, so
  // only the parity suite's own definition earns a run, never a lockfile-adjacent CI edit.
  const allMobile =
    files.includes(ALL) ||
    files.length >= PAGE_BUDGET ||
    any(
      ".github/workflows/ci-bb-rn.yml",
      ".github/scripts/bbrn-",
      ".github/scripts/pick-ios-simulator.sh",
      ".github/scripts/select-xcode.sh",
    ) ||
    exact("pnpm-lock.yaml")

  return {
    // Unit + isolation suites (ci-unit.yml). The mobile wrappers and packages/mobile/package.json
    // are in scope because the nested workspace's pnpm.overrides map decides which sources the
    // vitest suite resolves (@obsidion/front-core -> front-core-mobile -> packages/front-core).
    app:
      all ||
      any(
        "packages/backend/",
        "packages/core/",
        "packages/sdk/",
        "packages/contracts/",
        "packages/mobile/wallet-mobile/",
        "packages/front-core/",
        "packages/mobile/obsidion/",
        "packages/mobile/noir/",
        "packages/mobile/patches/",
        "packages/mobile/scripts/",
      ) ||
      exact(
        "packages/mobile/package.json",
        "packages/mobile/pnpm-lock.yaml",
        "packages/mobile/pnpm-workspace.yaml",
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

    wallet: all || any("packages/web-wallet/", "packages/design-system/", "packages/front-core/"),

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

    // Drift guards (ci-drift-guards.yml), one flag per job so a paylink edit doesn't pay for the
    // 30-minute nargo+bb VK rebuild and vice versa.
    drift_vk:
      all ||
      any(
        "packages/contracts/circuits/app_attest_chain/",
        "packages/contracts/contracts/libs/app_attest_chain/",
        "packages/core/src/constants/",
        "packages/sdk/scripts/app-attest/",
      ) ||
      exact("packages/sdk/package.json", "packages/contracts/package.json"),

    drift_pay:
      all ||
      any(
        "packages/contracts/contracts/paylink/",
        "packages/contracts/contracts/libs/paylink_note/",
        "packages/contracts/circuits/zkJWT/",
        "packages/core/src/constants/",
      ) ||
      exact(
        "packages/backend/address-registry/deployed-contracts.json",
        "packages/backend/src/deploy.ts",
        "packages/backend/scripts/check-paylink-freshness.ts",
        "packages/backend/src/checkPaylinkFreshness.test.ts",
        "packages/backend/package.json",
        "packages/core/package.json",
        "packages/contracts/package.json",
      ),

    backend: all || any("packages/backend/", "packages/core/src/constants/"),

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
  const chain = any(
    "packages/core/",
    "packages/contracts/",
    "packages/sdk/",
    "packages/proving-progress/",
    "vendor/oxide",
  )
  const web = any("packages/front-core/", "packages/web-wallet/", "packages/design-system/")

  return {
    // vitest over packages/contracts/test — @obsidion/core and the artifact only. The class-id
    // suites pin ids of contracts compiled out of vendor/oxide, so a submodule bump reddens them.
    sbx_contracts_unit: all || any("packages/contracts/", "packages/core/", "vendor/oxide"),

    // email-registry is a live dependency: the job loads its schema and starts the service before
    // any shard runs. No shard imports front-core — the vitest `src` alias serves test/testnet only.
    sbx_sdk: all || chain || any("packages/backend/email-registry/"),

    // Reads packages/backend's src/, scripts/ and test/ — not the nine service sub-packages.
    sbx_fpc:
      all ||
      chain ||
      any("packages/backend/src/", "packages/backend/scripts/", "packages/backend/test/") ||
      exact(
        "packages/backend/package.json",
        "packages/backend/tsconfig.fpc.json",
        "packages/backend/vitest.unit.config.ts",
      ),

    // No @obsidion/web-ds dependency, so design-system does not reach it.
    sbx_front_core: all || chain || any("packages/front-core/"),

    // @obsidion/web-ds is aliased to design-system source in vitest.config.ts and vite.config.ts.
    sbx_web_wallet: all || chain || web,

    // sandbox:up starts anvil, an aztec node and seven backend services, so the whole backend
    // tree counts here — the only job for which it does.
    sbx_e2e: all || chain || web || any("packages/backend/"),
  }
}

// ── Terraform roots ──────────────────────────────────────────────────────────────────────
// ci-infra.yml plans what this names, so a staging/app edit must not reach prod/core. The
// policy per root — who plans it, which environment gates its apply — stays in
// .github/scripts/iac-roots.sh; only the paths are duplicated here.

/** ci-infra.yml has one job per entry, keyed off the flag this derives — see iac-jobs-check.mjs. */
export const IAC_ROOTS = [
  "iac/envs/staging/core",
  "iac/envs/staging/app",
  "iac/envs/prod/core",
  "iac/envs/prod/app",
]

/** Anything that can change every root's plan. Deliberately not the blanket `all`: that is
 *  true for any `scripts/` or `patches/` edit, which would assume an AWS role for nothing. */
const IAC_SHARED = [
  "iac/modules/",
  ".github/workflows/ci-infra.yml",
  ".github/workflows/deploy-infra.yml",
  ".github/scripts/iac-roots.sh",
  ".github/scripts/tf-plan-summary.sh",
  ".github/scripts/tf-plan-comment.sh",
]

/** @param {string[]} rawFiles @returns {string[]} the roots this diff reaches */
/** "iac/envs/staging/core" -> "iac_staging_core"; ci-infra.yml's input names derive the same way. */
export const iacFlag = (root) => `iac_${root.split("/").slice(2).join("_")}`

export function iacRoots(rawFiles) {
  const files = stripDocs(rawFiles)
  const blind = files.includes(ALL) || files.length >= PAGE_BUDGET
  const shared = files.some((f) => IAC_SHARED.some((p) => f === p || f.startsWith(p)))
  if (blind || shared) return IAC_ROOTS
  return IAC_ROOTS.filter((r) => files.some((f) => f.startsWith(r + "/")))
}

// ── IO ───────────────────────────────────────────────────────────────────────────────────

/**
 * pull_request: every file in the PR. push: every file across the whole pushed range — `next`
 * allows rebase merges, which push N commits, and comparing only the tip misses the first N-1.
 */
export async function listChangedFiles({ github, context }) {
  if (context.eventName === "pull_request") {
    // paginate() returns the flattened item array, not a response object.
    const items = await github.paginate(github.rest.pulls.listFiles, {
      owner: context.repo.owner,
      repo: context.repo.repo,
      pull_number: context.payload.pull_request.number,
      per_page: 100,
    })
    return items.map((f) => f.filename)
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
  const files = await listChangedFiles({ github, context })
  const flags = computeFlags(files)
  for (const [key, val] of Object.entries(flags)) {
    core.setOutput(key, val ? "true" : "false")
    core.info(`${key}: ${val}`)
  }
  const reached = iacRoots(files)
  const iac = Object.fromEntries(IAC_ROOTS.map((r) => [iacFlag(r), reached.includes(r)]))
  for (const [key, val] of Object.entries(iac)) {
    core.setOutput(key, val ? "true" : "false")
    core.info(`${key}: ${val}`)
  }
  return { ...flags, ...iac }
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
  const reached = iacRoots(files)
  for (const r of IAC_ROOTS) console.log(`${iacFlag(r)}: ${reached.includes(r)}`)
}
