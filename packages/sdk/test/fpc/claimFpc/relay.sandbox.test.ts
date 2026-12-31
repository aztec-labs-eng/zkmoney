/**
 * ClaimFPC e2e: an L1 call relayed through aztec-relay, followed from the sponsored batch that
 * requests it to the remainder that returns to the FPC's relay balance. A relayer in this process
 * runs and claims the request against the test chain's ledger, vault and executor.
 * Serial by construction: each test reads the balances the one before it left.
 *
 * One of the ClaimFPC files that run side by side against one sandbox; see ./suite.ts.
 */
import { randomBytes } from "node:crypto"
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import type { FunctionCall } from "@aztec-labs/stdlib/abi"
import { MockSweeperAbi } from "@aztec-relay/l1-contracts"
import { ClaimFPCContract } from "@obsidion/contracts"
import { maxGasPayment, toRequestRelayCall, type RelayRequestParams } from "@aztec-relay/relay-lib"
import { encodeFunctionData, toFunctionSelector, toHex, type Address, type Hex } from "viem"
import {
  type ClaimFpcRail,
  type ClaimFpcRelayCall,
  buildClaimFpcRelayCall,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
} from "../../../src/feePaymentMethod/index.js"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import type { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import {
  buildRelayParams,
  priceRelay,
  readRelayQuoteInputs,
  relayDeadline,
  relayerPrice,
  type RelayPrice,
  type RelayQuoteInputs,
} from "../../../src/relay/index.js"
import { TIMEOUT } from "../../utils/index.js"
import { getChainTimestamp } from "../../utils/jwt/email.js"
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
  type RelayFixture,
  aztecBalanceOf,
  depositRelayBalance,
  isSwept,
  pushRelayRemainder,
  relayBalanceOf,
  relayReceiptOf,
  relayRemainderOf,
  setupRelay,
} from "../../utils/relay/relayFixture.js"
import { BOOTSTRAP_PK, NAME_HASH, feeLimitOf, s, setupClaimFpcSuite, txHashOf } from "./suite.js"

/** The gas limit the tests ask for a sweep. */
const SWEEP_GAS_LIMIT = 100_000n
/** What the FPC's relay balance starts with: a few sweeps' worth. */
const RELAY_BALANCE = 1_000n * AZTEC
/** The L1 base fee a request is both quoted and run at, where a test holds it. */
const HELD_BASE_FEE = 500_000_000n
/** The rail that relays the sweeper's `sweep` and no other L1 call. It leaves some of the relay balance. */
const SWEEP_RAIL = "sweep-only"
/** The rail that must leave the whole relay balance, so it can request nothing. */
const RESERVED_RAIL = "reserved"

