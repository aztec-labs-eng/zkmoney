/**
 * Phase-2 exit — runs in the v4-pinned worktree AFTER the governance cutover.
 *
 * The v4 rollup is demoted; the oxide way out is the frozen-notes escape door (the
 * "refund" flow on newer oxide): freeze the v4 portal, prove ownership + non-spend of the
 * account's AssertedToken notes against the frozen archive (real UltraHonk proof, verified
 * by the committed HonkVerifier on L1), TEE co-signature from the reconstructed
 * LocalTeeSigner, and `TEEPortal.withdrawFrozenNotes` releases the underlying ERC20 to the
 * exit recipient on L1. The v5 reclaim then re-deposits exactly that balance.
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
import { resolveArchive } from "@oxide/oxide-client/archive_ref.js"
import {
  buildFrozenNotesEscapeDoorProof,
  getFrozenNotesEscapeDoorCandidates,
} from "@oxide/oxide-client/frozen_notes.js"
import { L1_CHAIN_ID, L1_RPC_URL } from "@obsidion/core/constants"
import { getSponsoredFeePaymentMethod, DEFAULT_CONTRACTS } from "../../src/index.js"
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

      const { node, wallet } = await setupHarnessWallet({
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

      // Freeze (idempotent for re-runs: skip if already frozen). The relayer key deployed
      // the portal, so this is the owner path; permissionless freeze also opens once v4 is
      // non-canonical, but owner-freeze keeps the spec independent of cutover ordering.
      let frozenRoot: Fr
      try {
        frozenRoot = await portal.getFreezeArchive()
        if (frozenRoot.equals(Fr.ZERO)) throw new Error("not frozen")
      } catch {
        await portal.freeze({ waitForReceipt: true })
        frozenRoot = await portal.getFreezeArchive()
      }
      expect(frozenRoot.equals(Fr.ZERO)).toBe(false)

      // The proof builder reads witnesses at the frozen tip and needs the archive to
      // resolve to an L2 block on the node; nudge a block if the chain hasn't moved
      // past the freeze checkpoint yet.
      let freezeBlock = await node.getBlockByArchive(frozenRoot)
      for (let i = 0; !freezeBlock && i < 5; i++) {
        await sendEmptyTxs(wallet, account, 1, sponsoredFeePaymentMethod)
        freezeBlock = await node.getBlockByArchive(frozenRoot)
      }
      if (!freezeBlock) throw new Error(`No L2 block matches freeze archive ${frozenRoot}`)
      if ((await node.getBlockNumber()) <= freezeBlock.number) {
        await sendEmptyTxs(wallet, account, 1, sponsoredFeePaymentMethod)
      }
      const archive = await resolveArchive(node, frozenRoot)

      const tokenArtifact = await (await import("../../src/index.js")).ContractService.getInstance()
        .getArtifactForContract(DEFAULT_CONTRACTS.assertedToken)
      const token = await Contract.at(
        AztecAddress.fromString(handoff.tokenL2),
        tokenArtifact,
        wallet,
      )

      const notes = await getFrozenNotesEscapeDoorCandidates(token, account.getAddress())
      const amount = notes.reduce((sum: bigint, n: any) => sum + n.amount.toBigInt(), 0n)
      expect(amount).toBe(BigInt(handoff.remainingBalance))

      const resolveSpendMetadata = await account.makeSpendMetadataResolver()
      const l1Recipient = EthAddress.fromString(EXIT_RECIPIENT_ADDRESS)

      const { proof, finalization } = await buildFrozenNotesEscapeDoorProof(portal, {
        node,
        signer: teeSigner,
        contract: token.address,
        archive,
        owner: account.getAddress(),
        l1Recipient,
        notes,
        resolveSpendMetadata,
      })

      const publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL.LOCAL) })
      const balanceBefore = await erc20BalanceOf(
        publicClient,
        handoff.testToken as Address,
        EXIT_RECIPIENT_ADDRESS,
      )

      await portal.withdrawFrozenNotes(
        l1Recipient,
        amount,
        finalization.nullifiers,
        proof,
        finalization.signature,
        { waitForReceipt: true },
      )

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
