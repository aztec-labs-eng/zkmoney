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
import { OxidePortalContract } from "@oxide/l1-contracts"
import { TxHash } from "@aztec/stdlib/tx"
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

// The exit-flow SubsidyManager the Pool requires as a processWithdrawals argument. The harness
// manifest publishes only the deposit-flow one, so allow an override; locally the relayer runs
// --allow-unprofitable, which pins minPayout to zero, but the Pool still checks the portal binding.
const EXIT_SUBSIDY_MANAGER = (process.env.MIGRATION_EXIT_SUBSIDY_MANAGER ??
  process.env.OXIDE_SUBSIDY_MANAGER) as Address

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
      const portal = new OxidePortalContract(l1Client as any, handoff.tokenPortal)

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

      // Emit, do not submit. The app has no L1 signer, so proving the direct-portal call here
      // would exercise a path that no longer ships. The payload crosses to the v5 tree through
      // the handoff file and is broadcast there, exactly as oxide's own migration runner does it.
      const accountNotes = await migration.getExitableNotes()
      const operations: Array<{ target: string; payoutToken: string; calldata: string }> = []
      operations.push(
        await migration.emitExitL1Operation({
          l1Recipient: EthAddress.fromString(EXIT_RECIPIENT_ADDRESS),
          notes: accountNotes.notes,
          exitSubsidyManager: EXIT_SUBSIDY_MANAGER,
        }),
      )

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
          operations.push(
            await migration.emitExitL1Operation({
              l1Recipient,
              notes: escrowNotes,
              exitSubsidyManager: EXIT_SUBSIDY_MANAGER,
              resolveSpendMetadata,
            }),
          )
        }
      }

      // Nothing has moved on L1 yet, and that is the point: the value arrives only once a
      // relayer executes these operations. The v5 phase broadcasts them and asserts the balance.
      const balanceStill = await erc20BalanceOf(
        publicClient,
        handoff.testToken as Address,
        EXIT_RECIPIENT_ADDRESS,
      )
      expect(balanceStill).toBe(balanceBefore)
      // Frozen-notes exit recovers the account remainder plus every paylink escrow. The
      // frozen-deposit refund is a separate migration leg; seeded deposits stay on the demoted
      // v4 portal and are not part of this total.
      const expectedNotesTotal =
        BigInt(handoff.remainingBalance) + paylinks.reduce((sum: bigint, p) => sum + BigInt(p.amount), 0n)
      expect(totalExited).toBe(expectedNotesTotal)

      writeFileSync(
        HANDOFF!,
        JSON.stringify(
          {
            ...handoff,
            exitedAmount: totalExited.toString(),
            exitBalanceBefore: balanceBefore.toString(),
            exitL1Operations: operations,
          },
          null,
          2,
        ),
      )
    },
    EXIT_TIMEOUT,
  )
})
