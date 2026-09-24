/**
 * Non-interactive send-to-new-user on the production OxideToken.
 *
 * OxideToken delivers its notes and `TransferEvent` with `onchain_constrained`. The TEE-attested
 * operation batch appends `publish_da`. A fresh recipient whose keys exist only on a second PXE
 * discovers a fresh sender's first transfer and event through PXE sync alone. No recipient
 * transaction, offchain message, or `registerSender` is needed. The recipient then sends tokens
 * back in their first sponsored transaction, and the sender discovers the return the same way.
 *
 * Requires a live sandbox (`aztec start --local-network`, which includes Anvil for the L1
 * portal + TEE stack). Bring-up shape: see oxideTokenBringUp.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import { OxideTokenContract } from "@obsidion/contracts"
import { ContractService } from "../../src/index.js"
import { TIMEOUT } from "../utils/index.js"
import { findIncomingTransfers, TxTally } from "./helpers.js"
import {
  bringUpOxideTokenSpike,
  SPIKE_DECIMALS,
  type OxideTokenSpike,
} from "./oxideTokenBringUp.js"

const FUND_HUMAN = "100"
const SEND_HUMAN = "25"
const SPEND_BACK_HUMAN = "10"

let spike: OxideTokenSpike
let sendRaw: bigint
let spendBackRaw: bigint
const tally = new TxTally()

async function discoveredEventCount(): Promise<number> {
  const incoming = await findIncomingTransfers(
    spike.walletB,
    spike.node,
    OxideTokenContract.events.Transfer,
    spike.recipientTokenService.tokenAddress!,
    spike.recipient.getAddress(),
    sendRaw,
  )
  return incoming.length
}

beforeAll(async () => {
  // Constrained delivery routes through the HandshakeRegistry — publish it before any send
  // (the deploy/claim sends route through it too).
  spike = await bringUpOxideTokenSpike({
    fundHuman: FUND_HUMAN,
    publishHandshakeRegistry: true,
    tally,
  })
  sendRaw = await spike.recipientTokenService.parseAmount(SEND_HUMAN)
  spendBackRaw = await spike.recipientTokenService.parseAmount(SPEND_BACK_HUMAN)
}, TIMEOUT * 2)

// createFreshAccount re-points the global ContractService singleton (see helpers.ts); reset it so
// nothing leaks into later files in the shared vitest worker (alpha_account.sandbox.test.ts pattern).
afterAll(() => {
  ContractService.resetInstance()
})

describe("non-interactive handshake on OxideToken (constrained delivery)", () => {
  it(
    "first-contact transfer is discovered by pure sync — note AND event, no offchain anything",
    async () => {
      // Sender's FIRST transaction: transfer + handshake bootstrap fold into this single
      // sponsored, TEE-attested tx (the account needs no initializer).
      const transfer = await spike.senderTokenService.sendToken(
        spike.recipient.getAddress(),
        SEND_HUMAN,
        { userAccount: spike.sender, resolveSpendMetadata: spike.senderResolver },
      )
      const result = await transfer.txPromise
      tally.record("sender", "transfer #1 (bootstraps handshake, first sender tx)")

      // Discovery: the balance read syncs PXE B first. The recipient has sent no tx, received no
      // offchain message, and registered no sender — addresses only. TEE validate_note runs at
      // discovery time.
      expect(tally.get("recipient")).toBe(0)
      expect(await spike.recipientTokenService.getBalance(spike.recipient)).toBe(sendRaw)

      // The TransferEvent feeds the wallet's incoming-transfer flow — with both deliveries
      // constrained it is discovered from the very first payment (the in-tx bootstrap covers it).
      expect(await discoveredEventCount()).toBe(1)
    },
    TIMEOUT,
  )

  it(
    "recipient spends back in their first sponsored tx; sender discovers the return via sync",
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

      // Reverse direction bootstraps its own handshake inside the spend-back tx — the original
      // sender discovers the return by pure sync too, no registerSender.
      expect(await spike.senderTokenService.getBalance(spike.sender)).toBe(
        parseUnits(FUND_HUMAN, SPIKE_DECIMALS) - sendRaw + spendBackRaw,
      )
      expect(await spike.recipientTokenService.getBalance(spike.recipient)).toBe(
        sendRaw - spendBackRaw,
      )
    },
    TIMEOUT,
  )

  it(
    "second transfer reuses the established handshake — no extra setup, both events visible",
    async () => {
      const transfer2 = await spike.senderTokenService.sendToken(
        spike.recipient.getAddress(),
        SEND_HUMAN,
        { userAccount: spike.sender, resolveSpendMetadata: spike.senderResolver },
      )
      await transfer2.txPromise
      tally.record("sender", "transfer #2 (reuses handshake)")

      expect(await spike.recipientTokenService.getBalance(spike.recipient)).toBe(
        sendRaw - spendBackRaw + sendRaw,
      )
      expect(await discoveredEventCount()).toBe(2)

      // CI-backed tally: the evaluation doc's tx-count table cites these exact numbers.
      expect(tally.summary()).toEqual({ infra: 5, sender: 2, recipient: 1 })
      console.log("[handshake tally]", JSON.stringify(tally.summary()))
    },
    TIMEOUT,
  )
})
