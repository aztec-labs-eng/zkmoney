/**
 * ClaimFPC e2e: the rail of a sign-up that has paid. The account service's receipt for its deposit
 * buys one batch, which requests one sweep.
 *
 * One of the ClaimFPC files that run side by side against one sandbox; see ./suite.ts.
 */
import { randomBytes } from "node:crypto"
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { FunctionCall } from "@aztec-labs/stdlib/abi"
import { MockSweeperAbi } from "@aztec-relay/l1-contracts"
import { encodeFunctionData, toFunctionSelector, toHex } from "viem"
import {
  type ClaimFpcRail,
  type DepositReceiptWitness,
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
} from "../../../src/relay/index.js"
import { TIMEOUT } from "../../utils/index.js"
import { getChainTimestamp } from "../../utils/jwt/email.js"
import {
  AZTEC,
  TEST_RAIL_REGISTRATION_SWEEP,
  type ClaimFPCFixture,
  depositReceiptGate,
  fixtureRail,
  makeDepositReceiptWitness,
  makeTestClaimFpcConfig,
  setupClaimFPC,
} from "../../utils/claimFpc/claimFpcFixture.js"
import {
  type RelayFixture,
  depositRelayBalance,
  isSwept,
  relayBalanceOf,
  setupRelay,
} from "../../utils/relay/relayFixture.js"
import { s, setupClaimFpcSuite } from "./suite.js"

const SWEEP_GAS_LIMIT = 100_000n
const RELAY_BALANCE = 400n * AZTEC
/** How long a request on the rail stays runnable, in seconds. */
const RELAY_LIFETIME = 3_600n

describe("ClaimFPC: a paid sign-up's sweep (e2e)", () => {
  let wallet: ObsidionWalletTest
  let user: ObsidionAccount
  let relay: RelayFixture
  let fpc: ClaimFPCFixture
  let rail: ClaimFpcRail

  const chainNow = async () => BigInt(await getChainTimestamp(wallet.node))

  const sendOpts = () => ({
    from: NO_FROM,
    sendMessagesAs: user.getAddress(),
    additionalScopes: [user.getAddress()],
  })

  /** A request to sweep a fresh id that stays runnable for `lifetime` seconds. */
  const sweepRequest = async (lifetime = RELAY_LIFETIME) => {
    const id = toHex(randomBytes(32))
    const price = priceRelay(await readRelayQuoteInputs(relay.l1, relay.rollup), {
      waitsForProof: false,
      withLatencyTip: false,
    })
    const { call, charge } = await buildClaimFpcRelayCall({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      rail,
      params: buildRelayParams(
        {
          to: relay.sweeper,
          data: encodeFunctionData({ abi: MockSweeperAbi, functionName: "sweep", args: [id] }),
        },
        {
          gasLimit: SWEEP_GAS_LIMIT,
          price,
          deadline: relayDeadline(await chainNow(), lifetime),
        },
      ),
    })
    return { id, call, charge }
  }

  /** The batch that `receipt` buys. */
  const receiptBatch = (receipt: DepositReceiptWitness, innerCalls: FunctionCall[], charge = 0n) =>
    buildClaimSubscribePayload({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: rail.railId,
      user: user.getAddress(),
      innerCalls,
      charge,
      gate: depositReceiptGate(receipt),
    })

  const noopCall = async () => (await s.token.methods.noop().request()).calls[0]!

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
          {
            name: TEST_RAIL_REGISTRATION_SWEEP,
            gate: "depositReceipt",
            relay: { target: relay.sweeper, selector: toFunctionSelector(sweep) },
            refillPeriod: 0n,
            maxRelayLifetime: RELAY_LIFETIME,
          },
        ],
        { relayLedger: relay.ledger.address },
      ),
    )
    rail = fixtureRail(fpc, TEST_RAIL_REGISTRATION_SWEEP)
    const credit = await depositRelayBalance(relay, wallet, fpc.fpcAddress, RELAY_BALANCE)
    await relay.ledger.methods
      .credit(credit.app, credit.amount, credit.messageLeafIndex)
      .send({ from: s.admin.getAddress(), fee: { paymentMethod: s.sponsoredFeePaymentMethod } })
    // The relayer skips the requests mined before its first poll.
    await relay.pollRelayer()
  }, TIMEOUT * 3)

  it(
    "a receipt buys one batch, which requests the sweep",
    async () => {
      const receipt = await makeDepositReceiptWitness(user.getAddress(), (await chainNow()) + 3600n)
      const sweep = await sweepRequest()

      await wallet.sendTx(await receiptBatch(receipt, [sweep.call], sweep.charge), sendOpts())
      await relay.pollRelayer()

      expect(await relayBalanceOf(relay, fpc.fpcAddress)).toBe(RELAY_BALANCE - sweep.charge)
      expect(await isSwept(relay, sweep.id)).toBe(true)

      // The batch spent the whole receipt: it opens nothing twice, and leaves nothing to spend.
      const again = await receiptBatch(receipt, [await noopCall()])
      await expect(wallet.sendTx(again, sendOpts())).rejects.toThrow(/Existing nullifier/)
      const later = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: rail.railId,
        user: user.getAddress(),
        innerCalls: [await noopCall()],
      })
      await expect(wallet.sendTx(later, sendOpts())).rejects.toThrow(/no allowance on this rail/i)
    },
    TIMEOUT * 2,
  )

  it(
    "refuses a receipt signed for another L2 address",
    async () => {
      const receipt = await makeDepositReceiptWitness(
        user.getAddress(),
        (await chainNow()) + 3600n,
        { signFor: s.recipient },
      )
      await expect(
        wallet.sendTx(await receiptBatch(receipt, [await noopCall()]), sendOpts()),
      ).rejects.toThrow(/invalid deposit receipt signature/)
    },
    TIMEOUT,
  )

  it(
    "refuses a receipt whose time is up",
    async () => {
      const receipt = await makeDepositReceiptWitness(user.getAddress(), (await chainNow()) - 1n)
      await expect(
        wallet.sendTx(await receiptBatch(receipt, [await noopCall()]), sendOpts()),
      ).rejects.toThrow(/deposit receipt expired/)
    },
    TIMEOUT,
  )

  it(
    "bounds the block that includes the batch by the receipt's end",
    async () => {
      // Every ClaimFPC tx ends an hour after its anchor. A receipt that ends sooner cuts that.
      const validUntil = (await chainNow()) + 1_800n
      const receipt = await makeDepositReceiptWitness(user.getAddress(), validUntil)
      const simulated = await wallet.simulateTx(await receiptBatch(receipt, [await noopCall()]), {
        ...sendOpts(),
        skipTxValidation: true,
        skipFeeEnforcement: true,
      })
      expect(simulated.publicInputs.expirationTimestamp).toBe(validUntil)
    },
    TIMEOUT,
  )

  it(
    "refuses a sweep that stays runnable for longer than the rail allows",
    async () => {
      // A sweep whose deposit was taken back holds its AZTEC until its deadline.
      const receipt = await makeDepositReceiptWitness(user.getAddress(), (await chainNow()) + 3600n)
      const { call, charge } = await sweepRequest(RELAY_LIFETIME * 2n)
      await expect(
        wallet.sendTx(await receiptBatch(receipt, [call], charge), sendOpts()),
      ).rejects.toThrow(/relay deadline above the cap/)
    },
    TIMEOUT,
  )
})