describe("ClaimFPC: relays through aztec-relay (e2e)", () => {
  let wallet: ObsidionWalletTest
  let user: ObsidionAccount
  let relay: RelayFixture
  let fpc: ClaimFPCFixture
  let fpcContract: ClaimFPCContract
  let rail: ClaimFpcRail
  let sweepRail: ClaimFpcRail
  let reservedRail: ClaimFpcRail
  /** The request the tests follow from its batch to its remainder. */
  let requested: { id: Hex; relay: ClaimFpcRelayCall }

  const sendOpts = () => ({
    from: NO_FROM,
    sendMessagesAs: user.getAddress(),
    additionalScopes: [user.getAddress()],
  })

  const spendable = async () => {
    const { result } = await fpcContract.methods
      .get_allowance(user.getAddress(), rail.railId)
      .simulate({ from: user.getAddress() })
    return BigInt(result as bigint)
  }

  /** A request to sweep a fresh id at `sweeper`, which offers `offer` at the L1 fees read now. */
  const sweepRequest = async (
    on: ClaimFpcRail = rail,
    sweeper: Address = relay.sweeper,
    offer: (inputs: RelayQuoteInputs) => RelayPrice = (inputs) =>
      priceRelay(inputs, { waitsForProof: false, withLatencyTip: false }),
  ): Promise<{ id: Hex; params: RelayRequestParams; relay: ClaimFpcRelayCall }> => {
    const id = toHex(randomBytes(32))
    const price = offer(await readRelayQuoteInputs(relay.quoteReads, relay.rollup))
    const params = buildRelayParams(
      {
        to: sweeper,
        data: encodeFunctionData({ abi: MockSweeperAbi, functionName: "sweep", args: [id] }),
      },
      {
        gasLimit: SWEEP_GAS_LIMIT,
        price,
        deadline: relayDeadline(BigInt(await getChainTimestamp(wallet.node))),
      },
    )
    return {
      id,
      params,
      relay: await buildClaimFpcRelayCall({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        rail: on,
        params,
      }),
    }
  }

  const sponsor = (innerCalls: FunctionCall[], charge = 0n, on = rail) =>
    buildClaimSponsorPayload({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: on.railId,
      user: user.getAddress(),
      innerCalls,
      charge,
    })

  /** Mines `count` L1 blocks, the first at `baseFee` where one is given. */
  const mineL1 = async (count: number, baseFee?: bigint) => {
    const cheat = (method: string, value: bigint | number) =>
      relay.l1.request({ method, params: [toHex(value)] } as never)
    if (baseFee !== undefined) await cheat("anvil_setNextBlockBaseFeePerGas", baseFee)
    await cheat("anvil_mine", count)
  }

  /** The user's first batch on a rail: it opens the allowance and carries `innerCalls`. */
  const subscribe = async (innerCalls: FunctionCall[], charge: bigint, on = rail) => {
    const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
    return buildClaimSubscribePayload({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: on.railId,
      user: user.getAddress(),
      innerCalls,
      charge,
      gate: nameClaimGate(witness),
    })
  }

  beforeAll(async () => {
    await setupClaimFpcSuite({ fourRailFpc: false })
    ;({ wallet, user } = s)
    relay = await setupRelay(wallet, s.admin, s.sponsoredFeePaymentMethod)

    const sweep = MockSweeperAbi.find((item) => item.type === "function" && item.name === "sweep")!
    fpc = await setupClaimFPC(
      wallet,
      s.admin,
      s.sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig(
        [
          openRailSpec(),
          openRailSpec({
            name: SWEEP_RAIL,
            relay: { target: relay.sweeper, selector: toFunctionSelector(sweep) },
            minRelayBalance: 100n * AZTEC,
          }),
          openRailSpec({ name: RESERVED_RAIL, minRelayBalance: RELAY_BALANCE }),
        ],
        { relayLedger: relay.ledger.address },
      ),
    )
    rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    sweepRail = fixtureRail(fpc, SWEEP_RAIL)
    reservedRail = fixtureRail(fpc, RESERVED_RAIL)
    fpcContract = ClaimFPCContract.at(fpc.fpcAddress, fpc.fpcArtifact, wallet)
    // Empty blocks take the base fee to its floor for over a tenth of L1's history, so the base fee
    // of a claim no longer moves: the relayer keeps the one it reads first for minutes.
    await mineL1(100)
    // The relayer skips the requests mined before its first poll.
    await relay.pollRelayer()
  }, TIMEOUT * 2)

  it(
    "refuses a relay while the FPC's relay balance cannot cover it",
    async () => {
      expect(await relayBalanceOf(relay, fpc.fpcAddress)).toBe(0n)
      const { relay: call } = await sweepRequest()

      // The ledger debits the FPC in public. The wallet simulates that leg before it proves, so
      // nothing is sent and the user's NameClaim stays unspent.
      await expect(
        wallet.sendTx(await subscribe([call.call], call.charge), sendOpts()),
      ).rejects.toMatchObject({ code: "sponsorship.paused" })
    },
    TIMEOUT,
  )

  it(
    "requests a relay in a sponsored batch, at its max cost to the allowance and the FPC",
    async () => {
      const credit = await depositRelayBalance(relay, wallet, fpc.fpcAddress, RELAY_BALANCE)
      await relay.ledger.methods
        .credit(credit.app, credit.amount, credit.messageLeafIndex)
        .send({ from: s.admin.getAddress(), fee: { paymentMethod: s.sponsoredFeePaymentMethod } })
      expect(await relayBalanceOf(relay, fpc.fpcAddress)).toBe(RELAY_BALANCE)

      requested = await sweepRequest()
      const { charge, maxCost } = requested.relay
      expect(charge).toBe(maxCost)
      const sent = await wallet.sendTx(await subscribe([requested.relay.call], charge), sendOpts())

      // The whole max cost is charged up front, on both sides: the user's allowance pays it on top
      // of the batch's fee, and the ledger holds it out of the FPC's balance until the claim.
      expect(await spendable()).toBe(rail.allowance - (await feeLimitOf(txHashOf(sent))) - maxCost)
      expect(await relayBalanceOf(relay, fpc.fpcAddress)).toBe(RELAY_BALANCE - maxCost)
      expect(await isSwept(relay, requested.id)).toBe(false)
    },
    TIMEOUT * 2,
  )

  it(
    "refuses a relay that leaves less of the balance than its rail must",
    async () => {
      const balance = await relayBalanceOf(relay, fpc.fpcAddress)
      const { relay: call } = await sweepRequest(reservedRail)
      expect(call.maxCost).toBeLessThan(balance)

      await expect(
        wallet.sendTx(await subscribe([call.call], call.charge, reservedRail), sendOpts()),
      ).rejects.toMatchObject({
        code: "sponsorship.paused",
        message: expect.stringMatching(/relay balance reserved for other rails/),
      })
      expect(await relayBalanceOf(relay, fpc.fpcAddress)).toBe(balance)
    },
    TIMEOUT,
  )

  it(
    "a relayer runs the request and the executor records its receipt",
    async () => {
      expect(await relayReceiptOf(relay, requested.relay.requestId)).toBeUndefined()

      await relay.pollRelayer()

      expect(await isSwept(relay, requested.id)).toBe(true)
      const receipt = await relayReceiptOf(relay, requested.relay.requestId)
      expect(receipt?.relayer).toBe(relay.relayerAddress)
      expect(receipt!.gasPayment).toBeGreaterThan(0n)
      expect(receipt!.gasPayment).toBeLessThan(maxGasPayment(requested.relay.request))
    },
    TIMEOUT,
  )

  it(
    "the relayer's claim pays it, and the unused cost becomes the FPC's remainder",
    async () => {
      const { request, requestId } = requested.relay
      const receipt = (await relayReceiptOf(relay, requestId))!
      expect(await aztecBalanceOf(relay, relay.relayerAddress)).toBe(0n)
      expect(await relayRemainderOf(relay, fpc.fpcAddress)).toBe(0n)

      await relay.pollRelayer()

      expect(await aztecBalanceOf(relay, relay.relayerAddress)).toBe(
        receipt.gasPayment + request.relayTip,
      )
      // Not back to the user: their allowance stays charged the max cost.
      expect(await relayRemainderOf(relay, fpc.fpcAddress)).toBe(
        maxGasPayment(request) - receipt.gasPayment,
      )
    },
    TIMEOUT,
  )

  it(
    "a pushed remainder returns to the FPC's relay balance through a sponsored credit",
    async () => {
      const remainder = await relayRemainderOf(relay, fpc.fpcAddress)
      const balance = await relayBalanceOf(relay, fpc.fpcAddress)

      const credit = await pushRelayRemainder(relay, wallet, fpc.fpcAddress)
      // The vault keeps one base unit, so its slot stays warm.
      expect(credit.amount).toBe(remainder - 1n)

      // `credit` is open to anyone, so a batch of any subscriber can carry it.
      const call = (
        await relay.ledger.methods
          .credit(credit.app, credit.amount, credit.messageLeafIndex)
          .request()
      ).calls[0]!
      await wallet.sendTx(await sponsor([call]), sendOpts())

      expect(await relayBalanceOf(relay, fpc.fpcAddress)).toBe(balance + credit.amount)
    },
    TIMEOUT * 2,
  )

  it(
    "a relayer runs a request that offers exactly what the wallet says a relayer takes",
    async () => {
      await mineL1(1, HELD_BASE_FEE)
      const least = await sweepRequest(rail, relay.sweeper, (inputs) =>
        relayerPrice(inputs, { withLatencyTip: false }),
      )
      await wallet.sendTx(await sponsor([least.relay.call], least.relay.charge), sendOpts())

      // The relayer reads the same fees as the quote did.
      await mineL1(1, HELD_BASE_FEE)
      await relay.pollRelayer()

      expect(await isSwept(relay, least.id)).toBe(true)
    },
    TIMEOUT,
  )

  it(
    "refuses a batch that pays less than its relay costs",
    async () => {
      const { relay: call } = await sweepRequest()

      await expect(
        wallet.sendTx(await sponsor([call.call], call.charge - 1n), sendOpts()),
      ).rejects.toThrow(/batch charges differ from the charge paid/i)
    },
    TIMEOUT,
  )

  it(
    "refuses a call of the ledger's own request function",
    async () => {
      // The ledger debits its caller. A batch calls it as the FPC, so a request that skips the
      // FPC's own relay function would be charged to nobody's allowance.
      const { method, args } = toRequestRelayCall((await sweepRequest()).params)
      const direct = Contract.at(relay.ledger.address, relay.ledgerArtifact, wallet).methods
      const call = (await direct[method]!(...args).request()).calls[0]!

      await expect(wallet.sendTx(await sponsor([call]), sendOpts())).rejects.toThrow(
        /relay ledger call other than credit/,
      )
    },
    TIMEOUT,
  )

  it(
    "refuses every other L1 call on a rail that relays one",
    async () => {
      const named = await sweepRequest(sweepRail)
      await wallet.sendTx(
        await subscribe([named.relay.call], named.relay.charge, sweepRail),
        sendOpts(),
      )

      // The same function of another contract. The wallet refuses to build it, so the request is
      // priced for the open rail and carried to the limited one.
      const other = await sweepRequest(
        { ...rail, railId: sweepRail.railId },
        "0x00000000000000000000000000000000deadbeef",
      )
      await expect(
        wallet.sendTx(await sponsor([other.relay.call], other.relay.charge, sweepRail), sendOpts()),
      ).rejects.toThrow(/rail does not relay this call/)
    },
    TIMEOUT * 2,
  )
})
