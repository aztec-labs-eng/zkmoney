/**
 * ClaimFPC e2e: how a rail's configuration binds, each case on an FPC of its own: an exhausted
 * allowance and its refill, a gate selector that is not a gate, a declared fee above the per-batch
 * budget, a priority fee, and a per-call policy. The subscription nullifier is siloed per instance,
 * so the user needs no subscription elsewhere.
 *
 * One of the ClaimFPC files that run side by side against one sandbox; see ./suite.ts.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM, type BaseAccount } from "@aztec-labs/aztec.js/account"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { getFeeJuiceBalance } from "@aztec-labs/aztec.js/utils"
import { Gas, GasFees } from "@aztec-labs/stdlib/gas"
import type { Contract } from "@aztec-labs/aztec.js/contracts"
import { type TestTokenContract, ClaimFPCContract } from "@obsidion/contracts"
import {
  KIND_BY_ADDRESS,
  KIND_BY_CLASS,
  type ClaimFpcMeasuredTx,
  type ClassWitnessInput,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcCallGas,
  claimFpcSponsoredFee,
} from "../../../src/feePaymentMethod/index.js"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import type { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import type { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { claimFpcSubscriptionUses } from "../../../src/services/claimFpc/claimSponsor.js"
import { TIMEOUT, getChainTimestamp } from "../../utils/index.js"
import { warpSandboxTimeTo } from "../../../src/utils/helper.js"
import {
  TEST_MAX_FEE_PER_GAS,
  TEST_RAIL_REGISTERED,
  byAnyEntry,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
} from "../../utils/claimFpc/claimFpcFixture.js"
import { withClaimFpcGasCapture } from "../../utils/claimFpc/claimFpcGasRecorder.js"
import {
  BOOTSTRAP_PK,
  NAME_HASH,
  TRANSFER_AMOUNT,
  buildAuthorizeIntentsCall,
  buildSponsoredTransfer,
  railMaxTx,
  s,
  setupClaimFpcSuite,
} from "./suite.js"

describe("ClaimFPC: rail-scoped sponsorship (e2e)", () => {
  let wallet: ObsidionWalletTest
  let admin: BaseAccount
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let token: TestTokenContract
  let accountContract: Contract
  let accountWitness: ClassWitnessInput

  beforeAll(async () => {
    await setupClaimFpcSuite({ fourRailFpc: false })
    ;({
      wallet,
      admin,
      sponsoredFeePaymentMethod,
      user,
      userAuthProvider,
      token,
      accountContract,
      accountWitness,
    } = s)
  }, TIMEOUT)

  it(
    "sponsor: an exhausted allowance refuses, then refills after the refill period",
    async () => {
      // Tiny second FPC: allowance 2 (subscribe consumes 1), short refill window.
      // The SAME user re-subscribes here -- the subscription nullifier is siloed
      // per FPC instance -- with the same open policy so the transfer stays sponsorable.
      // The window must outlast the three sends before the refusal: files running beside this
      // one mine blocks too, and each block moves the chain clock one 72s slot.
      const REFILL_SECONDS = 1800
      const fpc2 = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([
          openRailSpec({ maxTx: 2, refillPeriodSeconds: BigInt(REFILL_SECONDS) }),
        ]),
      )
      const fpc2Rail = fixtureRail(fpc2, TEST_RAIL_REGISTERED)
      const fpc2Contract = ClaimFPCContract.at(fpc2.fpcAddress, fpc2.fpcArtifact, wallet)
      const sendOpts = {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress()],
        // Every send below — the subscribe included — carries [authorize_intents, transfer].
        fee: claimFpcSponsoredFee(fpc2Rail.policy, [
          { name: "authorize_intents" },
          { name: "transfer" },
        ]),
      }

      const sponsorOnce = async (nonce: number) => {
        const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
          user,
          userAuthProvider,
          nonce,
          TRANSFER_AMOUNT,
          fpc2.fpcAddress,
        )
        return buildClaimSponsorPayload({
          fpcAddress: fpc2.fpcAddress,
          fpcArtifact: fpc2.fpcArtifact,
          railId: fpc2Rail.railId,
          policy: fpc2Rail.policy,
          user: user.getAddress(),
          innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
          classWitnesses: [accountWitness, undefined],
          intentHashes: [intentHash],
          combinedAuthWitness: combinedWitness,
        })
      }

      // Subscribe (first use: allowance 2 -> 1).
      {
        const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
        const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
          user,
          userAuthProvider,
          30,
          TRANSFER_AMOUNT,
          fpc2.fpcAddress,
        )
        const payload = await buildClaimSubscribePayload({
          fpcAddress: fpc2.fpcAddress,
          fpcArtifact: fpc2.fpcArtifact,
          railId: fpc2Rail.railId,
          policy: fpc2Rail.policy,
          user: user.getAddress(),
          innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
          classWitnesses: [accountWitness, undefined],
          intentHashes: [intentHash],
          combinedAuthWitness: combinedWitness,
          gate: nameClaimGate(witness),
        })
        await wallet.sendTx(payload, sendOpts)
      }

      // Second use exhausts the allowance (uses 1 -> 0)...
      await wallet.sendTx(await sponsorOnce(31), sendOpts)
      // ...so the next sponsor refuses.
      await expect(wallet.sendTx(await sponsorOnce(32), sendOpts)).rejects.toThrow(
        /allowance exhausted/i,
      )

      const start = await getChainTimestamp(wallet.node)
      await warpSandboxTimeTo(wallet.node, start + REFILL_SECONDS)
      expect(await getChainTimestamp(wallet.node)).toBeGreaterThanOrEqual(start + REFILL_SECONDS)

      // The refill grants a fresh allowance (2 -> this use leaves 1).
      await wallet.sendTx(await sponsorOnce(33), sendOpts)
      const uses = await fpc2Contract.methods
        .get_subscription_uses(user.getAddress(), fpc2Rail.railId)
        .simulate({ from: user.getAddress() })
      expect(Number(uses.result)).toBe(railMaxTx(fpc2, fpc2Rail) - 1)
    },
    TIMEOUT * 3,
  )

  it(
    "refuses a rail whose gate selector is not one of the contract's gates",
    async () => {
      // A rail is only as good as its configured selector: `subscribe` dispatches whatever the
      // config names, and anything that is not a gate cannot produce a receipt.
      const notAGate = await makeTestClaimFpcConfig([openRailSpec({ maxTx: 2 })])
      notAGate.config.rails[0]!.gate_selector = new Fr(0xdeadbeefn)
      const brokenFpc = await setupClaimFPC(wallet, admin, sponsoredFeePaymentMethod, notAGate)
      const brokenRail = fixtureRail(brokenFpc, TEST_RAIL_REGISTERED)
      const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
      await expect(
        (async () => {
          const payload = await buildClaimSubscribePayload({
            fpcAddress: brokenFpc.fpcAddress,
            fpcArtifact: brokenFpc.fpcArtifact,
            railId: brokenRail.railId,
            policy: brokenRail.policy,
            user: user.getAddress(),
            innerCalls: [(await token.methods.noop().request()).calls[0]!],
            gate: nameClaimGate(witness),
          })
          return wallet.sendTx(payload, {
            from: NO_FROM,
            sendMessagesAs: user.getAddress(),
            additionalScopes: [user.getAddress()],
            fee: claimFpcSponsoredFee(brokenRail.policy, []),
          })
        })(),
      ).rejects.toThrow()
    },
    TIMEOUT,
  )

  it(
    "rejects a declared fee above the ByAny entry's per-batch budget",
    async () => {
      // A near-zero `ByAny` budget: the flat declaration (the caps at the wallet's priced
      // fee-per-gas) cannot fit inside it, so the private fee assert refuses before proving.
      const tinyFpc = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig(
          [
            {
              name: TEST_RAIL_REGISTERED,
              gate: "nameClaim",
              entries: [{ ...byAnyEntry(), max_fee: 1n }],
              maxTx: 2,
            },
          ],
          { maxFeePerGas: 1n },
        ),
      )
      const tinyRail = fixtureRail(tinyFpc, TEST_RAIL_REGISTERED)
      const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
      const payload = await buildClaimSubscribePayload({
        fpcAddress: tinyFpc.fpcAddress,
        fpcArtifact: tinyFpc.fpcArtifact,
        railId: tinyRail.railId,
        policy: tinyRail.policy,
        user: user.getAddress(),
        innerCalls: [(await token.methods.noop().request()).calls[0]!],
        gate: nameClaimGate(witness),
      })
      await expect(
        wallet.sendTx(payload, {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [user.getAddress()],
          fee: claimFpcSponsoredFee(tinyRail.policy, []),
        }),
      ).rejects.toThrow(/Gas settings exceed whitelist max_fee/i)
    },
    TIMEOUT,
  )

  it(
    "refuses a priority fee on subscribe and sponsor, so the FPC pays only the base fee",
    async () => {
      // A tip is charged on top of the base fee, up to the declared max fee per gas, and the FPC
      // pays it. Without the refusal a subscriber could make each batch cost the FPC its cap.
      const tipFpc = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([openRailSpec({ maxTx: 3 })]),
      )
      const tipRail = fixtureRail(tipFpc, TEST_RAIL_REGISTERED)
      const fee = claimFpcSponsoredFee(tipRail.policy, [
        { name: "authorize_intents" },
        { name: "transfer" },
      ])
      const tipped = {
        gasSettings: {
          ...fee.gasSettings,
          maxPriorityFeesPerGas: new GasFees(10n ** 13n, 10n ** 13n),
        },
      }
      const sendOpts = (withFee: typeof fee) => ({
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress()],
        fee: withFee,
      })
      const batchInputs = async (nonce: number) => {
        const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
          user,
          userAuthProvider,
          nonce,
          TRANSFER_AMOUNT,
          tipFpc.fpcAddress,
        )
        return {
          fpcAddress: tipFpc.fpcAddress,
          fpcArtifact: tipFpc.fpcArtifact,
          railId: tipRail.railId,
          policy: tipRail.policy,
          user: user.getAddress(),
          innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
          classWitnesses: [accountWitness, undefined],
          intentHashes: [intentHash],
          combinedAuthWitness: combinedWitness,
        }
      }
      const sponsorBatch = async (nonce: number) =>
        buildClaimSponsorPayload(await batchInputs(nonce))
      const subscribeBatch = async (nonce: number) => {
        const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
        return buildClaimSubscribePayload({
          ...(await batchInputs(nonce)),
          gate: nameClaimGate(witness),
        })
      }
      const fpcBalance = () => getFeeJuiceBalance(tipFpc.fpcAddress, wallet.node)
      const uses = () =>
        claimFpcSubscriptionUses(
          wallet,
          tipFpc.fpcAddress,
          tipFpc.fpcArtifact,
          user.getAddress(),
          tipRail.railId,
        )

      const funded = await fpcBalance()
      await expect(wallet.sendTx(await subscribeBatch(60), sendOpts(tipped))).rejects.toThrow(
        /priority fee/i,
      )
      expect(await fpcBalance()).toBe(funded)
      await wallet.sendTx(await subscribeBatch(61), sendOpts(fee))
      expect(await uses()).toBe(railMaxTx(tipFpc, tipRail) - 1)

      const before = await fpcBalance()
      await expect(wallet.sendTx(await sponsorBatch(62), sendOpts(tipped))).rejects.toThrow(
        /priority fee/i,
      )
      expect(await fpcBalance()).toBe(before)
      expect(await uses()).toBe(railMaxTx(tipFpc, tipRail) - 1)

      // The untipped batch costs exactly its gas at the base fee of the block that included it.
      const payload = await sponsorBatch(63)
      let gasUsed: ClaimFpcMeasuredTx | undefined
      const { receipt } = await wallet.sendTx(
        payload,
        withClaimFpcGasCapture(payload, sendOpts(fee), (gas) => {
          gasUsed = gas
        }),
      )
      const block = await wallet.node.getBlockData(receipt.blockNumber!)
      const baseFeeCharge = new Gas(gasUsed!.daGas, gasUsed!.l2Gas)
        .computeFee(block!.header.globalVariables.gasFees)
        .toBigInt()
      expect(receipt.transactionFee).toBe(baseFeeCharge)
      expect(before - (await fpcBalance())).toBe(baseFeeCharge)
      expect(await uses()).toBe(railMaxTx(tipFpc, tipRail) - 2)
    },
    TIMEOUT * 2,
  )

  it(
    "sponsors a per-call policy's committed calls and refuses anything else",
    async () => {
      // The whitelist shape, end to end, on its own FPC (the subscription nullifier is siloed per
      // instance, so the same user can subscribe again). Entries are budgeted the way the deploy
      // budgets them — the sdk's inventory gas at the config's fee-per-gas — so this pins the
      // client's inventory declaration against the circuit's summed ceiling; the flat caps that an
      // open policy would use never enter.
      const pricedInventory = (name: string) => {
        const gas = claimFpcCallGas({ name })
        return (BigInt(gas.daGas) + BigInt(gas.l2Gas)) * TEST_MAX_FEE_PER_GAS
      }
      const perCallFpc = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([
          {
            name: TEST_RAIL_REGISTERED,
            gate: "nameClaim",
            entries: [
              {
                kind: KIND_BY_ADDRESS,
                target: token.address.toField(),
                selector: (await token.methods.transfer.selector()).toField(),
                max_fee: pricedInventory("transfer"),
              },
              {
                kind: KIND_BY_CLASS,
                target: accountWitness.classId,
                selector: (await accountContract.methods.authorize_intents!.selector()).toField(),
                max_fee: pricedInventory("authorize_intents"),
              },
            ],
            maxTx: 2,
          },
        ]),
      )
      const perCallRail = fixtureRail(perCallFpc, TEST_RAIL_REGISTERED)
      const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        user,
        userAuthProvider,
        40,
        TRANSFER_AMOUNT,
        perCallFpc.fpcAddress,
      )
      const innerCalls = [await buildAuthorizeIntentsCall(intentHash), call]
      const payload = await buildClaimSubscribePayload({
        fpcAddress: perCallFpc.fpcAddress,
        fpcArtifact: perCallFpc.fpcArtifact,
        railId: perCallRail.railId,
        policy: perCallRail.policy,
        user: user.getAddress(),
        innerCalls,
        classWitnesses: [accountWitness, undefined],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
        gate: nameClaimGate(witness),
      })
      await wallet.sendTx(payload, {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress()],
        fee: claimFpcSponsoredFee(perCallRail.policy, innerCalls),
      })
      const uses = await ClaimFPCContract.at(perCallFpc.fpcAddress, perCallFpc.fpcArtifact, wallet)
        .methods.get_subscription_uses(user.getAddress(), perCallRail.railId)
        .simulate({ from: user.getAddress() })
      expect(Number(uses.result)).toBe(railMaxTx(perCallFpc, perCallRail) - 1)

      // Nothing else dispatches: the call has no committed entry, so the builder refuses before
      // simulation — the circuit refuses the same call with `call not whitelisted`.
      await expect(
        buildClaimSponsorPayload({
          fpcAddress: perCallFpc.fpcAddress,
          fpcArtifact: perCallFpc.fpcArtifact,
          railId: perCallRail.railId,
          policy: perCallRail.policy,
          user: user.getAddress(),
          innerCalls: [
            (await token.methods.mint_to_private(user.getAddress(), 1n).request()).calls[0]!,
          ],
        }),
      ).rejects.toThrow(/policy has no entry/i)
    },
    TIMEOUT,
  )
})
