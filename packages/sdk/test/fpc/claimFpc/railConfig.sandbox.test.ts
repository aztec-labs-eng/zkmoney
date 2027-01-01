/**
 * ClaimFPC e2e: how an FPC's configuration binds, each case on an FPC of its own: an exhausted
 * allowance and its refill, a batch that costs more than its rail lets one cost, a gate selector that
 * is not a gate, and a config the address does not commit to. The subscription nullifier is siloed
 * per instance, so the user needs no subscription elsewhere.
 *
 * One of the ClaimFPC files that run side by side against one sandbox; see ./suite.ts.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM, type BaseAccount } from "@aztec-labs/aztec.js/account"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2HashBytes } from "@aztec-labs/foundation/crypto/poseidon"
import { encodeArguments } from "@aztec-labs/stdlib/abi"
import { Capsule } from "@aztec-labs/stdlib/tx"
import { type TestTokenContract, ClaimFPCContract } from "@obsidion/contracts"
import {
  type ClaimFpcRail,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
} from "../../../src/feePaymentMethod/index.js"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import type { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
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
import { BOOTSTRAP_PK, NAME_HASH, feeLimitOf, s, setupClaimFpcSuite, txHashOf } from "./suite.js"

describe("ClaimFPC: rail-scoped sponsorship (e2e)", () => {
  let wallet: ObsidionWalletTest
  let admin: BaseAccount
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let user: ObsidionAccount
  let token: TestTokenContract

  const sendOpts = () => ({
    from: NO_FROM,
    sendMessagesAs: user.getAddress(),
    additionalScopes: [user.getAddress()],
  })

  const noopCall = async () => (await token.methods.noop().request()).calls[0]!
  const publicCall = async () => (await token.methods.decimals().request()).calls[0]!

  /** The AZTEC `user` can still spend on `rail` of `fpc`. */
  const spendableOn = async (fpc: ClaimFPCFixture, rail: ClaimFpcRail) => {
    const { result } = await ClaimFPCContract.at(fpc.fpcAddress, fpc.fpcArtifact, wallet)
      .methods.get_allowance(user.getAddress(), rail.railId)
      .simulate({ from: user.getAddress() })
    return BigInt(result)
  }

  /** `user`'s subscription to `rail` of `fpc`, in a batch of `innerCalls`. */
  const subscribeTo = async (
    fpc: ClaimFPCFixture,
    rail: ClaimFpcRail,
    batch: Partial<Parameters<typeof buildClaimSubscribePayload>[0]> = {},
  ) => {
    const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
    return buildClaimSubscribePayload({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: rail.railId,
      user: user.getAddress(),
      innerCalls: [await noopCall()],
      gate: nameClaimGate(witness),
      ...batch,
    })
  }

  /** A sponsored batch of `user` on `rail` of `fpc` that carries `innerCalls`. */
  const sponsorOn = async (
    fpc: ClaimFPCFixture,
    rail: ClaimFpcRail,
    innerCalls?: Parameters<typeof buildClaimSponsorPayload>[0]["innerCalls"],
  ) =>
    buildClaimSponsorPayload({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: rail.railId,
      user: user.getAddress(),
      innerCalls: innerCalls ?? [await noopCall()],
    })

  beforeAll(async () => {
    await setupClaimFpcSuite({ fourRailFpc: false })
    ;({ wallet, admin, sponsoredFeePaymentMethod, user, token } = s)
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

  it.each([
    ["the rail's whole allowance", { allowance: 1_000n }, /cost above the allowance/],
    ["the rail's cap on the L2 fee", { maxL2Fee: 1_000n }, /L2 fee above the cap/],
  ])(
    "refuses a batch that costs more than %s",
    async (_, terms, refusal) => {
      const fpc = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([openRailSpec(terms)]),
      )
      const rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
      await expect(wallet.sendTx(await subscribeTo(fpc, rail), sendOpts())).rejects.toThrow(refusal)
      // The same refusal for a batch with a public call, which cannot be simulated at this gas.
      const withPublicCall = await subscribeTo(fpc, rail, {
        innerCalls: [await noopCall(), await publicCall()],
      })
      await expect(wallet.sendTx(withPublicCall, sendOpts())).rejects.toThrow(refusal)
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
    "runs only on the config its address commits to",
    async () => {
      const fpc = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([openRailSpec()]),
      )
      const rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
      const { config: richer } = await makeTestClaimFpcConfig([
        openRailSpec({ allowance: rail.allowance * 100n }),
      ])
      const refusal = /config differs from the one the address commits to/

      const contract = ClaimFPCContract.at(fpc.fpcAddress, fpc.fpcArtifact, wallet)
      await expect(
        contract.methods.store_config(richer).simulate({ from: NO_FROM }),
      ).rejects.toThrow(refusal)

      // A user controls their own PXE, so nothing it holds is proof: a capsule that rides the batch
      // hides the stored config, and the circuit checks what it reads.
      const store = fpc.fpcArtifact.functions.find(({ name }) => name === "store_config")!
      const forged = await subscribeTo(fpc, rail)
      forged.capsules.push(
        new Capsule(
          fpc.fpcAddress,
          await poseidon2HashBytes(Buffer.from("CLAIM_FPC_CONFIG")),
          encodeArguments(store, [richer]),
        ),
      )
      await expect(wallet.sendTx(forged, sendOpts())).rejects.toThrow(refusal)

      await wallet.sendTx(await subscribeTo(fpc, rail), sendOpts())
    },
    TIMEOUT * 2,
  )
})
