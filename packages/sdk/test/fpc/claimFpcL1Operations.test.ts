import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec/aztec.js/account"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { Contract } from "@aztec/aztec.js/contracts"
import { keccak256, toBytes } from "viem"
import { SIPABroadcasterContract, getSipaBroadcasterArtifact } from "@obsidion/contracts"
import {
  broadcastL1Operation,
  broadcastL1OperationPair,
} from "@oxide/oxide-client/broadcaster_calls.js"
import { L1OperationCondition } from "@oxide/oxide-lib/l1_operation_calldata.js"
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
} from "../utils/claimFpcFixture.js"
import { withClaimFpcGasRecord } from "../utils/claimFpcGasRecorder.js"

const bootstrapKey = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"

describe("ClaimFPC L1 operation broadcasts", () => {
  let setup: Awaited<ReturnType<typeof setupTest>>
  let fpc: ClaimFPCFixture
  let strict: ClaimFPCFixture
  let broadcaster: SIPABroadcasterContract

  beforeAll(async () => {
    setup = await setupTest()
    const artifact = await getSipaBroadcasterArtifact()
    broadcaster = (
      await SIPABroadcasterContract.deploy(setup.wallet, artifact).send({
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
    const entries = await Promise.all(
      ["broadcast_l1_operation_2k", "broadcast_l1_operation_pair_2k", "gift_voucher"].map(
        async (name) => {
          const gas = claimFpcCallGas({ name })
          const contract =
            name === "gift_voucher"
              ? Contract.at(fpc.fpcAddress, fpc.fpcArtifact, setup.wallet)
              : broadcaster
          return {
            kind: name === "gift_voucher" ? KIND_BY_SELF : KIND_BY_ADDRESS,
            target: name === "gift_voucher" ? Fr.ZERO : broadcaster.address.toField(),
            selector: (await contract.methods[name]!.selector()).toField(),
            max_fee: (BigInt(gas.daGas) + BigInt(gas.l2Gas)) * TEST_MAX_FEE_PER_GAS,
          }
        },
      ),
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

  afterAll(async () => {
    await setup?.wallet.stop()
  })

  it.each([
    { pair: false, policy: "open" },
    { pair: true, policy: "open" },
    { pair: false, policy: "per-call" },
    { pair: true, policy: "per-call" },
  ])("sponsors the operation broadcast ($policy, pair=$pair)", async ({ pair, policy }) => {
    const fixture = policy === "open" ? fpc : strict
    const user = setup.accounts[pair ? 1 : 0]!.getAddress()
    const rail = fixtureRail(fixture, TEST_RAIL_REGISTERED)
    const operation = {
      target: EthAddress.fromString("0x1111111111111111111111111111111111111111"),
      payoutToken: EthAddress.fromString("0x2222222222222222222222222222222222222222"),
      calldata: Buffer.alloc(2048, 1),
      condition: L1OperationCondition.messageInOutbox(),
    }
    const interaction = pair
      ? broadcastL1OperationPair(broadcaster, [operation, operation])
      : broadcastL1Operation(broadcaster, operation)
    const innerCalls = (await interaction.request()).calls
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
      toBytes(keccak256(toBytes(`operation-${pair}`))),
      pair ? `0x${"02".repeat(32)}` : bootstrapKey,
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
      withClaimFpcGasRecord(`sponsor[sipa_broadcaster.${innerCalls[0]!.name}]`, payload, options),
    )
    const uses = await Contract.at(fixture.fpcAddress, fixture.fpcArtifact, setup.wallet).methods
      .get_subscription_uses!(user, rail.railId).simulate({ from: user })
    expect(uses.result).toBe(8n)
    if (policy === "per-call") {
      const recipient = user
      const voucher = fixtureRail(fixture, "voucher")
      const giftCalls = (
        await Contract.at(fixture.fpcAddress, fixture.fpcArtifact, setup.wallet).methods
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
      const remaining = await Contract.at(fixture.fpcAddress, fixture.fpcArtifact, setup.wallet)
        .methods.get_subscription_uses!(recipient, voucher.railId).simulate({ from: recipient })
      expect(remaining.result).toBe(0n)
    }
  })
})
