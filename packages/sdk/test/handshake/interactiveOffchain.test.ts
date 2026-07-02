/**
 * Leg 2 of the HandshakeRegistry spike (docs/plans/2026-07-01-001): the wallet's "interactive"
 * send to a brand-new user, as it exists under the CURRENT vendored contracts.
 *
 * DEVIATION from the plan's R6/R7: the offchain `TokenTransferEventMessage` envelope no longer
 * exists — the bumped AssertedToken delivers both its notes and its TransferEvent
 * `onchain_unconstrained`, and v5 tag derivation (aztec-nr tag.nr) rides handshake secrets for
 * unconstrained delivery too. What this leg therefore proves: a fresh sender's TEE-attested
 * transfer to a never-seen recipient on a second PXE is NOT discovered by pure sync — the
 * recipient must learn the sender's address offchain and `registerSender` it (XMTP's remaining
 * discovery role) — and the spend-back carries the symmetric burden in reverse.
 *
 * Requires a live sandbox (`aztec start --local-network`, which includes Anvil for the L1
 * portal + TEE stack). Bring-up shape: see assertedTokenBringUp.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import { BlockNumber } from "@aztec/foundation/branded-types"
import { AssertedTokenContract, type TransferEvent } from "@obsidion/contracts"
import { ContractService } from "../../src/index.js"
import { TIMEOUT } from "../utils/index.js"
import { TxTally } from "./helpers.js"
import {
  bringUpAssertedTokenSpike,
  SPIKE_DECIMALS,
  type AssertedTokenSpike,
} from "./assertedTokenBringUp.js"

const FUND_HUMAN = "100"
const SEND_HUMAN = "25"
const SPEND_BACK_HUMAN = "10"

let spike: AssertedTokenSpike
let sendRaw: bigint
let spendBackRaw: bigint
const tally = new TxTally()

beforeAll(async () => {
  spike = await bringUpAssertedTokenSpike({ fundHuman: FUND_HUMAN, tally })
  sendRaw = await spike.recipientTokenService.parseAmount(SEND_HUMAN)
  spendBackRaw = await spike.recipientTokenService.parseAmount(SPEND_BACK_HUMAN)
}, TIMEOUT * 2)

// createFreshAccount re-points the global ContractService singleton (see helpers.ts); reset it so
// nothing leaks into later files in the shared vitest worker (alpha_account.test.ts pattern).
afterAll(() => {
  ContractService.resetInstance()
})

describe("leg 2: interactive flow on AssertedToken (current contract shape)", () => {
  it(
    "sends to a never-seen recipient — no offchain envelope is produced anymore",
    async () => {
      const transfer = await spike.senderTokenService.sendToken(
        spike.recipient.getAddress(),
        SEND_HUMAN,
        { userAccount: spike.sender, resolveSpendMetadata: spike.senderResolver },
      )
      const result = await transfer.txPromise
      tally.record("sender", "transfer #1 (TEE-attested, first sender tx)")

      // FINDING: the bumped AssertedToken delivers its TransferEvent `onchain_unconstrained`
      // (main.nr `deliver_to(to, MessageDelivery::onchain_unconstrained())`), so the SDK's
      // offchain `TokenTransferEventMessage` / `consumeTransferEventAndVerifyClaims` machinery is
      // vestigial — XMTP can only carry a notification hint, not a discovery envelope.
      expect(result.transferEventMessage).toBeUndefined()
    },
    TIMEOUT,
  )

  it(
    "recipient needs registerSender for discovery — unconstrained tags are legacy-scoped",
    async () => {
      // FINDING (contrast with leg 1): pure sync does NOT surface the transfer. Although v5's
      // tag derivation can ride handshake secrets for unconstrained delivery too (tag.nr), the
      // wallet's tagging strategy resolves a legacy sender-scoped secret when no handshake
      // exists — so the recipient must learn the SENDER's address offchain (XMTP's remaining
      // discovery role) and register it before the tag scan finds the note. The TEE
      // validate_note then runs at discovery time.
      expect(await spike.recipientTokenService.getBalance(spike.recipient)).toBe(0n)

      await spike.walletB.registerSender(spike.sender.getAddress())
      expect(await spike.recipientTokenService.getBalance(spike.recipient)).toBe(sendRaw)

      // The TransferEvent is what the wallet's incoming-transfer flow feeds on — assert it is
      // discovered alongside the note (same registerSender-gated unconstrained tags).
      const currentBlock = await spike.node.getBlockNumber()
      const events = await spike.walletB.getPrivateEvents<TransferEvent>(
        AssertedTokenContract.events.TransferEvent,
        {
          contractAddress: spike.recipientTokenService.tokenAddress!,
          fromBlock: BlockNumber(1),
          toBlock: BlockNumber(currentBlock + 1),
          scopes: [spike.recipient.getAddress()],
        },
      )
      const discovered = events.some(
        ({ event }) =>
          event.to.toString() === spike.recipient.getAddress().toString() &&
          BigInt(event.amount) === sendRaw,
      )
      expect(discovered).toBe(true)
    },
    TIMEOUT,
  )

  it(
    "recipient spends back sponsored; sender discovers the return via sync",
    async () => {
      const spendBack = await spike.recipientTokenService.sendToken(
        spike.sender.getAddress(),
        SPEND_BACK_HUMAN,
        {
          userAccount: spike.recipient,
          resolveSpendMetadata: await spike.recipient.makeSpendMetadataResolver(),
        },
      )
      await spendBack.txPromise
      tally.record("recipient", "spend-back (first recipient tx, folds account init)")

      // Symmetric burden: the reverse direction (recipient → sender) has no handshake either, so
      // the original sender must register the recipient as a sender before sync surfaces the
      // return transfer.
      await spike.walletA.registerSender(spike.recipient.getAddress())
      expect(await spike.senderTokenService.getBalance(spike.sender)).toBe(
        parseUnits(FUND_HUMAN, SPIKE_DECIMALS) - sendRaw + spendBackRaw,
      )
      expect(await spike.recipientTokenService.getBalance(spike.recipient)).toBe(
        sendRaw - spendBackRaw,
      )

      // CI-backed tally: the evaluation doc's tx-count table cites these exact numbers.
      expect(tally.summary()).toEqual({ infra: 4, sender: 1, recipient: 1 })
      console.log("[leg-2 tally]", JSON.stringify(tally.summary()))
    },
    TIMEOUT,
  )
})
