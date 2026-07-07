/**
 * Real end-to-end behavior + gate profiles for the adopted constrained-delivery AssertedToken
 * (the production token since commit b6667c89e), covering the full first-contact matrix in both
 * directions. Every tx is profiled (for the doc) and then ACTUALLY SENT, with pure-sync discovery
 * asserted after each leg:
 *
 *   Tx 1 — sender → recipient, first contact (bootstrap); recipient discovers note + event
 *   Tx 2 — recipient → sender, first tx in the reverse direction (reverse bootstrap); sender
 *          discovers the return note + event
 *   Tx 3 — sender → recipient again, handshake committed (reuse); recipient discovers both
 *   Tx 4 — recipient → sender again, reverse handshake committed (reuse); sender discovers both
 *
 * `TokenService.sendToken({profile: true})` is silently skipped for TEE flows (the profile branch
 * in ServiceBase only handles ContractFunctionInteraction, not BatchCall), so profiling goes
 * through `profileTeeTransfer` (helpers.ts), which reproduces the TEE simulation-shape batch and
 * hands its payload to `wallet.profileTx`.
 *
 * Results are written to docs/handshake/asserted-token-tx-profiles.md.
 *
 * Requires a live sandbox: `aztec start --local-network` (incl. Anvil for the TEE portal stack).
 */
import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import { AssertedTokenContract } from "@obsidion/contracts"
import { ContractService } from "../../src/index.js"
import { TIMEOUT } from "../utils/index.js"
import { renderProfileMarkdown as renderProfile, type Profiled } from "../utils/profiler.js"
import { findIncomingTransfers, profileTeeTransfer } from "./helpers.js"
import {
  bringUpAssertedTokenSpike,
  SPIKE_DECIMALS,
  type AssertedTokenSpike,
} from "./assertedTokenBringUp.js"

const FUND_HUMAN = "100"
const SEND_1_HUMAN = "25"
const SEND_2_HUMAN = "5"
const SPEND_BACK_HUMAN = "10"
const SEND_BACK_2_HUMAN = "3"

const OUTPUT_PATH = fileURLToPath(
  new URL("../../../../docs/handshake/asserted-token-tx-profiles.md", import.meta.url),
)

let spike: AssertedTokenSpike
let send1Raw: bigint

beforeAll(async () => {
  spike = await bringUpAssertedTokenSpike({ fundHuman: FUND_HUMAN, publishHandshakeRegistry: true })
  send1Raw = await spike.recipientTokenService.parseAmount(SEND_1_HUMAN)
}, TIMEOUT * 2)

afterAll(() => {
  ContractService.resetInstance()
})

