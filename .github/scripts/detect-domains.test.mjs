/**
 * Run: node --test .github/scripts/detect-domains.test.mjs
 *
 * A routing rule that never fires looks identical to a passing suite, so the rules that gate a
 * cross-package fence get asserted here rather than trusted.
 */

import assert from "node:assert/strict"
import { test } from "node:test"
import { computeFlags } from "./detect-domains.mjs"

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
