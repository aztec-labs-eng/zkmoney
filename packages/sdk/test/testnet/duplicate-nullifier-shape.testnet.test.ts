/**
 * U18 testnet E2E: capture the actual node duplicate-nullifier rejection
 * shape and pin it in `error-shapes.ts`.
 *
 * **Critical.** This is the test that sets what
 * `TxLifecycleService.startRace` matches against in production. Sandbox
 * vs testnet shape divergence is a known risk — if shapes differ,
 * `error-shapes.ts` must accept BOTH variants.
 *
 * Skipped when `TESTNET_NODE_URL` is absent.
 */
import { describe, it, beforeAll, afterAll, expect } from "vitest"

import { setupTestnet, skipUnlessTestnet } from "./setupTestnet.js"
import type { TestnetSetupResult } from "./setupTestnet.js"
import {
  TESTNET_DUPLICATE_NULLIFIER_MATCHER,
  DEFAULT_DUPLICATE_NULLIFIER_MATCHER,
} from "@obsidion/front-core"

describe.skipIf(skipUnlessTestnet())(
  "duplicate-nullifier shape — testnet E2E",
  () => {
    let setup: TestnetSetupResult

    beforeAll(async () => {
      setup = await setupTestnet()
    }, 5 * 60_000)

    afterAll(async () => {
      await setup?.teardown()
    })

    it.todo(
      "force the race to lose (send + wait for receipt + then proveCancel) " +
        "→ submit cancel → assert send rejects → capture err → " +
        "assert TESTNET_DUPLICATE_NULLIFIER_MATCHER(err) === true",
    )

    it.todo(
      "log the captured error fields (message, name, code, cause chain) to " +
        "test-results/testnet/duplicate-nullifier-shape.json so " +
        "error-shapes.ts can be updated with a structured matcher if a " +
        "string regex is no longer sufficient",
    )

    /**
     * If TESTNET_DUPLICATE_NULLIFIER_MATCHER returns false on the
     * captured err, the test must fail loudly — that's the signal to
     * update error-shapes.ts BEFORE merging. The default regex is
     * permissive but not exhaustive.
     */
  },
)
