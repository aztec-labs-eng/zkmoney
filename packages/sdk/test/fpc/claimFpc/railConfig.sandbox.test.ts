/**
 * ClaimFPC e2e: how a rail's configuration binds, each case on an FPC of its own: an exhausted
 * allowance and its refill, a batch that costs more than the whole allowance, a gate selector that
 * is not a gate, and a per-call policy. The subscription nullifier is siloed per instance, so the
 * user needs no subscription elsewhere.
 *
 * One of the ClaimFPC files that run side by side against one sandbox; see ./suite.ts.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM, type BaseAccount } from "@aztec-labs/aztec.js/account"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { Contract } from "@aztec-labs/aztec.js/contracts"
import { type TestTokenContract, ClaimFPCContract } from "@obsidion/contracts"
import {
  KIND_BY_ADDRESS,
  KIND_BY_CLASS,
  type ClaimFpcRailPolicy,
  type ClassWitnessInput,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
} from "../../../src/feePaymentMethod/index.js"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import type { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import type { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { TIMEOUT, getChainTimestamp } from "../../utils/index.js"
import { warpSandboxTimeTo } from "../../../src/utils/helper.js"
import {
  AZTEC,
  TEST_RAIL_REGISTERED,
  type ClaimFPCFixture,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
} from "../../utils/claimFpc/claimFpcFixture.js"
import {
  BOOTSTRAP_PK,
  NAME_HASH,
  TRANSFER_AMOUNT,
  buildAuthorizeIntentsCall,
  buildSponsoredTransfer,
  feeLimitOf,
  s,
  setupClaimFpcSuite,
  txHashOf,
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

  const sendOpts = () => ({
    from: NO_FROM,
    sendMessagesAs: user.getAddress(),
    additionalScopes: [user.getAddress()],
  })

  const noopCall = async () => (await token.methods.noop().request()).calls[0]!
  const publicCall = async () => (await token.methods.decimals().request()).calls[0]!

  /** The AZTEC `user` can still spend on `rail` of `fpc`. */
  const spendableOn = async (fpc: ClaimFPCFixture, rail: ClaimFpcRailPolicy) => {
    const { result } = await ClaimFPCContract.at(fpc.fpcAddress, fpc.fpcArtifact, wallet)
      .methods.get_allowance(user.getAddress(), rail.railId)
      .simulate({ from: user.getAddress() })
    return BigInt(result)
  }

  /** `user`'s subscription to `rail` of `fpc`, in a batch of `innerCalls`. */
  const subscribeTo = async (
    fpc: ClaimFPCFixture,
    rail: ClaimFpcRailPolicy,
    batch: Partial<Parameters<typeof buildClaimSubscribePayload>[0]> = {},
  ) => {
    const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
    return buildClaimSubscribePayload({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: rail.railId,
      policy: rail.policy,
      user: user.getAddress(),
      innerCalls: [await noopCall()],
      gate: nameClaimGate(witness),
      ...batch,
    })
  }

  /** A sponsored batch of `user` on `rail` of `fpc` that carries `innerCalls`. */
  const sponsorOn = async (
    fpc: ClaimFPCFixture,
    rail: ClaimFpcRailPolicy,
    innerCalls?: Parameters<typeof buildClaimSponsorPayload>[0]["innerCalls"],
  ) =>
    buildClaimSponsorPayload({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: rail.railId,
      policy: rail.policy,
      user: user.getAddress(),
      innerCalls: innerCalls ?? [await noopCall()],
    })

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
      // An allowance of a few batches. The refill window must outlast the sends before the
      // refusal: each block moves the chain clock one 72s slot.
      const ALLOWANCE = 12n * AZTEC
      const REFILL_SECONDS = 7200
      const fpc = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([
          openRailSpec({ allowance: ALLOWANCE, refillPeriod: BigInt(REFILL_SECONDS) }),
        ]),
      )
      const rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)

      const subscribed = await wallet.sendTx(await subscribeTo(fpc, rail), sendOpts())
      let left = ALLOWANCE - (await feeLimitOf(txHashOf(subscribed)))
      expect(await spendableOn(fpc, rail)).toBe(left)

      // Each batch costs its fee limit, until what is left pays for no other.
      let refusal: unknown
      let lastCost = 0n
      for (let sends = 0; sends < 40 && !refusal; sends++) {
        const sent = await wallet
          .sendTx(await sponsorOn(fpc, rail), sendOpts())
          .catch((err: unknown) => {
            refusal = err
          })
        if (!sent) break
        lastCost = await feeLimitOf(txHashOf(sent))
        left -= lastCost
        expect(await spendableOn(fpc, rail)).toBe(left)
      }
      expect(lastCost).toBeGreaterThan(0n)
      expect(String(refusal)).toMatch(/allowance exhausted/)
      expect(left).toBeLessThan(lastCost)

      // A batch with a public call runs out of the gas the allowance pays for in simulation,
      // before the contract sees its real cost. The wallet reports it the same way.
      await expect(
        wallet.sendTx(
          await sponsorOn(fpc, rail, [await noopCall(), await publicCall()]),
          sendOpts(),
        ),
      ).rejects.toThrow(/allowance exhausted/)

      const start = await getChainTimestamp(wallet.node)
      await warpSandboxTimeTo(wallet.node, start + REFILL_SECONDS)
      // The wallet reads the allowance at its anchor block, so it moves to the warped one.
      await wallet.advance()
      expect(await spendableOn(fpc, rail)).toBe(ALLOWANCE)

      // The refill grants a whole allowance, and what the note held before it is lost.
      const refilled = await wallet.sendTx(await sponsorOn(fpc, rail), sendOpts())
      expect(await spendableOn(fpc, rail)).toBe(ALLOWANCE - (await feeLimitOf(txHashOf(refilled))))
    },
    TIMEOUT * 3,
  )

  it(
    "refuses a batch that costs more than the rail's whole allowance",
    async () => {
      const fpc = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([openRailSpec({ allowance: 1_000n })]),
      )
      const rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
      await expect(wallet.sendTx(await subscribeTo(fpc, rail), sendOpts())).rejects.toThrow(
        /cost above the allowance/,
      )
      // The same refusal for a batch with a public call, which cannot be simulated at this gas.
      const withPublicCall = await subscribeTo(fpc, rail, {
        innerCalls: [await noopCall(), await publicCall()],
      })
      await expect(wallet.sendTx(withPublicCall, sendOpts())).rejects.toThrow(
        /cost above the allowance/,
      )
    },
    TIMEOUT,
  )

  it(
    "refuses a rail whose gate selector is not one of the contract's gates",
    async () => {
      // A rail is only as good as its configured selector: `subscribe` dispatches whatever the
      // config names, and anything that is not a gate cannot report an identity.
      const notAGate = await makeTestClaimFpcConfig([openRailSpec({})])
      notAGate.config.rails[0]!.gate_selector = new Fr(0xdeadbeefn)
      const fpc = await setupClaimFPC(wallet, admin, sponsoredFeePaymentMethod, notAGate)
      const rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
      await expect(wallet.sendTx(await subscribeTo(fpc, rail), sendOpts())).rejects.toThrow(
        /selector 0xdeadbeef not found/,
      )
    },
    TIMEOUT,
  )

  it(
    "sponsors a per-call policy's committed calls and refuses anything else",
    async () => {
      // The whitelist shape, end to end, on its own FPC (the subscription nullifier is siloed per
      // instance, so the same user can subscribe again).
      const fpc = await setupClaimFPC(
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
                max_gas_limit: 0n,
              },
              {
                kind: KIND_BY_CLASS,
                target: accountWitness.classId,
                selector: (await accountContract.methods.authorize_intents!.selector()).toField(),
                max_gas_limit: 0n,
              },
            ],
          },
        ]),
      )
      const rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        user,
        userAuthProvider,
        40,
        TRANSFER_AMOUNT,
        fpc.fpcAddress,
      )
      const payload = await subscribeTo(fpc, rail, {
        innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
        classWitnesses: [accountWitness, undefined],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
      })
      const sent = await wallet.sendTx(payload, sendOpts())
      expect(await spendableOn(fpc, rail)).toBe(rail.allowance - (await feeLimitOf(txHashOf(sent))))

      // Nothing else dispatches: the call has no committed entry, so the builder refuses before
      // simulation. The circuit refuses the same call with `call not whitelisted`.
      await expect(
        sponsorOn(fpc, rail, [
          (await token.methods.mint_to_private(user.getAddress(), 1n).request()).calls[0]!,
        ]),
      ).rejects.toThrow(/policy has no entry/i)
    },
    TIMEOUT,
  )
})
