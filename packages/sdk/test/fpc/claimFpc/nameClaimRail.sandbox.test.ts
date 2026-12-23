/**
 * ClaimFPC e2e: the four-rail test FPC's NameClaim-gated rails, followed through one user's
 * allowance: the claim, follow-up batches and what each costs, the anchor bound on the window
 * `subscribe` opens, rail independence, and the negative paths that spend or probe that allowance.
 * Serial by construction: several tests read the allowance the ones before them left.
 *
 * One of the ClaimFPC files that run side by side against one sandbox; see ./suite.ts.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM, type BaseAccount } from "@aztec-labs/aztec.js/account"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { FunctionCall, type ContractArtifact } from "@aztec-labs/stdlib/abi"
import { GasFees } from "@aztec-labs/stdlib/gas"
import { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import type { Hex } from "viem"
import type { TestTokenContract, ClaimFPCContract } from "@obsidion/contracts"
import {
  type ClaimFpcRailPolicy,
  type ClassWitnessInput,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  padIntentHashes,
} from "../../../src/feePaymentMethod/index.js"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import type { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { TIMEOUT, mintTokensToPrivate } from "../../utils/index.js"
import {
  type ClaimFPCFixture,
  classWitnessFor,
  makeNameClaimWitness,
  nameClaimGate,
} from "../../utils/claimFpc/claimFpcFixture.js"
import {
  BOOTSTRAP_PK,
  NAME_HASH,
  SUITE_ALLOWANCE,
  TRANSFER_AMOUNT,
  buildAuthorizeIntentsCall,
  buildSponsoredTransfer,
  feeLimitOf,
  freshFundedUser,
  s,
  setupClaimFpcSuite,
  spendable,
  txHashOf,
} from "./suite.js"

/** How far past its anchor a ClaimFPC tx stays includable (libs/fpc `MAX_AUTHORIZATION_TTL_SECONDS`). */
const CLAIM_FPC_TX_TTL_SECONDS = 3600n