describe("profile: constrained AssertedToken txs", () => {
  it(
    "profiles both directions, first-contact and established",
    async () => {
      const registryCalls = (p: Profiled) =>
        p.steps.filter((s) => s.method.includes("HandshakeRegistry")).length

      // --- Tx 1 profile: first contact (nothing committed — full handshake bootstrap) ---
      const profile1 = await profileTeeTransfer(
        spike.walletA,
        spike.senderTokenService,
        spike.sender.getAddress(),
        spike.recipient.getAddress(),
        send1Raw,
        spike.senderResolver,
        "first-contact",
      )

      // Send tx 1 for real; leg-1 semantics: note AND event discovered by pure sync.
      const transfer = await spike.senderTokenService.sendToken(
        spike.recipient.getAddress(),
        SEND_1_HUMAN,
        { userAccount: spike.sender, resolveSpendMetadata: spike.senderResolver },
      )
      await transfer.txPromise
      const recipientBalance = await spike.recipientTokenService.getBalance(spike.recipient)
      expect(recipientBalance).toBe(send1Raw)
      const incoming = await findIncomingTransfers(
        spike.walletB,
        spike.node,
        AssertedTokenContract.events.TransferEvent,
        spike.recipientTokenService.tokenAddress!,
        spike.recipient.getAddress(),
        send1Raw,
      )
      expect(incoming).toHaveLength(1)

      // --- Tx 2: spend-back — recipient's first tx (account init + reverse bootstrap).
      // Profiled + SENT. ---
      const spendBackRaw = await spike.recipientTokenService.parseAmount(SPEND_BACK_HUMAN)
      const recipientResolver = await spike.recipient.makeSpendMetadataResolver()
      const profile3 = await profileTeeTransfer(
        spike.walletB,
        spike.recipientTokenService,
        spike.recipient.getAddress(),
        spike.sender.getAddress(),
        spendBackRaw,
        recipientResolver,
        "spend-back",
      )
      const spendBack = await spike.recipientTokenService.sendToken(
        spike.sender.getAddress(),
        SPEND_BACK_HUMAN,
        { userAccount: spike.recipient, resolveSpendMetadata: recipientResolver },
      )
      await spendBack.txPromise
      // Reverse bootstrap in action: the sender discovers the return — note AND event — via
      // pure sync, no registerSender.
      const senderBalanceAfterSpendBack = await spike.senderTokenService.getBalance(spike.sender)
      expect(senderBalanceAfterSpendBack).toBe(
        parseUnits(FUND_HUMAN, SPIKE_DECIMALS) - send1Raw + spendBackRaw,
      )
      const returnEvents = await findIncomingTransfers(
        spike.walletA,
        spike.node,
        AssertedTokenContract.events.TransferEvent,
        spike.recipientTokenService.tokenAddress!,
        spike.sender.getAddress(),
        spendBackRaw,
      )
      expect(returnEvents).toHaveLength(1)

      // --- Tx 3: sender → recipient again — handshake committed, reuse path. Profiled + SENT. ---
      const send2Raw = await spike.recipientTokenService.parseAmount(SEND_2_HUMAN)
      const profile2 = await profileTeeTransfer(
        spike.walletA,
        spike.senderTokenService,
        spike.sender.getAddress(),
        spike.recipient.getAddress(),
        send2Raw,
        spike.senderResolver,
        "established",
      )
      const transfer2 = await spike.senderTokenService.sendToken(
        spike.recipient.getAddress(),
        SEND_2_HUMAN,
        { userAccount: spike.sender, resolveSpendMetadata: spike.senderResolver },
      )
      await transfer2.txPromise
      expect(await spike.recipientTokenService.getBalance(spike.recipient)).toBe(
        send1Raw - spendBackRaw + send2Raw,
      )
      const incoming2 = await findIncomingTransfers(
        spike.walletB,
        spike.node,
        AssertedTokenContract.events.TransferEvent,
        spike.recipientTokenService.tokenAddress!,
        spike.recipient.getAddress(),
        send2Raw,
      )
      expect(incoming2).toHaveLength(1)

      // --- Tx 4: recipient → sender again — reverse handshake committed, reuse path.
      // Profiled + SENT. ---
      const sendBack2Raw = await spike.recipientTokenService.parseAmount(SEND_BACK_2_HUMAN)
      const profile4 = await profileTeeTransfer(
        spike.walletB,
        spike.recipientTokenService,
        spike.recipient.getAddress(),
        spike.sender.getAddress(),
        sendBack2Raw,
        recipientResolver,
        "send-back-established",
      )
      const sendBack2 = await spike.recipientTokenService.sendToken(
        spike.sender.getAddress(),
        SEND_BACK_2_HUMAN,
        { userAccount: spike.recipient, resolveSpendMetadata: recipientResolver },
      )
      await sendBack2.txPromise
      const senderBalanceFinal = await spike.senderTokenService.getBalance(spike.sender)
      expect(senderBalanceFinal).toBe(senderBalanceAfterSpendBack - send2Raw + sendBack2Raw)
      const recipientBalanceFinal = await spike.recipientTokenService.getBalance(spike.recipient)
      expect(recipientBalanceFinal).toBe(send1Raw + send2Raw - spendBackRaw - sendBack2Raw)

      // --- Results file ---
      const doc = [
        "# AssertedToken tx profiles — adopted constrained delivery (notes + TransferEvent)",
        "",
        "Generated by `packages/sdk/test/handshake/profileAssertedToken.test.ts` (gates mode, no",
        "proving) against a live sandbox, on the production AssertedToken with `onchain_constrained`",
        "delivery for both balance notes and the `TransferEvent` (adopted in b6667c89e). Each",
        "profile is the TEE simulation-shape batch (`reset_randomness_index` +",
        "`transfer_private_to_private` with the seed capsule) — the exact shape the wallet proves.",
        "",
        renderProfile(
          `Tx 1 — first contact, sender → fresh recipient (${registryCalls(profile1)} HandshakeRegistry calls)`,
          profile1,
        ),
        renderProfile(
          `Tx 2 — recipient spend-back, first recipient tx (${registryCalls(profile3)} HandshakeRegistry calls)`,
          profile3,
        ),
        renderProfile(
          `Tx 3 — sender → recipient again, handshake committed (${registryCalls(profile2)} HandshakeRegistry calls)`,
          profile2,
        ),
        renderProfile(
          `Tx 4 — recipient → sender again, reverse handshake committed (${registryCalls(profile4)} HandshakeRegistry calls)`,
          profile4,
        ),
        "## Real-behavior assertions (every tx SENT; discovery via pure sync, no registerSender)",
        "",
        `- Recipient balance after tx 1 (PXE B): \`${recipientBalance}\`; TransferEvents found: \`${incoming.length}\` — note AND event from the VERY FIRST payment`,
        `- Sender balance after the tx-2 spend-back (PXE A): \`${senderBalanceAfterSpendBack}\`; return TransferEvents found: \`${returnEvents.length}\` — the reverse bootstrap makes the return note AND event pure-sync discoverable`,
        `- Recipient balance after tx 3 (PXE B): \`${send1Raw - spendBackRaw + send2Raw}\`; tx-3 TransferEvents found: \`${incoming2.length}\``,
        `- Final balances after tx 4 — sender (PXE A): \`${senderBalanceFinal}\`, recipient (PXE B): \`${recipientBalanceFinal}\``,
        "",
      ].join("\n")
      writeFileSync(OUTPUT_PATH, doc)
      console.log(`[profile] results written to ${OUTPUT_PATH}`)
    },
    TIMEOUT * 2,
  )
})
