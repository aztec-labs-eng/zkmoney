/**
 * V2 of profileHandshake.test.ts: the recipient learns the sender's address IN-BAND from the
 * Transfer event, explicitly registerSender's it on their PXE, then spends back via `transfer`
 * (unconstrained — the pre-adoption AssertedToken shape, before b6667c89e made its deliveries
 * `onchain_constrained`).
 *
 * The question under test: which tag mechanism carries the unconstrained spend-back to the
 * original sender?
 *   - In-circuit evidence: the spend-back profile must contain NO HandshakeRegistry steps
 *     (unconstrained delivery never calls the registry).
 *   - Discovery-side evidence: if the sender's PXE finds the return via PURE SYNC, the tags rode
 *     the tx-1 handshake (the committed secret is reverse-usable). If it only appears after
 *     `walletA.registerSender(recipient)`, the tags were legacy sender-address-scoped — and
 *     sending tx 1 did NOT auto-register the recipient on the sender's PXE.
 *
 * Results (incl. the verdict) are written to docs/handshake/leg1-tx-profiles-registered.md.
 *
 * Requires a live sandbox: `aztec start --local-network`.
 */
import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { AztecAddress } from "@aztec/aztec.js/addresses"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { TIMEOUT } from "../utils/index.js"
import { profile, renderProfileMarkdown as renderProfile } from "../utils/profiler.js"
import { ContractService } from "../../src/index.js"
import {
  findIncomingTransfers,
  privateBalance,
  setupUpstreamTokenTwoPxe,
  type UpstreamTokenTwoPxe,
} from "./helpers.js"

const MINT = 100n * 10n ** 18n
const SEND_1 = 10n * 10n ** 18n
const SEND_2 = 5n * 10n ** 18n
const SPEND_BACK = 4n * 10n ** 18n

const OUTPUT_PATH = fileURLToPath(
  new URL("../../../../docs/handshake/leg1-tx-profiles-registered.md", import.meta.url),
)

let t: UpstreamTokenTwoPxe

beforeAll(async () => {
  t = await setupUpstreamTokenTwoPxe(MINT)
}, TIMEOUT)

afterAll(() => {
  ContractService.resetInstance()
})

describe("profile v2: registerSender from event + unconstrained spend-back", () => {
  it(
    "identifies the sender from the event, registers them, spends back via `transfer`, and determines the tag mechanism",
    async () => {
      // --- Tx 1: first contact via transfer_in_private (bootstraps the handshake) ---
      const transfer1 = t.tokenA.methods.transfer_in_private(
        t.sender.getAddress(),
        t.recipient.getAddress(),
        SEND_1,
        0,
      )
      const profile1 = await profile(transfer1, { from: t.sender.getAddress() })
      await transfer1.send({ from: t.sender.getAddress() })
      expect(await privateBalance(t.tokenB, t.recipient.getAddress())).toBe(SEND_1)

      // --- Tx 2: `transfer` — emits the Transfer event, riding the committed handshake ---
      const transfer2 = t.tokenA.methods.transfer(t.recipient.getAddress(), SEND_2)
      const profile2 = await profile(transfer2, { from: t.sender.getAddress() })
      await transfer2.send({ from: t.sender.getAddress() })
      expect(await privateBalance(t.tokenB, t.recipient.getAddress())).toBe(SEND_1 + SEND_2)

      const incoming = await findIncomingTransfers(
        t.walletB,
        t.node,
        TokenContract.events.Transfer,
        t.tokenA.address,
        t.recipient.getAddress(),
        SEND_2,
      )
      expect(incoming).toHaveLength(1)
      const senderFromEvent = incoming[0]!.from.toString()
      expect(senderFromEvent).toBe(t.sender.getAddress().toString())

      // --- The step under test: recipient registers the sender, address learned IN-BAND.
      // (PXE-local; governs B's incoming legacy-tag scan, invisible to any circuit.) ---
      await t.walletB.registerSender(incoming[0]!.from as AztecAddress)

      // --- Tx 3: spend-back via `transfer` (unconstrained, AssertedToken-shaped) ---
      const spendBack = t.tokenB.methods.transfer(t.sender.getAddress(), SPEND_BACK)
      const profileSpendBack = await profile(spendBack, { from: t.recipient.getAddress() })
      await spendBack.send({ from: t.recipient.getAddress() })

      // In-circuit evidence: unconstrained delivery never touches the registry.
      const registrySteps = profileSpendBack.steps.filter((s) =>
        s.method.includes("HandshakeRegistry"),
      )
      expect(registrySteps).toHaveLength(0)

      // --- Discovery-side verdict on PXE A ---
      const senderExpectedFinal = MINT - SEND_1 - SEND_2 + SPEND_BACK
      const balancePureSync = await privateBalance(t.tokenA, t.sender.getAddress())
      let verdict: string
      if (balancePureSync === senderExpectedFinal) {
        verdict =
          "HANDSHAKE-BASED: the sender discovered the return via pure sync with no " +
          "registration — the unconstrained spend-back tagged onto the committed tx-1 " +
          "handshake (the secret is reverse-usable)."
      } else {
        expect(balancePureSync).toBe(MINT - SEND_1 - SEND_2)
        await t.walletA.registerSender(t.recipient.getAddress())
        expect(await privateBalance(t.tokenA, t.sender.getAddress())).toBe(senderExpectedFinal)
        verdict =
          "SENDER-ADDRESS-BASED: the return was invisible to pure sync and only surfaced " +
          "after walletA.registerSender(recipient) — the unconstrained spend-back fell back " +
          "to legacy sender-scoped tags, and sending tx 1 did NOT auto-register the " +
          "recipient on the sender's PXE."
      }
      console.log(`[verdict] ${verdict}`)

      // --- Results file ---
      const doc = [
        "# Leg-1 handshake tx profiles — v2: registerSender-from-event + unconstrained spend-back",
        "",
        "Generated by `packages/sdk/test/handshake/profileHandshakeRegistered.test.ts` (gates",
        "mode, no proving) against a live sandbox. Upstream v5 `Token`; the spend-back uses",
        "`transfer` (all `onchain_unconstrained`) — the closest shape to the current",
        "AssertedToken. The recipient learned the sender's address in-band from the Transfer",
        "event and explicitly `registerSender`'d it before spending back.",
        "",
        renderProfile(
          "Tx 1 — sender first contact via `transfer_in_private` (handshake bootstrap)",
          profile1,
        ),
        renderProfile("Tx 2 — sender via `transfer` (emits Transfer event)", profile2),
        renderProfile(
          "Tx 3 — recipient spend-back via `transfer` (first recipient tx, unconstrained)",
          profileSpendBack,
        ),
        "## Verdict: which tag mechanism carried the spend-back?",
        "",
        `- In-circuit: ${registrySteps.length} HandshakeRegistry steps in the spend-back trace (unconstrained delivery never calls the registry).`,
        `- Sender balance via pure sync, before any registration: \`${balancePureSync}\` (expected-if-discovered \`${senderExpectedFinal}\`)`,
        `- ${verdict}`,
        "",
        "## Flow facts",
        "",
        `- Sender identified from tx 2's Transfer event on PXE B: \`${senderFromEvent}\``,
        `- Recipient registered the sender from the event (PXE-local, no tx, no offchain message).`,
        `- Recipient balance after tx 2: \`${SEND_1 + SEND_2}\``,
        "",
      ].join("\n")
      writeFileSync(OUTPUT_PATH, doc)
      console.log(`[profile] results written to ${OUTPUT_PATH}`)
    },
    TIMEOUT * 2,
  )
})
