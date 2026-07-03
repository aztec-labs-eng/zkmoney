/**
 * Phase-2 exit — runs in the v4-pinned worktree AFTER the governance cutover.
 *
 * The v4 rollup is demoted; the oxide way out is the frozen-notes escape door (the
 * "refund" flow on newer oxide): freeze the v4 portal, prove ownership + non-spend of the
 * account's AssertedToken notes against the frozen archive (real UltraHonk proof, verified
 * by the committed HonkVerifier on L1), TEE co-signature from the reconstructed
 * LocalTeeSigner, and the portal releases the underlying ERC20 to the exit recipient on L1.
 * The user-perspective steps live in `src/services/MigrationService.ts` (copied into this
 * tree by the runner); this spec wires the harness accounts/keys into them.
 *
 * Reuses the seed's PXE data directory, so the notes are already in the store.
 * Gated on MIGRATION_EXIT=1.
 */
import { describe, it, expect } from "vitest"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { Contract } from "@aztec/aztec.js/contracts"
import { EthAddress as TeeEthAddress } from "@aztec/foundation/eth-address"
import { Buffer32 } from "@aztec/foundation/buffer"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { foundry } from "viem/chains"
import type { Address } from "viem"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import { TEEPortalContract } from "@oxide/l1-contracts"
import { L1_CHAIN_ID, L1_RPC_URL } from "@obsidion/core/constants"
import { getSponsoredFeePaymentMethod, DEFAULT_CONTRACTS } from "../../src/index.js"
import { MigrationService } from "../../src/services/MigrationService.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { sendEmptyTxs } from "../../src/utils/helper.js"
import {
  EXIT_RECIPIENT_ADDRESS,
  MIGRATION_RELAYER_KEY,
  erc20BalanceOf,
  setupHarnessWallet,
} from "./oxideStackHarness.js"
import { createPublicClient, http } from "viem"

const HANDOFF = process.env.MIGRATION_ASSERTED_HANDOFF
const ENABLED = process.env.MIGRATION_EXIT === "1" && !!HANDOFF && existsSync(HANDOFF)

// Real UltraHonk escape proof (~minutes in WASM) + witness gathering.
const EXIT_TIMEOUT = 3_600_000

describe.skipIf(!ENABLED)("migration phase-2 exit: frozen-notes escape from demoted v4", () => {
  it(
    "freezes the v4 portal and withdraws the notes to L1",
    async () => {
      const handoff = JSON.parse(readFileSync(HANDOFF!, "utf8"))

      const { node, wallet, contractService } = await setupHarnessWallet({
        proverEnabled: true, // only used if we must nudge a post-freeze block
        dataDirectory: handoff.pxeDataDirectory,
      })
      const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)

      // Re-establish the account in the (persisted) PXE; notes are already in the store.
      const account = await wallet.createObsidionAccount(
        Fr.fromString(handoff.secretKey),
        new EcdsaK256AlphaAuthProvider(Buffer.from(handoff.signingKey, "hex")),
      )
      expect(account.getAddress().toString()).toBe(handoff.accountAddress)

      const teeSigner = new LocalTeeSigner(Buffer32.fromString(handoff.teeSecretKey), {
        l1Portal: TeeEthAddress.fromString(handoff.tokenPortal),
        l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
        l2Bridge: AztecAddress.fromString(handoff.tokenL2),
        rollupVersion: BigInt(handoff.rollupVersion),
      })

      const l1Client = createExtendedL1Client([L1_RPC_URL.LOCAL], MIGRATION_RELAYER_KEY, foundry)
      const portal = new TEEPortalContract(l1Client as any, handoff.tokenPortal)

      const tokenArtifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.assertedToken,
      )
      const token = await Contract.at(
        AztecAddress.fromString(handoff.tokenL2),
        tokenArtifact,
        wallet,
      )
      const migration = new MigrationService({
        node,
        token,
        exit: {
          portal,
          teeSigner,
          owner: account.getAddress(),
          resolveSpendMetadata: await account.makeSpendMetadataResolver(),
        },
      })

      // The relayer key deployed the portal, so this is the owner path; permissionless freeze
      // also opens once v4 is non-canonical, but owner-freeze keeps the spec independent of
      // cutover ordering.
      const frozenRoot = await migration.ensurePortalFrozen()
      expect(frozenRoot.equals(Fr.ZERO)).toBe(false)

      const { notes, amount } = await migration.getExitableNotes()
      expect(amount).toBe(BigInt(handoff.remainingBalance))

      const publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL.LOCAL) })
      const balanceBefore = await erc20BalanceOf(
        publicClient,
        handoff.testToken as Address,
        EXIT_RECIPIENT_ADDRESS,
      )

      const exit = await migration.exitFrozenNotesToL1({
        l1Recipient: EthAddress.fromString(EXIT_RECIPIENT_ADDRESS),
        notes,
        advanceChain: () => sendEmptyTxs(wallet, account, 1, sponsoredFeePaymentMethod),
      })
      expect(exit.amount).toBe(amount)

      const balanceAfter = await erc20BalanceOf(
        publicClient,
        handoff.testToken as Address,
        EXIT_RECIPIENT_ADDRESS,
      )
      expect(balanceAfter - balanceBefore).toBe(amount)

      writeFileSync(
        HANDOFF!,
        JSON.stringify({ ...handoff, exitedAmount: amount.toString() }, null, 2),
      )
    },
    EXIT_TIMEOUT,
  )
})
