/**
 * Run: node --test .github/scripts/detect-domains.test.mjs
 *
 * A routing rule that never fires looks identical to a passing suite, so the rules that gate a
 * cross-package fence get asserted here rather than trusted.
 */

import assert from "node:assert/strict"
import { test } from "node:test"
import { ALL, computeFlags, listChangedFiles } from "./detect-domains.mjs"

test("front-core/src/oxide sets backend, not just app", () => {
  const flags = computeFlags(["packages/front-core/src/oxide/loadOxideManifestTuple.ts"])

  // `backend` specifically: `app` already covers every front-core path, so asserting that would
  // pass on pre-existing behaviour while the account-service parity test stayed unreachable.
  assert.equal(flags.backend, true)
})

test("front-core outside src/oxide does not set backend", () => {
  const flags = computeFlags(["packages/front-core/src/storage/SIPADepositStore.ts"])

  assert.equal(flags.backend, false)
})

test("account-service sources set backend", () => {
  const flags = computeFlags(["packages/backend/account-service/src/profileBoot.ts"])

  assert.equal(flags.backend, true)
})

test("wallet report changes and the Postgres workflow run the report consent suite", () => {
  for (const file of [
    "packages/web-wallet/src/errors/shareErrorReport.ts",
    "packages/web-wallet/test/integration/reportButton.integration.tsx",
    ".github/workflows/ci-postgres.yml",
  ])
    assert.equal(computeFlags([file]).backend, true, file)
})

test("xmtp-bot and web-bench route to the sandbox job that has the sdk chain", () => {
  // Not ci-unit: both resolve @obsidion/sdk, whose dist needs the contract artifacts only
  // ci-sandbox's build-contracts job produces.
  assert.equal(computeFlags(["packages/cli/xmtp-bot/src/config.ts"]).sbx_profile_consumers, true)
  assert.equal(computeFlags(["packages/web-bench/src/bootConfig.ts"]).sbx_profile_consumers, true)
})

test("front-core routes to profile-consumers, which typechecks xmtp-bot against it", () => {
  assert.equal(computeFlags(["packages/front-core/src/index.ts"]).sbx_profile_consumers, true)
})

test("xmtp-bot and web-bench no longer book the whole unit matrix", () => {
  assert.equal(computeFlags(["packages/cli/xmtp-bot/src/config.ts"]).app, false)
  assert.equal(computeFlags(["packages/web-bench/src/bootConfig.ts"]).app, false)
})

test("the config-client leaf reaches every suite that consumes it", () => {
  // Four rules carry the leaf's path; a renamed rule that stops firing would look like a pass.
  const flags = computeFlags(["packages/config-client/src/client.ts"])

  assert.equal(flags.app, true)
  assert.equal(flags.backend, true)
  assert.equal(flags.sbx_profile_consumers, true)
  assert.equal(flags.sbx_web_wallet, true)
  assert.equal(flags.sbx_e2e, true)
})

test("the passkey leaf reaches every suite that consumes it", () => {
  const flags = computeFlags(["packages/passkey-web/src/policy/slotRule.ts"])

  assert.equal(flags.app, true)
  assert.equal(flags.wallet, true)
  assert.equal(flags.launch_campaign, true)
  assert.equal(flags.sbx_web_wallet, true)
  assert.equal(flags.sbx_e2e, true)
})

test("core reaches the launch campaign suite, which takes the PRF salt from it", () => {
  assert.equal(computeFlags(["packages/core/src/constants/index.ts"]).launch_campaign, true)
})

test("a docs-only change sets neither app nor backend", () => {
  const flags = computeFlags(["README.md", "docs/mobile/README.md"])

  assert.equal(flags.app, false)
  assert.equal(flags.backend, false)
})

