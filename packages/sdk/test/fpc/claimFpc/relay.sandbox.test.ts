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
import type { FunctionCall } from "@aztec-labs/stdlib/abi"
import { MockSweeperAbi } from "@aztec-relay/l1-contracts"
import { ClaimFPCContract } from "@obsidion/contracts"
import { maxGasPayment, splitCalldata } from "@aztec-relay/relay-lib"
import { encodeFunctionData, toHex, type Hex } from "viem"
import {
  RELAY_LEDGER_CREDIT_FUNCTION,
  type ClaimFpcRailPolicy,
  type ClaimFpcRelayCall,
  buildClaimFpcPolicy,
  buildClaimFpcRelayCall,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  byAddressEntry,
  byAnyEntry,
  relayEntry,
  relayForwarderEntries,
} from "../../../src/feePaymentMethod/index.js"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import type { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import {
  buildRelayParams,
  priceRelay,
  readRelayQuoteInputs,
  readRelayReceipt,
  relayDeadline,
} from "../../../src/relay/index.js"
import { TIMEOUT } from "../../utils/index.js"
import { getChainTimestamp } from "../../utils/jwt/email.js"
import {
  AZTEC,
  TEST_RAIL_REGISTERED,
  type ClaimFPCFixture,
  fixtureRail,
  getClaimFPCArtifact,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  setupClaimFPC,
} from "../../utils/claimFpc/claimFpcFixture.js"
import {
  type RelayFixture,
  aztecBalanceOf,
  depositRelayBalance,
  isSwept,
  pushRelayRemainder,
  relayBalanceOf,
  relayRemainderOf,
  setupRelay,
} from "../../utils/relay/relayFixture.js"
import { BOOTSTRAP_PK, NAME_HASH, feeLimitOf, s, setupClaimFpcSuite, txHashOf } from "./suite.js"

/** The gas limit the tests ask for a sweep, and the most the rail's policy lets one ask. */
const SWEEP_GAS_LIMIT = 100_000n
const SWEEP_GAS_CAP = 120_000n
/** What the FPC's relay balance starts with: a few sweeps' worth. */
const RELAY_BALANCE = 400n * AZTEC

describe("ClaimFPC: relays through aztec-relay (e2e)", () => {
  let wallet: ObsidionWalletTest
  let user: ObsidionAccount
  let relay: RelayFixture
  let fpc: ClaimFPCFixture
  let fpcContract: ClaimFPCContract
  let rail: ClaimFpcRailPolicy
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

  /** A request to sweep a fresh id, priced from L1 now. */
  const sweepRequest = async (
    on: ClaimFpcRailPolicy = rail,
  ): Promise<{ id: Hex; relay: ClaimFpcRelayCall }> => {
    const id = toHex(randomBytes(32))
    const price = priceRelay(await readRelayQuoteInputs(relay.l1, relay.rollup), {
      waitsForProof: false,
      withLatencyTip: false,
    })
    const params = buildRelayParams(
      {
        to: relay.sweeper,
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
      relay: await buildClaimFpcRelayCall({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        rail: on,
        params,
      }),
    }
  }

  const sponsor = (innerCalls: FunctionCall[], charge = 0n) =>
    buildClaimSponsorPayload({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: rail.railId,
      policy: rail.policy,
      user: user.getAddress(),
      innerCalls,
      charge,
    })

  /** The user's first batch on the rail: it opens the allowance and carries `innerCalls`. */
  const subscribe = async (innerCalls: FunctionCall[], charge: bigint) => {
    const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
    return buildClaimSubscribePayload({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: rail.railId,
      policy: rail.policy,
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

    // The rail of a deployment that relays: any call, the FPC's relay forwarders, the one L1
    // function they may request, and the ledger's `credit`, which returns a remainder.
    const fpcArtifact = await getClaimFPCArtifact()
    const sweep = splitCalldata(
      encodeFunctionData({
        abi: MockSweeperAbi,
        functionName: "sweep",
        args: [toHex(0, { size: 32 })],
      }),
    )
    fpc = await setupClaimFPC(
      wallet,
      s.admin,
      s.sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig(
        [
          {
            name: TEST_RAIL_REGISTERED,
            gate: "nameClaim",
            entries: [
              byAnyEntry(),
              ...(await relayForwarderEntries(fpcArtifact)),
              relayEntry(relay.sweeper, sweep.selector, SWEEP_GAS_CAP),
              await byAddressEntry(
                relay.ledger.address,
                relay.ledgerArtifact,
                RELAY_LEDGER_CREDIT_FUNCTION,
              ),
            ],
          },
        ],
        { relayLedger: relay.ledger.address },
      ),
    )
    rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    fpcContract = ClaimFPCContract.at(fpc.fpcAddress, fpc.fpcArtifact, wallet)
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
    "a relayer runs the request and the executor records its receipt",
    async () => {
      expect(
        await readRelayReceipt(relay.l1, relay.executor, requested.relay.requestId),
      ).toBeUndefined()

      await relay.pollRelayer()

      expect(await isSwept(relay, requested.id)).toBe(true)
      const receipt = await readRelayReceipt(relay.l1, relay.executor, requested.relay.requestId)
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
      const receipt = (await readRelayReceipt(relay.l1, relay.executor, requestId))!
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
    "refuses a relay whose leaf is not in the rail's policy",
    async () => {
      // A leaf of a policy the rail never committed: the same entries, with a higher gas cap.
      const sweep = rail.policy.witnesses.find(({ entry }) => entry.max_gas_limit > 0n)!.entry
      const forged = await buildClaimFpcPolicy(
        rail.policy.witnesses.map(({ entry }) =>
          entry === sweep ? { ...entry, max_gas_limit: entry.max_gas_limit * 100n } : entry,
        ),
        relay.ledger.address,
      )
      const { relay: call } = await sweepRequest({ ...rail, policy: forged })

      await expect(
        wallet.sendTx(await sponsor([call.call], call.charge), sendOpts()),
      ).rejects.toThrow(/invalid policy merkle proof/i)
    },
    TIMEOUT,
  )
})
