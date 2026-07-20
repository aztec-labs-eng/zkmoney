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
 * Also exits the seed's swept-but-never-claimed deposit via the frozen-deposit refund (no PXE
 * note exists for it), and proves the claimed funding deposit CANNOT be refunded (nullifier
 * non-inclusion fails).
 *
 * Reuses the seed's PXE data directory, so the notes are already in the store.
 * Gated on MIGRATION_EXIT=1.
 */
import { describe, it, expect } from "vitest"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
// Type-only on purpose: the v4 worktree's @obsidion/core predates these types,
// and `import type` is erased at transform so the copy runs there unchanged.
import type { ExitBundleRequest, ExitBundleResult } from "@obsidion/core/types"
import { makeV4GenerationStack } from "./_vendored/migration/v4GenerationStack.js"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { Contract } from "@aztec/aztec.js/contracts"
import { EthAddress as TeeEthAddress } from "@aztec/foundation/eth-address"
import { Buffer32 } from "@aztec/foundation/buffer"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { foundry } from "viem/chains"
import type { Address } from "viem"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
// The snapshot's oxide ships the renamed OxidePortalContract; older cuts had TEEPortalContract.
import * as l1Contracts from "@oxide/l1-contracts"
import { TxHash } from "@aztec/stdlib/tx"
import { deriveKeys } from "@aztec/stdlib/keys"
import { L1_CHAIN_ID, L1_RPC_URL } from "@obsidion/core/constants"
import { getSponsoredFeePaymentMethod, DEFAULT_CONTRACTS, TokenService } from "@obsidion/sdk-impl-v4"
import { MigrationService } from "./_vendored/services/MigrationService.js"
import { PaylinkService } from "@obsidion/sdk-impl-v4"
import { discoverPaylinkEscrowNotes } from "./_vendored/services/paylink/paylinkEscrowNotes.js"
import { EcdsaK256AlphaAuthProvider } from "@obsidion/sdk-impl-v4"
import { sendEmptyTxs } from "@obsidion/sdk-impl-v4/utils/helper.js"
import {
  EXIT_RECIPIENT_ADDRESS,
  MIGRATION_RELAYER_KEY,
  erc20BalanceOf,
  setupHarnessWallet,
} from "./_vendored/migration/oxideStackHarness.js"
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
        // Dual-tree: v5 oxide's BridgeContext names the L2 address `l2Bridge`;
        // the v4-pinned oxide's PortalContext names it `l2Portal` (that's what
        // LocalTeeSigner.tokenAddress reads). Pass both — each version ignores
        // the other's key. Without l2Portal, the v4 signer's tokenAddress is
        // undefined and validateSpends' siloed-note-hash serialization throws.
        l2Bridge: AztecAddress.fromString(handoff.tokenL2),
        l2Portal: AztecAddress.fromString(handoff.tokenL2),
        rollupVersion: BigInt(handoff.rollupVersion),
      })

      const l1Client = createExtendedL1Client([L1_RPC_URL.LOCAL], MIGRATION_RELAYER_KEY, foundry)
      const PortalCtor: any =
        (l1Contracts as any).OxidePortalContract ?? (l1Contracts as any).TEEPortalContract
      const portal = new PortalCtor(l1Client as any, handoff.tokenPortal)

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

      const publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL.LOCAL) })
      const balanceBefore = await erc20BalanceOf(
        publicClient,
        handoff.testToken as Address,
        EXIT_RECIPIENT_ADDRESS,
      )

      // ── GenerationStack seam: the account-note exit runs through the
      // version-agnostic DTO interface via the shared `makeV4GenerationStack`
      // adapter (front-core), driven here against the REAL v4 stack — enumerate
      // + prove cross as DTOs, and the host submits from the DTO calldata,
      // never from adapter-held addresses. `enumerateFrozenNotes` caches the
      // account notes so `buildExitProof` proves exactly what was enumerated.
      const seamAdvanceChain = () => sendEmptyTxs(wallet, account, 1, sponsoredFeePaymentMethod)
      let cachedNotes: Awaited<ReturnType<typeof migration.getExitableNotes>>["notes"] = []
      const v4Stack = makeV4GenerationStack({
        rollupVersion: Number(handoff.rollupVersion),
        getBlockNumber: async () => Number(await node.getBlockNumber()),
        enumerateFrozenNotes: async () => {
          const enumerated = await migration.getExitableNotes()
          cachedNotes = enumerated.notes
          return { noteCount: enumerated.notes.length, totalAmount: enumerated.amount.toString() }
        },
        buildExitProof: async (req: ExitBundleRequest): Promise<ExitBundleResult> => {
          const t0 = Date.now()
          const out = await migration.buildExitProof({
            l1Recipient: EthAddress.fromString(req.l1Recipient),
            notes: cachedNotes,
            advanceChain: seamAdvanceChain,
          })
          return {
            protocolVersion: req.protocolVersion,
            type: "exit-result",
            amount: out.amount.toString(),
            proof: "0x" + out.proof.toString("hex"),
            nullifiers: out.finalization.nullifiers.map((n) => n.toString()),
            teeSignature: out.finalization.signature.toString(),
            provingMs: Date.now() - t0,
          }
        },
      })

      // Request mirrors what the real host builds (protocolVersion = the
      // EXIT_BUNDLE_PROTOCOL_VERSION constant on the host side; literal here
      // because the v4 worktree's core predates the constant).
      const request = {
        protocolVersion: 4,
        type: "exit-request",
        secretKey: handoff.secretKey,
        signingKey: handoff.signingKey,
        accountAddress: handoff.accountAddress,
        teeSecretKey: handoff.teeSecretKey,
        nodeUrl: process.env.AZTEC_NODE_URL ?? "http://localhost:8080",
        l1RpcUrl: L1_RPC_URL.LOCAL,
        l1ChainId: L1_CHAIN_ID.LOCAL,
        rollupVersion: String(handoff.rollupVersion),
        portalAddress: handoff.tokenPortal,
        l2TokenAddress: handoff.tokenL2,
        l1Recipient: EXIT_RECIPIENT_ADDRESS,
        processorTip: "0",
      } as ExitBundleRequest

      const seam = await migration.exitFrozenGeneration(v4Stack, request)
      expect(seam.freezeBlock).toBeGreaterThan(0)
      expect(seam.enumeration.totalAmount).toBe(String(handoff.remainingBalance))
      expect(seam.result).not.toBeNull()
      const amount = BigInt(seam.result!.amount)
      expect(amount).toBe(BigInt(handoff.remainingBalance))

      // Host-side submission from DTO calldata material only.
      await migration.submitExitToL1({
        l1Recipient: EthAddress.fromString(EXIT_RECIPIENT_ADDRESS),
        amount,
        nullifiers: seam.result!.nullifiers.map((n) => Fr.fromString(n)),
        proof: Buffer.from(seam.result!.proof.slice(2), "hex"),
        signature: { toString: () => seam.result!.teeSignature },
      })

      const balanceAfter = await erc20BalanceOf(
        publicClient,
        handoff.testToken as Address,
        EXIT_RECIPIENT_ADDRESS,
      )
      expect(balanceAfter - balanceBefore).toBe(amount)

      // --- Exit each unclaimed paylink escrow note the SAME way as an account note.
      // The escrow is owned by the paylink CONTRACT, so it's invisible to `getExitableNotes` (no
      // account entrypoint to simulate `withdraw` from). Instead we discover the escrow's
      // AssertedNote straight from the PXE note store (`discoverPaylinkEscrowNotes` → the patched
      // `pxe.syncContractNotes`), reconstruct its `NullificationEffectData`, and drive the same
      // account-free frozen-notes proof via `MigrationService.exitPaylinkEscrow`.
      //
      // Alpha-tree key helpers are dynamic-imported (ch/v5 has no `paylinkKeys.ts`; this block only
      // runs in the v4/alpha subprocess). `as any` bridges the alpha↔ch/v5 PaylinkService arg-shape
      // divergence, exactly like the seed spec.
      const l1Recipient = EthAddress.fromString(EXIT_RECIPIENT_ADDRESS)
      const advanceChain = () => sendEmptyTxs(wallet, account, 1, sponsoredFeePaymentMethod)

      let totalExited = amount
      const paylinks: any[] = handoff.paylinks ?? []
      if (paylinks.length > 0) {
        const { derivePaylinkKeys, registerPaylinkContractWithKeys } = (await import(
          "../sdk/dist/services/paylink/paylinkKeys.js"
        )) as any
        const { makePaylinkSpendMetadataResolver } = (await import(
          "../sdk/dist/services/paylink/paylinkSpendMetadata.js"
        )) as any

        const tokenService = await TokenService.create(wallet, account, undefined, teeSigner)
        const paylinkService: any = new PaylinkService(
          wallet,
          account,
          tokenService,
          contractService,
          undefined,
          teeSigner,
        )

        for (const p of paylinks) {
          // Rebuild the paylink's key material from the persisted secret + tagging secret, register
          // the contract instance + keys so the escrow note decrypts under the paylink scope.
          const keyMaterial = await derivePaylinkKeys({
            secretKey: Fr.fromString(p.secret),
            taggingSecret: Fr.fromString(p.taggingSecret),
          })
          const artifact = await contractService.getArtifactForContract(p.type)
          const { instance } = await paylinkService.reconstructPaylinkContract(
            p.type,
            Fr.fromString(p.secret),
            Fr.fromString(p.initHash),
            keyMaterial.publicKeys,
          )
          await registerPaylinkContractWithKeys({ wallet, instance, artifact, keyMaterial })

          const escrowNotes = await discoverPaylinkEscrowNotes({
            pxe: wallet.pxe as any,
            tokenAddress: token.address,
            paylinkAddress: instance.address,
            scopes: [instance.address, account.getAddress()],
          })
          expect(escrowNotes.length).toBeGreaterThan(0)

          const resolveSpendMetadata = makePaylinkSpendMetadataResolver(
            instance,
            TxHash.fromString(p.txHash),
            keyMaterial,
          )
          const escrowExit = await migration.exitPaylinkEscrow({
            owner: instance.address,
            resolveSpendMetadata,
            notes: escrowNotes,
            l1Recipient,
            advanceChain,
          })
          expect(escrowExit.amount).toBe(BigInt(p.amount))
          totalExited += escrowExit.amount
        }
      }

      // --- Exit the swept-but-never-claimed deposit (frozen-deposit refund). It never became a
      // PXE note, so it's invisible to both note enumerators; the refund proof takes the seeded
      // message inputs plus the account's address preimage and master tagging secret key —
      // sourced the same way the spend-metadata resolver sources them.
      // The fields are mandatory — a handoff without them predates this coverage, and skipping
      // silently would leave the suite green with the frozen-deposit path unexercised.
      expect(handoff.unclaimedDeposit).toBeDefined()
      expect(handoff.fundingDeposit).toBeDefined()
      {
        const dep = handoff.unclaimedDeposit
        const completeAddress = account.getCompleteAddress()
        const { masterTaggingSecretKey } = await deriveKeys(Fr.fromString(handoff.secretKey))

        const beforeDeposit = await erc20BalanceOf(
          publicClient,
          handoff.testToken as Address,
          EXIT_RECIPIENT_ADDRESS,
        )
        const depositExit = await migration.exitFrozenDeposit({
          l1Recipient,
          amount: BigInt(dep.amount),
          messageSecret: Fr.fromString(dep.messageSecret),
          l2Recipient: account.getAddress(),
          l2RecipientAddressPreimage: completeAddress,
          l2RecipientMasterTaggingSecretKey: masterTaggingSecretKey,
          messageKey: Fr.fromString(dep.messageKey),
          messageLeafIndex: BigInt(dep.leafIndex),
          advanceChain,
        })
        expect(depositExit.amount).toBe(BigInt(dep.amount))
        const afterDeposit = await erc20BalanceOf(
          publicClient,
          handoff.testToken as Address,
          EXIT_RECIPIENT_ADDRESS,
        )
        // processorTip is 0, so the full net amount lands.
        expect(afterDeposit - beforeDeposit).toBe(BigInt(dep.amount))
        totalExited += depositExit.amount

        // Negative: the funding deposit WAS claimed on v4 — its claim nullifier is in the tree
        // at the freeze archive, so the refund build fails its non-inclusion witness before any
        // L1 call, and the recipient balance is untouched.
        const funded = handoff.fundingDeposit
        await expect(
          migration.exitFrozenDeposit({
            l1Recipient,
            amount: BigInt(funded.amount),
            messageSecret: Fr.fromString(funded.messageSecret),
            l2Recipient: account.getAddress(),
            l2RecipientAddressPreimage: completeAddress,
            l2RecipientMasterTaggingSecretKey: masterTaggingSecretKey,
            messageKey: Fr.fromString(funded.messageKey),
            messageLeafIndex: BigInt(funded.leafIndex),
            advanceChain,
          }),
          // Pin the failure to the claim-nullifier non-inclusion witness (stable text at both
          // oxide pins) — any other throw (bad leaf index, membership miss, archive error)
          // would be a wrong-reason green.
        ).rejects.toThrow(/low-nullifier witness/)
        const afterNegative = await erc20BalanceOf(
          publicClient,
          handoff.testToken as Address,
          EXIT_RECIPIENT_ADDRESS,
        )
        expect(afterNegative).toBe(afterDeposit)
      }

      // Everything the migration promised to preserve now sits on L1 at the exit recipient.
      const balanceFinal = await erc20BalanceOf(
        publicClient,
        handoff.testToken as Address,
        EXIT_RECIPIENT_ADDRESS,
      )
      expect(balanceFinal - balanceBefore).toBe(totalExited)
      if (handoff.migratedTotal) {
        expect(totalExited).toBe(BigInt(handoff.migratedTotal))
      }

      writeFileSync(
        HANDOFF!,
        JSON.stringify({ ...handoff, exitedAmount: totalExited.toString() }, null, 2),
      )
    },
    EXIT_TIMEOUT,
  )
})