test("the CI scripts with a node --test suite in ci-unit book that suite", () => {
  for (const f of [
    ".github/scripts/detect-domains.mjs",
    ".github/scripts/check-manifest-factory.sh",
    ".github/scripts/check-manifest-factory.test.mjs",
    ".github/scripts/publish-manifest.sh",
    ".github/scripts/publish-manifest.seed-envelope.test.mjs",
  ]) {
    assert.equal(computeFlags([f]).app, true, f)
  }
})

// ── listChangedFiles ─────────────────────────────────────────────────────────────────────
// `ci-draft` reaches ci.yml by workflow_dispatch, and a dispatch carries no diff of its own.
// Resolving the pull request at the dispatched SHA is what keeps a labelled draft to its own
// domains instead of booking every suite.

const stubGithub = ({ prs = [], files = [] } = {}) => ({
  paginate: async (_fn, params) => {
    assert.equal(params.pull_number, 7)
    return files.map((filename) => ({ filename }))
  },
  rest: {
    pulls: { listFiles: () => {} },
    repos: { listPullRequestsAssociatedWithCommit: async () => ({ data: prs }) },
  },
})

const dispatchContext = {
  eventName: "workflow_dispatch",
  sha: "abc123",
  repo: { owner: "o", repo: "r" },
}

test("a dispatch on a branch with an open pull request reads that request's files", async () => {
  const github = stubGithub({
    prs: [{ number: 7, state: "open", head: { sha: "abc123" } }],
    files: ["packages/web-wallet/src/App.tsx"],
  })

  assert.deepEqual(await listChangedFiles({ github, context: dispatchContext }), [
    "packages/web-wallet/src/App.tsx",
  ])
})

test("a stacked pull request that also contains the SHA does not shadow the dispatched one", async () => {
  const github = stubGithub({
    prs: [
      { number: 8, state: "open", head: { sha: "def456" } },
      { number: 7, state: "open", head: { sha: "abc123" } },
    ],
    files: ["packages/web-wallet/src/App.tsx"],
  })

  assert.deepEqual(await listChangedFiles({ github, context: dispatchContext }), [
    "packages/web-wallet/src/App.tsx",
  ])
})

test("a dispatch with nothing open, or a failed lookup, fails every flag open", async () => {
  const closedOnly = stubGithub({ prs: [{ number: 9, state: "closed", head: { sha: "abc123" } }] })
  assert.deepEqual(await listChangedFiles({ github: closedOnly, context: dispatchContext }), [ALL])

  const otherHead = stubGithub({ prs: [{ number: 8, state: "open", head: { sha: "def456" } }] })
  assert.deepEqual(await listChangedFiles({ github: otherHead, context: dispatchContext }), [ALL])

  const broken = stubGithub()
  broken.rest.repos.listPullRequestsAssociatedWithCommit = async () => {
    throw new Error("404")
  }
  assert.deepEqual(await listChangedFiles({ github: broken, context: dispatchContext }), [ALL])
})

test("metadata migration runs for its code, fixture, dependency and CI boundaries", () => {
  for (const path of [
    "packages/sdk/test/migration/interRollupMetadata.test.ts",
    "packages/sdk/src/services/MetadataMigrationService.ts",
    "packages/front-core/src/core/migration/MetadataMigrationController.ts",
    "packages/web-wallet/test/migrationDetectionMount.test.tsx",
    "packages/backend/oxide-relayer/run.sh",
    "packages/contracts/contracts/claim_fpc/src/main.nr",
    "vendor/oxide",
    ".github/workflows/ci.yml",
    ".github/workflows/ci-sandbox.yml",
    ".github/actions/build-dist-chain/action.yml",
    ".github/scripts/detect-domains.mjs",
  ])
    assert.equal(computeFlags([path]).sbx_metadata, true, path)
  assert.equal(computeFlags(["docs/state-migration/metadata-migration.md"]).sbx_metadata, false)
  assert.equal(computeFlags(["packages/paylink-web/src/App.tsx"]).sbx_metadata, false)
})
