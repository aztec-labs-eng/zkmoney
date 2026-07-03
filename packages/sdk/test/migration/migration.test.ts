/**
 * v4 → v5 alpha-account migration suite (v5 side).
 *
 * Runs against the oxide migration harness (vendor/oxide/migration/harness): one anvil L1,
 * two rollups in one registry, node-v4 on :8080 and node-v5 on :8081. The v4 phase
 * (`v4-seed.test.ts`, executed in a v4-pinned worktree) has already created an alpha
 * account and sent a few transfers on v4, recording everything in a handoff JSON.
 *
 * This suite then, in order (harness state is global, so steps are one ordered file):
 *   1. validates the handoff,
 *   2. runs the governance cutover (`make upgrade`) and asserts v5 is canonical,
 *   3. asserts the demoted v4 chain still serves the seeded history,
 *   4. re-establishes the SAME account keys on v5 and transacts with them.
 *
 * Migration semantics: key continuity, not address continuity — the v5-compiled account
 * artifact has a different class, so `createObsidionAccount(sameSecret)` derives a
 * different address on v5. What migrates is the user's secret + signing key.
 *
 * Run via `test/migration/run-migration-tests.sh` (sets AZTEC_NODE_URL=:8081,
 * MIGRATION_HANDOFF, MIGRATION_HARNESS_DIR). Skipped entirely when the handoff is absent.
 */
import { describe, it, expect } from "vitest"
import { execSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import {
  ContractService,
  CONTRACT_SERVICE_VERSION,
  NodeContractServiceStorage,
  Network,
  getSponsoredFPCInstance,
} from "../../src/index.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { deployTestToken } from "../utils/helper.js"
import { SANDBOX_URL } from "../utils/constants.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"

const HANDOFF = process.env.MIGRATION_HANDOFF
const HARNESS_DIR = process.env.MIGRATION_HARNESS_DIR
const L1_RPC = process.env.MIGRATION_L1_RPC ?? "http://localhost:8545"
const ENABLED = !!HANDOFF && existsSync(HANDOFF)

// Real client proving (harness nodes verify Chonk proofs) + 24s slots.
const STEP_TIMEOUT = 3_600_000

/** setupTest minus genesis schnorr accounts (harness never deploys them), real proving on. */
async function setupHarnessWallet() {
  const node = createAztecNodeClient(SANDBOX_URL)
  const wallet = await ObsidionWalletTest.create(node, { proverEnabled: true })

  ContractService.resetInstance()
  ContractService.getInstance(
    new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.SANDBOX),
    wallet.node,
    wallet.pxe,
    Network.SANDBOX,
    { useHardcodedArtifact: true, useLocalArtifactForToken: true },
    "",
  )

  await wallet.pxe.registerContract({
    instance: await getSponsoredFPCInstance(),
    artifact: SponsoredFPCContractArtifact,
  })

  return { node, wallet }
}

interface Handoff {
  nodeUrl: string
  secretKey: string
  signingKey: string
  accountAddress: string
  tokenAddress: string
  txHashes: string[]
  balance: string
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

  it("handoff records a v4 alpha account that sent a few transactions", () => {
    expect(handoff.accountAddress).toBeTruthy()
    expect(handoff.secretKey).toBeTruthy()
    expect(handoff.signingKey).toBeTruthy()
    expect(handoff.txHashes.length).toBeGreaterThanOrEqual(3)
    expect(BigInt(handoff.balance)).toBeGreaterThan(0n)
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
    "same keys re-establish a working alpha account on v5",
    async () => {
      const { wallet } = await setupHarnessWallet()

      const secretKey = Fr.fromString(handoff.secretKey)
      const authProvider = new EcdsaK256AlphaAuthProvider(Buffer.from(handoff.signingKey, "hex"))
      const account = await wallet.createObsidionAccount(secretKey, authProvider)

      // Key continuity, not address continuity: the v5 artifact is a different class,
      // so the same secret derives a different address on the v5 chain.
      expect(account.getAddress().toString()).not.toBe(handoff.accountAddress)

      // Alpha account is admin/minter/holder — the harness genesis test accounts
      // are funded but never deployed, so their schnorr entrypoints are unusable.
      const mint = 10n * 10n ** 18n
      const transfer = 10n ** 18n
      const { contract: token } = await deployTestToken(
        wallet,
        account.getAddress(),
        account.getAddress(),
        account.getAddress(),
        mint,
        undefined,
        "Test Token",
        "TT",
        18n,
        { from: account.getAddress() },
      )

      const recipient = await AztecAddress.random()
      const result: any = await (token.methods as any)
        .transfer_private_to_private(account.getAddress(), recipient, transfer, 0)
        .send({ from: account.getAddress() })
      expect(String(result?.receipt?.status ?? result?.status).toLowerCase()).toMatch(/success|proven|finalized/)

      const balRes: any = await (token.methods as any)
        .balance_of_private(account.getAddress())
        .simulate({ from: account.getAddress() })
      expect(BigInt(balRes?.result ?? balRes)).toBe(mint - transfer)
    },
    STEP_TIMEOUT,
  )
})
