/**
 * v4 → v5 alpha-account migration suite (v5 side).
 *
 * Runs against the dual-rollup harness (`test/migration/harness`, overridable via
 * `MIGRATION_HARNESS_DIR`): one anvil L1, two rollups in one registry, node-v4 on :8080
 * and node-v5 on :8081. The v4 phase (`v4-asserted-seed.test.ts`, executed in a
 * v4-pinned worktree) created an alpha account and sent OxideToken transfers on v4 —
 * the constrained-delivery token is the ONLY substrate in this suite — recording
 * everything in the asserted handoff JSON.
 *
 * This suite then, in order (harness state is global, so steps are one ordered file):
 *   1. validates the handoff,
 *   2. runs the governance cutover (`make upgrade`) and asserts v5 is canonical,
 *   3. asserts the demoted v4 chain still serves the seeded transfer history,
 *   4. asserts the SAME account keys derive a v5 account (different address — different
 *      contract class; key continuity, not address continuity).
 *
 * The funds themselves migrate in `v4-exit.test.ts` (frozen-notes escape to L1) and
 * `reclaim.sandbox.test.ts` (same-ERC20 deposit + claim on v5) — the reclaim is also what proves
 * the re-established account can transact on v5.
 *
 * Run via `test/migration/run-migration-tests.sh` (sets AZTEC_NODE_URL=:8081,
 * MIGRATION_ASSERTED_HANDOFF, MIGRATION_HARNESS_DIR). Skipped when the handoff is absent.
 */
import { describe, it, expect } from "vitest"
import { execSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { Fr } from "@aztec/aztec.js/fields"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { setupHarnessWallet } from "./oxideStackHarness.js"

const HANDOFF = process.env.MIGRATION_ASSERTED_HANDOFF
const HARNESS_DIR = process.env.MIGRATION_HARNESS_DIR
const L1_RPC = process.env.MIGRATION_L1_RPC ?? "http://localhost:8545"
const ENABLED = !!HANDOFF && existsSync(HANDOFF)

const STEP_TIMEOUT = 3_600_000

interface Handoff {
  nodeUrl: string
  secretKey: string
  signingKey: string
  accountAddress: string
  txHashes: string[]
  remainingBalance: string
  l2BlockHeight: number
}

async function nodeRpc(url: string, method: string, params: unknown[] = []): Promise<any> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  })
  const json: any = await res.json()
  if (json.error) throw new Error(`${method}: ${JSON.stringify(json.error)}`)
  return json.result
}

describe.skipIf(!ENABLED)("migration: v4 → v5 alpha account", () => {
  const handoff: Handoff = ENABLED ? JSON.parse(readFileSync(HANDOFF!, "utf8")) : ({} as Handoff)
  const v4Url = handoff.nodeUrl ?? "http://localhost:8080"

  it("guard: this process targets the v5 node, not the seeded v4 node", () => {
    expect(process.env.AZTEC_NODE_URL, "AZTEC_NODE_URL must be set (run via run-migration-tests.sh)").toBeTruthy()
    expect(process.env.AZTEC_NODE_URL).not.toBe(v4Url)
  })

  it("handoff records a v4 alpha account that sent asserted transfers", () => {
    expect(handoff.accountAddress).toBeTruthy()
    expect(handoff.secretKey).toBeTruthy()
    expect(handoff.signingKey).toBeTruthy()
    expect(handoff.txHashes.length).toBeGreaterThanOrEqual(2)
    expect(BigInt(handoff.remainingBalance)).toBeGreaterThan(0n)
  })

  it.skipIf(!HARNESS_DIR)(
    "governance cutover: v5 becomes the canonical rollup",
    () => {
      // `make upgrade` is idempotent — safe on re-runs after a prior cutover.
      execSync(`make -C "${HARNESS_DIR}" upgrade`, { stdio: "inherit" })

      const addresses = JSON.parse(readFileSync(`${HARNESS_DIR}/state/addresses.json`, "utf8"))
      const canonical = execSync(
        `cast call ${addresses.registry} "getCanonicalRollup()(address)" --rpc-url ${L1_RPC}`,
      )
        .toString()
        .trim()
      expect(canonical.toLowerCase()).toBe(String(addresses.v5.rollup).toLowerCase())
    },
    STEP_TIMEOUT,
  )

  it(
    "demoted v4 chain still serves the seeded history",
    async () => {
      // An idle chain produces no new blocks, so assert retained height + receipts,
      // not tip advance.
      const tip = Number(await nodeRpc(v4Url, "node_getBlockNumber"))
      expect(tip).toBeGreaterThanOrEqual(handoff.l2BlockHeight)

      for (const txHash of handoff.txHashes) {
        const receipt = await nodeRpc(v4Url, "node_getTxReceipt", [txHash])
        expect(receipt, `v4 receipt missing for ${txHash}`).toBeTruthy()
        expect(String(receipt.status).toLowerCase()).toMatch(/success|proven|finalized/)
      }
    },
    STEP_TIMEOUT,
  )

  it(
    "same keys derive an account on v5 (different address — key continuity, not address continuity)",
    async () => {
      const { wallet } = await setupHarnessWallet({ proverEnabled: true })
      const account = await wallet.createObsidionAccount(
        Fr.fromString(handoff.secretKey),
        new EcdsaK256AlphaAuthProvider(Buffer.from(handoff.signingKey, "hex")),
      )
      // The v5-compiled account artifact is a different class, so the same secret
      // derives a different address. The reclaim spec proves this account transacts.
      expect(account.getAddress().toString()).not.toBe(handoff.accountAddress)
    },
    STEP_TIMEOUT,
  )
})
