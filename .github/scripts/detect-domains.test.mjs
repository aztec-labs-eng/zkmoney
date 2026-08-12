/**
 * Routing tests for computeFlags.
 *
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

test("a docs-only change sets neither app nor backend", () => {
  const flags = computeFlags(["DESIGN.md", "docs/mobile/README.md"])

  assert.equal(flags.app, false)
  assert.equal(flags.backend, false)
})
