/**
 * Migration seed — runs in the v4-pinned worktree, NOT in this tree.
 *
 * `run-migration-tests.sh` copies this file into `<v4-tree>/packages/sdk/test/migration/`
 * and runs it there with the v4 (Aztec 4.3.0 / alpha branch) dependency tree against the
 * harness's node-v4 (:8080). It only uses APIs that are identical on the alpha branch.
 *
 * Creates a fresh alpha account, funds it, sends a few private transfers, and writes a
 * handoff JSON (secrets + addresses + tx hashes) consumed by `migration.test.ts` on v5.
 *
 * Differences from the sandbox `setupTest` (both load-bearing on the harness):
 *  - `proverEnabled: true` — harness nodes are real `aztec start --node --sequencer`
 *    instances that verify client IVC (Chonk) proofs; sandbox-style fake proofs are
 *    rejected with "Invalid tx: Invalid proof".
 *  - no genesis schnorr accounts — the harness only FUNDS them at genesis, it never
 *    deploys them, so their entrypoints are unusable. The alpha account does everything.
 *
 * Gated on MIGRATION_SEED=1 so it never runs in a normal `pnpm test` sweep.
 */
import { describe, it, expect } from "vitest"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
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
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { deployTestToken } from "../utils/helper.js"
import { SANDBOX_URL } from "../utils/constants.js"

const HANDOFF = process.env.MIGRATION_HANDOFF
const ENABLED = process.env.MIGRATION_SEED === "1" && !!HANDOFF

// Real client proving (~minutes/tx) + 24s harness slots; ~5 txs end to end.
const SEED_TIMEOUT = 3_600_000

const MINT_AMOUNT = 10n * 10n ** 18n
const TRANSFER_AMOUNT = 10n ** 18n
const NUM_TRANSFERS = 3

/** setupTest minus genesis schnorr accounts, with real proving on. */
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

describe.skipIf(!ENABLED)("migration seed: alpha account activity on v4", () => {
  it(
    "creates an alpha account, sends a few transfers, writes the handoff",
    async () => {
      const { node, wallet } = await setupHarnessWallet()

      const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
      const authProvider = new EcdsaK256AlphaAuthProvider(signingKey)
      const secretKey = Fr.random()
      const account = await wallet.createObsidionAccount(secretKey, authProvider)

      // Alpha account is admin, minter, and holder; the token deploy is its
      // first tx (entrypoint_setup), everything sponsored-FPC-paid.
      const { contract: token } = await deployTestToken(
        wallet,
        account.getAddress(),
        account.getAddress(),
        account.getAddress(),
        MINT_AMOUNT,
        undefined,
        "Test Token",
        "TT",
        18n,
        { from: account.getAddress() },
      )

      const txHashes: string[] = []
      for (let i = 0; i < NUM_TRANSFERS; i++) {
        const recipient = await AztecAddress.random()
        const result: any = await (token.methods as any)
          .transfer_private_to_private(account.getAddress(), recipient, TRANSFER_AMOUNT, 0)
          .send({ from: account.getAddress() })
        const status = String(result?.receipt?.status ?? result?.status)
        expect(status.toLowerCase()).toMatch(/success|proven|finalized/)
        txHashes.push(String(result?.receipt?.txHash ?? result?.txHash))
      }

      const balRes: any = await (token.methods as any)
        .balance_of_private(account.getAddress())
        .simulate({ from: account.getAddress() })
      const balance = BigInt(balRes?.result ?? balRes)
      expect(balance).toBe(MINT_AMOUNT - BigInt(NUM_TRANSFERS) * TRANSFER_AMOUNT)

      const l2BlockHeight = await node.getBlockNumber()

      mkdirSync(dirname(HANDOFF!), { recursive: true })
      writeFileSync(
        HANDOFF!,
        JSON.stringify(
          {
            nodeUrl: process.env.AZTEC_NODE_URL ?? "http://localhost:8080",
            secretKey: secretKey.toString(),
            signingKey: signingKey.toString("hex"),
            accountAddress: account.getAddress().toString(),
            tokenAddress: token.address.toString(),
            txHashes,
            balance: balance.toString(),
            l2BlockHeight,
          },
          null,
          2,
        ),
      )
    },
    SEED_TIMEOUT,
  )
})