describe("ClaimFPC: rail-scoped sponsorship (e2e)", () => {
  let wallet: ObsidionWalletTest
  let admin: BaseAccount
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let token: TestTokenContract
  let fpc: ClaimFPCFixture
  let fpcContract: ClaimFPCContract
  let accountArtifact: ContractArtifact
  let accountWitness: ClassWitnessInput
  let sponsoredRail: ClaimFpcRailPolicy
  let singleShotRail: ClaimFpcRailPolicy

  /** What every batch of `user` is sent with. */
  const sendOpts = () => ({
    from: NO_FROM,
    sendMessagesAs: user.getAddress(),
    additionalScopes: [user.getAddress()],
  })

  const noopCall = async () => (await token.methods.noop().request()).calls[0]!

  const hasAllowance = async (rail: ClaimFpcRailPolicy) =>
    Boolean(
      (
        await fpcContract.methods
          .has_allowance(user.getAddress(), rail.railId)
          .simulate({ from: user.getAddress() })
      ).result,
    )

  /** A sponsored batch of `user` on `rail` that carries one no-op call. */
  const noopSponsor = async (rail: ClaimFpcRailPolicy) =>
    buildClaimSponsorPayload({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: rail.railId,
      policy: rail.policy,
      user: user.getAddress(),
      innerCalls: [await noopCall()],
    })

  beforeAll(async () => {
    await setupClaimFpcSuite({ fourRailFpc: true })
    ;({
      wallet,
      admin,
      sponsoredFeePaymentMethod,
      user,
      userAuthProvider,
      token,
      fpc,
      fpcContract,
      accountArtifact,
      accountWitness,
      sponsoredRail,
      singleShotRail,
    } = s)
  }, TIMEOUT)

  it(
    "claim + first transfer in one sponsored tx, paid from a fresh allowance",
    async () => {
      const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        user,
        userAuthProvider,
        1,
      )
      // The account needs no setup: its first batch authorizes intents like any other.
      const payload = await buildClaimSubscribePayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: sponsoredRail.railId,
        policy: sponsoredRail.policy,
        user: user.getAddress(),
        innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
        classWitnesses: [accountWitness, undefined],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
        gate: nameClaimGate(witness),
      })

      const sent = await wallet.sendTx(payload, sendOpts())

      // The batch cost the allowance its fee limit, not the fee the block charged.
      const feeLimit = await feeLimitOf(txHashOf(sent))
      const effect = await wallet.node.getTxEffect(txHashOf(sent))
      expect(feeLimit).toBeGreaterThanOrEqual(effect!.data.transactionFee.toBigInt())
      expect(await spendable(user.getAddress(), sponsoredRail)).toBe(SUITE_ALLOWANCE - feeLimit)
    },
    TIMEOUT,
  )

  it(
    "sponsor: a follow-up transfer costs the allowance its fee limit",
    async () => {
      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        user,
        userAuthProvider,
        2,
      )
      const payload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: sponsoredRail.railId,
        policy: sponsoredRail.policy,
        user: user.getAddress(),
        innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
        classWitnesses: [accountWitness, undefined],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
      })

      const before = await spendable(user.getAddress(), sponsoredRail)
      const sent = await wallet.sendTx(payload, sendOpts())

      expect(before - (await spendable(user.getAddress(), sponsoredRail))).toBe(
        await feeLimitOf(txHashOf(sent)),
      )
    },
    TIMEOUT,
  )

  it(
    "subscribe: the window it opens cannot start more than one hour before the block including it",
    async () => {
      // A prover picks the anchor block, up to MAX_TX_LIFETIME (24h) behind inclusion. Stamped
      // from an unbounded anchor, `refilled_at` could sit a whole refill period in the past and the
      // first refill would fire at once: two allowances for one. `subscribe` pulls the tx's
      // include-by deadline in to one hour past its anchor, the same bound `sponsor` and `refuel`
      // set, and the kernel's expiration on the simulated tx is where that shows.
      const { account, provider } = await freshFundedUser()
      const freshBootstrap = ("0x" + Fr.random().toBuffer().toString("hex")) as Hex
      const { witness } = await makeNameClaimWitness(
        account.getAddress(),
        NAME_HASH,
        freshBootstrap,
      )
      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        account,
        provider,
        1,
      )
      const authorizeCall = (
        await Contract.at(account.getAddress(), accountArtifact, wallet).methods.authorize_intents!(
          padIntentHashes([intentHash]),
        ).request()
      ).calls[0]!
      const payload = await buildClaimSubscribePayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: sponsoredRail.railId,
        policy: sponsoredRail.policy,
        user: account.getAddress(),
        innerCalls: [authorizeCall, call],
        classWitnesses: [await classWitnessFor(await account.getContractInstance()), undefined],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
        gate: nameClaimGate(witness),
      })

      const simulated = await wallet.simulateTx(payload, {
        from: NO_FROM,
        sendMessagesAs: account.getAddress(),
        additionalScopes: [account.getAddress()],
        skipTxValidation: true,
        skipFeeEnforcement: true,
      })
      const anchorTimestamp =
        simulated.publicInputs.constants.anchorBlockHeader.globalVariables.timestamp
      expect(simulated.publicInputs.expirationTimestamp).toBe(
        anchorTimestamp + CLAIM_FPC_TX_TTL_SECONDS,
      )
    },
    TIMEOUT,
  )

  it(
    "keeps a second rail's allowance and one-shot claim separate from the first",
    async () => {
      // The user holds an allowance on the open rail by now. The second rail of the SAME
      // deployment knows nothing about that: its note does not exist yet, its allowance is its
      // own, and its one-subscription nullifier is a different one.
      expect(await hasAllowance(sponsoredRail)).toBe(true)
      expect(await hasAllowance(singleShotRail)).toBe(false)

      const subscribeToSingleShot = async () => {
        const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
        return buildClaimSubscribePayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: singleShotRail.railId,
          policy: singleShotRail.policy,
          user: user.getAddress(),
          innerCalls: [await noopCall()],
          gate: nameClaimGate(witness),
        })
      }

      // The same account's claim admits it on the second rail too: one subscription per rail.
      const openBefore = await spendable(user.getAddress(), sponsoredRail)
      await wallet.sendTx(await subscribeToSingleShot(), sendOpts())

      // The rail never refills, so its note paid for the subscribe and is gone. The open rail's
      // allowance never moved.
      expect(await hasAllowance(singleShotRail)).toBe(false)
      expect(await spendable(user.getAddress(), singleShotRail)).toBe(0n)
      expect(await spendable(user.getAddress(), sponsoredRail)).toBe(openBefore)

      // Subscribing to the same rail twice replays that rail's spent nullifier.
      await expect(wallet.sendTx(await subscribeToSingleShot(), sendOpts())).rejects.toThrow(
        /Existing nullifier/,
      )

      // And nothing is left to sponsor a later batch from.
      await expect(wallet.sendTx(await noopSponsor(singleShotRail), sendOpts())).rejects.toThrow(
        /no allowance on this rail/i,
      )
    },
    TIMEOUT * 2,
  )

  it(
    "refuses a subscribe whose gate admits a different L2 address",
    async () => {
      // The gate attests about the address its witnesses cover, and `subscribe` opens the allowance
      // of the address the batch names. Forge the pair apart: a gate receipt for one L2 address, a
      // subscribe for another.
      const other = await wallet.createObsidionAccount(Fr.random(), userAuthProvider)
      const { witness } = await makeNameClaimWitness(other.getAddress(), NAME_HASH, BOOTSTRAP_PK)
      const forOther = await buildClaimSubscribePayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: singleShotRail.railId,
        policy: singleShotRail.policy,
        user: other.getAddress(),
        innerCalls: [await noopCall()],
        gate: nameClaimGate(witness),
      })

      // The gate's witnesses ride the tx as a hash, so rewriting the entrypoint's own `user` field
      // leaves the receipt attesting about `other`.
      const entrypointCall = forOther.calls[0]!
      const rewritten = entrypointCall.args.map((arg) =>
        arg.equals(other.getAddress().toField()) ? user.getAddress().toField() : arg,
      )
      expect(rewritten.filter((arg, i) => !arg.equals(entrypointCall.args[i]!))).toHaveLength(1)
      const forged = new ExecutionPayload(
        [FunctionCall.from({ ...entrypointCall, args: rewritten })],
        forOther.authWitnesses,
        forOther.capsules,
        forOther.extraHashedArgs,
        forOther.feePayer,
      )

      await expect(
        wallet.sendTx(forged, {
          ...sendOpts(),
          additionalScopes: [user.getAddress(), other.getAddress()],
        }),
      ).rejects.toThrow(/gate admits a different user/i)
    },
    TIMEOUT,
  )

  it(
    "refuses a NameClaim whose nonce names another L2 address",
    async () => {
      // A claim is public on L1. Its nonce commits to the L2 address it was requested for, so a
      // stranger who reads it cannot open an allowance for an address of their own.
      const { account, provider } = await freshFundedUser()
      const stranger = await wallet.createObsidionAccount(Fr.random(), provider)
      const freshBootstrap = ("0x" + Fr.random().toBuffer().toString("hex")) as Hex
      const { witness } = await makeNameClaimWitness(
        stranger.getAddress(),
        NAME_HASH,
        freshBootstrap,
        undefined,
        { signNonceFor: account.getAddress() },
      )
      const payload = await buildClaimSubscribePayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: sponsoredRail.railId,
        policy: sponsoredRail.policy,
        user: stranger.getAddress(),
        innerCalls: [await noopCall()],
        gate: nameClaimGate(witness),
      })

      await expect(
        wallet.sendTx(payload, {
          from: NO_FROM,
          sendMessagesAs: stranger.getAddress(),
          additionalScopes: [stranger.getAddress()],
        }),
      ).rejects.toThrow(/invalid NameClaim signature/i)
    },
    TIMEOUT,
  )

  it(
    "a batch that adds no side effects leaves only the entrypoint's own",
    async () => {
      // A private tx is metered on its side effects, and `noop` emits none, so this tx is the
      // least a sponsored batch costs its allowance.
      const sent = await wallet.sendTx(await noopSponsor(sponsoredRail), sendOpts())

      const effect = await wallet.node.getTxEffect(txHashOf(sent))
      expect(effect, "sponsored tx effect not indexed").toBeDefined()
      const { nullifiers, noteHashes, privateLogs, publicDataWrites, l2ToL1Msgs } = effect!.data
      expect({
        // The tx-request nullifier plus the spent AllowanceNote.
        nullifiers: nullifiers.length,
        // The AllowanceNote that holds what is left, and its delivery log.
        noteHashes: noteHashes.length,
        privateLogs: privateLogs.length,
        // The fee payer's balance, written by the private tx base rollup.
        publicDataWrites: publicDataWrites.length,
        l2ToL1Msgs: l2ToL1Msgs.length,
      }).toEqual({
        nullifiers: 2,
        noteHashes: 1,
        privateLogs: 1,
        publicDataWrites: 1,
        l2ToL1Msgs: 0,
      })
    },
    TIMEOUT,
  )

  it(
    "dispatches a PUBLIC call in a sponsored batch",
    async () => {
      // Open sponsorship covers public calls: the FPC enqueues them with the calldata hash the
      // batch carries (`FunctionCall.args_hash` is the calldata hash when `is_public`), and the
      // preimage rides the payload's hashed args so the PXE resolves it.
      const publicCall = (await token.methods.decimals().request()).calls[0]!
      expect(publicCall.type).toBe("public")
      const payload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: sponsoredRail.railId,
        policy: sponsoredRail.policy,
        user: user.getAddress(),
        innerCalls: [await noopCall(), publicCall],
      })
      const before = await spendable(user.getAddress(), sponsoredRail)
      const sent = await wallet.sendTx(payload, sendOpts())

      // The public leg ran: `executionResult` is the AVM's verdict on the enqueued call (a revert
      // there would show up as "reverted" while the tx still mines), and the allowance paid for
      // the gas the public leg was declared.
      const receipt = await wallet.node.getTxReceipt(txHashOf(sent))
      expect(receipt.executionResult).toBe("success")
      expect(before - (await spendable(user.getAddress(), sponsoredRail))).toBe(
        await feeLimitOf(txHashOf(sent)),
      )
    },
    TIMEOUT,
  )

  it(
    "refuses a batch that tips the block producer",
    async () => {
      // A priority fee is paid out of the FPC's fee juice to whoever builds the block.
      const fees = await wallet.node.getCurrentMinFees()
      await expect(
        wallet.sendTx(await noopSponsor(sponsoredRail), {
          ...sendOpts(),
          fee: {
            gasSettings: {
              maxFeesPerGas: fees.mul(2),
              maxPriorityFeesPerGas: new GasFees(0, 1),
            },
          },
        }),
      ).rejects.toThrow(/sponsored txs carry no priority fee/i)
    },
    TIMEOUT,
  )

  it(
    "rejects a forged policy witness on-chain",
    async () => {
      // Give the committed `ByAny` entry a gas cap: the client-side matcher accepts it (kind and
      // shape are right), but its leaf does not reproduce the on-chain root.
      const byAnyWitness = sponsoredRail.policy.witnesses[0]!
      const forgedPolicy = {
        ...sponsoredRail.policy,
        witnesses: [{ ...byAnyWitness, entry: { ...byAnyWitness.entry, max_gas_limit: 1n } }],
      }
      const payload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: sponsoredRail.railId,
        policy: forgedPolicy,
        user: user.getAddress(),
        innerCalls: [await noopCall()],
      })

      await expect(wallet.sendTx(payload, sendOpts())).rejects.toThrow(
        /invalid policy merkle proof/i,
      )
    },
    TIMEOUT,
  )

  it(
    "rejects a tampered NameClaim signature",
    async () => {
      const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
      const provider2 = new EcdsaK256AlphaAuthProvider(signingKey)
      const user2 = await wallet.createObsidionAccount(Fr.random(), provider2)
      await mintTokensToPrivate(token, wallet, user2.getAddress(), TRANSFER_AMOUNT, {
        from: admin.getAddress(),
        fee: { paymentMethod: sponsoredFeePaymentMethod },
      })

      const freshBootstrap = ("0x" + Fr.random().toBuffer().toString("hex")) as Hex
      const { witness } = await makeNameClaimWitness(user2.getAddress(), NAME_HASH, freshBootstrap)
      witness.claimSig[10]! ^= 0xff

      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        user2,
        provider2,
        1,
        0n,
      )
      const payload = await buildClaimSubscribePayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: sponsoredRail.railId,
        policy: sponsoredRail.policy,
        user: user2.getAddress(),
        innerCalls: [call],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
        gate: nameClaimGate(witness),
      })
      await expect(
        wallet.sendTx(payload, {
          from: NO_FROM,
          sendMessagesAs: user2.getAddress(),
          additionalScopes: [user2.getAddress()],
        }),
      ).rejects.toThrow(/invalid NameClaim signature/i)
    },
    TIMEOUT,
  )
})
