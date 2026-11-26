import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Contract, type ContractBase } from "@aztec-labs/aztec.js/contracts"
import { keccak256, toBytes, type Hex } from "viem"
import { BroadcasterContract, getBroadcasterArtifact } from "@obsidion/contracts"
import {
  broadcastL1Operation,
  broadcastL1OperationPair,
} from "@obsidion/app-client/broadcaster_calls.js"
import { L1OperationCondition } from "@obsidion/l1-contracts/l1_operation_calldata.js"
import { setupTest } from "../utils/helper.js"
import {
  KIND_BY_ADDRESS,
  KIND_BY_SELF,
  claimFpcCallGas,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
} from "../../src/feePaymentMethod/index.js"
import {
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
  TEST_RAIL_REGISTERED,
  TEST_MAX_FEE_PER_GAS,
  type ClaimFPCFixture,
} from "../utils/claimFpc/claimFpcFixture.js"
import { withClaimFpcGasRecord } from "../utils/claimFpc/claimFpcGasRecorder.js"

/** Every tier the wallet broadcasts, each sent by its own sandbox account under its own name. */
const TIERS = [
  {
    fn: "broadcast_l1_operation_2k",
    calldataBytes: 2048,
    account: 0,
    key: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  },
  { fn: "broadcast_l1_operation_4k", calldataBytes: 4096, account: 1, key: `0x${"03".repeat(32)}` },
  {
    fn: "broadcast_l1_operation_pair_2k",
    calldataBytes: 2048,
    account: 2,
    key: `0x${"02".repeat(32)}`,
  },
] as const
type Tier = (typeof TIERS)[number]

describe("ClaimFPC L1 operation broadcasts", () => {
  let setup: Awaited<ReturnType<typeof setupTest>>
  let fpc: ClaimFPCFixture
  let broadcaster: BroadcasterContract

  beforeAll(async () => {
    setup = await setupTest()
    const artifact = await getBroadcasterArtifact()
    broadcaster = (
      await BroadcasterContract.deploy(setup.wallet, artifact).send({
        from: setup.accounts[0]!.getAddress(),
        fee: { paymentMethod: setup.sponsoredFeePaymentMethod },
      })
    ).contract
    fpc = await setupClaimFPC(
      setup.wallet,
      setup.accounts[0]!,
      setup.sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ maxTx: 10 })]),
    )
  })

  afterAll(async () => {
    await setup?.wallet.stop()
  })

  /** Subscribe `tier`'s account on `fixture`, then sponsor the lone broadcast and record it. */
  async function sponsorLoneBroadcast(fixture: ClaimFPCFixture, tier: Tier) {
    const user = setup.accounts[tier.account]!.getAddress()
    const rail = fixtureRail(fixture, TEST_RAIL_REGISTERED)
    const operation = {
      target: EthAddress.fromString("0x1111111111111111111111111111111111111111"),
      payoutToken: EthAddress.fromString("0x2222222222222222222222222222222222222222"),
      calldata: Buffer.alloc(tier.calldataBytes, 1),
      condition: L1OperationCondition.messageInOutbox(),
    }
    const interaction =
      tier.fn === "broadcast_l1_operation_pair_2k"
        ? broadcastL1OperationPair(broadcaster, [operation, operation])
        : broadcastL1Operation(broadcaster, operation)
    const innerCalls = (await interaction.request()).calls
    expect(innerCalls.map((call) => call.name)).toEqual([tier.fn])
    const args = {
      fpcAddress: fixture.fpcAddress,
      fpcArtifact: fixture.fpcArtifact,
      railId: rail.railId,
      policy: rail.policy,
      user,
      innerCalls,
    }
    const { witness } = await makeNameClaimWitness(
      user,
      toBytes(keccak256(toBytes(`operation-${tier.fn}`))),
      tier.key as Hex,
    )
    const options = {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [user],
      fee: claimFpcSponsoredFee(rail.policy, innerCalls),
    }
    await setup.wallet.sendTx(
      await buildClaimSubscribePayload({ ...args, gate: nameClaimGate(witness) }),
      options,
    )
    const payload = await buildClaimSponsorPayload(args)
    await setup.wallet.sendTx(
      payload,
      withClaimFpcGasRecord(`sponsor[broadcaster.${tier.fn}]`, payload, options),
    )
    const uses = await Contract.at(fixture.fpcAddress, fixture.fpcArtifact, setup.wallet).methods
      .get_subscription_uses!(user, rail.railId).simulate({ from: user })
    expect(uses.result).toBe(8n)
    return { user, rail, args, options, innerCalls }
  }

  it.each(TIERS)("sponsors a lone $fn on the open policy", async (tier) => {
    await sponsorLoneBroadcast(fpc, tier)
  })

  // Priced from the budgets the open cases' rows feed, so its fixture is built only when it runs.
  describe("under a per-call policy", () => {
    let strict: ClaimFPCFixture

    beforeAll(async () => {
      const entries = await Promise.all(
        [...TIERS.map((tier) => tier.fn), "gift_voucher"].map(async (name) => {
          const gas = claimFpcCallGas({ name })
          const contract: ContractBase =
            name === "gift_voucher"
              ? Contract.at(fpc.fpcAddress, fpc.fpcArtifact, setup.wallet)
              : broadcaster
          return {
            kind: name === "gift_voucher" ? KIND_BY_SELF : KIND_BY_ADDRESS,
            target: name === "gift_voucher" ? Fr.ZERO : broadcaster.address.toField(),
            selector: (await contract.methods[name]!.selector()).toField(),
            max_fee: (BigInt(gas.daGas) + BigInt(gas.l2Gas)) * TEST_MAX_FEE_PER_GAS,
          }
        }),
      )
      strict = await setupClaimFPC(
        setup.wallet,
        setup.accounts[0]!,
        setup.sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([
          { name: TEST_RAIL_REGISTERED, gate: "nameClaim", entries, maxTx: 10 },
          { name: "voucher", gate: "none", entries, maxTx: 1, refillPeriodSeconds: 0n },
        ]),
      )
    })

    it.each(TIERS)("sponsors a lone $fn, and a voucher exit carrying it", async (tier) => {
      const { user, rail, args, options, innerCalls } = await sponsorLoneBroadcast(strict, tier)
      const recipient = user
      const voucher = fixtureRail(strict, "voucher")
      const giftCalls = (
        await Contract.at(strict.fpcAddress, strict.fpcArtifact, setup.wallet).methods
          .gift_voucher!(user, rail.railId, recipient, voucher.railId).request()
      ).calls
      const gift = await buildClaimSponsorPayload({ ...args, innerCalls: giftCalls })
      await setup.wallet.sendTx(gift, {
        ...options,
        additionalScopes: [user, recipient],
        fee: claimFpcSponsoredFee(rail.policy, giftCalls),
      })
      const exit = await buildClaimSponsorPayload({
        ...args,
        user: recipient,
        railId: voucher.railId,
        policy: voucher.policy,
      })
      await setup.wallet.sendTx(exit, {
        ...options,
        sendMessagesAs: recipient,
        additionalScopes: [recipient],
        fee: claimFpcSponsoredFee(voucher.policy, innerCalls),
      })
      const remaining = await Contract.at(strict.fpcAddress, strict.fpcArtifact, setup.wallet)
        .methods.get_subscription_uses!(recipient, voucher.railId).simulate({ from: recipient })
      expect(remaining.result).toBe(0n)
    })
  })
})
