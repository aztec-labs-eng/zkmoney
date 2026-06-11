/**
 * End-to-end lifecycle test for the XMTP-delivered Aztec transfer flow.
 *
 * This is the integration test the rest of the receiver scope leans on for
 * cross-package confidence. It exercises the **real** components, end to
 * end:
 *
 *   sandbox PXE  →  TokenService.sendToken  →  build AztecSendTransferContent
 *                ↘
 *                 broadcaster's offchainEvent payload
 *                ↘
 *                 @xmtp/node-sdk `dev` env  →  real XMTP delivery
 *                                          ↘
 *                                           recipient client decodes via
 *                                           AztecSendTransferCodec
 *                                          ↘
 *                                           toTransferEventMessage hydrates
 *                                           into Aztec runtime types
 *                                          ↘
 *                                           recipient's TokenService.
 *                                           consumeTransferEventAndVerifyClaims
 *                                           against real PXE
 *
 * No mocks for the verifier; no mocks for the wire format. The XMTP
 * `dev` env is shared across developers, so the test uses fresh random
 * EOAs per run plus an `sentAtNs` lower bound to ignore any pollution
 * from concurrent runs.
 *
 * What this test does NOT exercise: the front-core TransferReceiver
 * orchestration above this layer (tag resolution, contact lookup,
 * TransactionStore writes, retry budgets, etc.). Those are covered by
 * the front-core unit suite. The receiver is composed from independently
 * tested pieces; this test answers the only cross-package question the
 * unit suite can't: *does the verifier accept what the broadcaster ships
 * over real XMTP?*
 *
 * Default to `describe.skipIf(!process.env.RUN_INTEGRATION)` because:
 *   - Sandbox PXE is required and takes 30-45 s to start.
 *   - `@xmtp/node-sdk` does real network calls against the `dev` env.
 *
 * To run locally:
 *   $ aztec start --local-network            # in a separate terminal
 *   $ RUN_INTEGRATION=1 pnpm --filter @obsidion/sdk test \
 *       transferLifecycle.integration.test.ts
 */

import { beforeAll, afterAll, describe, expect, it } from "vitest"
import type { BaseAccount } from "@aztec/aztec.js/account"

import { deployTestToken, setupTest, TIMEOUT } from "../utils/index.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import {
  AztecSendTransferContentTypeId,
  buildAztecSendTransfer,
  toTransferEventMessage,
  TokenService,
  type AztecSendTransferContent,
  type TokenTransferEventMessage,
} from "../../src/index.js"

import {
  identifierFor,
  twoPartyXmtpClients,
  type TwoPartyXmtpResult,
} from "./helpers/twoPartyXmtp.js"

// const RUN_INTEGRATION = process.env.RUN_INTEGRATION === "1"
const RUN_INTEGRATION = true

describe.skipIf(!RUN_INTEGRATION)("XMTP transfer lifecycle (real XMTP + real PXE)", () => {
  // ──── Aztec sandbox state ──────────────────────────────────────────────
  let wallet: ObsidionWalletTest
  let alice: BaseAccount
  let bob: BaseAccount
  let aliceTokenService: TokenService
  let bobTokenService: TokenService

  // ──── XMTP state ───────────────────────────────────────────────────────
  let xmtp: TwoPartyXmtpResult

  const initialBalance = 100n
  const transferAmount = 25n

  beforeAll(async () => {
    const setup = await setupTest()
    wallet = setup.wallet
    alice = setup.accounts[0]
    bob = setup.accounts[1]

    const token = await deployTestToken(
      wallet,
      alice.getAddress(),
      alice.getAddress(),
      alice.getAddress(),
      initialBalance,
      undefined,
      "Integration Token",
      "IT",
      0n,
    )

    aliceTokenService = await TokenService.create(wallet, alice, "assertedToken", token.contract.address)
    bobTokenService = await TokenService.create(wallet, bob, "assertedToken", token.contract.address)

    xmtp = await twoPartyXmtpClients("dev")
  }, TIMEOUT)

  afterAll(async () => {
    if (xmtp) await xmtp.cleanup()
  })

  it(
    "delivers a verified transfer end-to-end via real XMTP + real PXE",
    async () => {
      // ── 1. Alice sends an on-chain transfer to Bob. ─────────────────────
      const transfer = await aliceTokenService.sendToken(
        bob.getAddress(),
        transferAmount.toString(),
        { userAccount: alice },
      )
      const result = await transfer.txPromise
      expect(result.transferEventMessage).toBeDefined()
      const sentEvent = result.transferEventMessage!

      // ── 2. Alice builds the AztecSendTransferContent (broadcaster path). ─
      const content: AztecSendTransferContent = buildAztecSendTransfer({
        senderTag: "alice-it",
        token: {
          address: aliceTokenService.tokenAddress.toString(),
          symbol: "IT",
          decimals: 0,
        },
        amountAtomic: transferAmount,
        networkId: "aztec-sandbox",
        memo: "integration-test",
        offchainEvent: sentEvent,
      })

      // ── 3. Alice ships the content to Bob's XMTP inbox. ─────────────────
      const aliceConvo = await xmtp.alice.client.conversations.newDmWithIdentifier(
        identifierFor(xmtp.bob.ethAddress),
      )
      // The Client is generic over the codec's static type; the wire-format
      // contentType drives encoding, so the explicit content-type id below is
      // what makes the codec dispatch on the recipient side.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const messageId = await (aliceConvo as any).send(content, AztecSendTransferContentTypeId)
      expect(typeof messageId).toBe("string")

      // ── 4. Bob streams in the AztecSendTransfer message. ────────────────
      const received = await xmtp.bob.reader.waitFor(
        (c) => c.amount === transferAmount.toString() && c.memo === "integration-test",
      )
      expect(received.senderInboxId).toBe(xmtp.alice.client.inboxId)
      expect(received.content.senderTag).toBe("alice-it")
      expect(received.content.memo).toBe("integration-test")
      expect(received.content.amount).toBe(transferAmount.toString())
      expect(received.content.offchainEvent).toBeDefined()

      // ── 5. Bob hydrates the offchain event back into runtime types. ─────
      const hydrated: TokenTransferEventMessage = toTransferEventMessage(
        received.content.offchainEvent!,
      )
      expect(hydrated.recipient).toStrictEqual(bob.getAddress())
      expect(hydrated.contractAddress).toStrictEqual(aliceTokenService.tokenAddress)
      // Equal byte-for-byte to what Alice produced before encoding.
      expect(hydrated.txHash.toString()).toBe(sentEvent.txHash.toString())
      expect(hydrated.blockNumber).toBe(sentEvent.blockNumber)

      // ── 6. Bob runs the verifier against real PXE — happy path. ─────────
      const verified = await bobTokenService.consumeTransferEventAndVerifyClaims(hydrated, {
        sender: alice.getAddress(),
        recipient: bob.getAddress(),
        amount: transferAmount.toString(),
        blockNumber: hydrated.blockNumber,
        recipientAccount: bob,
      })
      expect(verified).toBe(true)
    },
    TIMEOUT,
  )

  it(
    "rejects a tampered offchain event over the wire",
    async () => {
      const transfer = await aliceTokenService.sendToken(
        bob.getAddress(),
        transferAmount.toString(),
        { userAccount: alice },
      )
      const result = await transfer.txPromise
      const sentEvent = result.transferEventMessage!

      const content = buildAztecSendTransfer({
        senderTag: "alice-it",
        token: {
          address: aliceTokenService.tokenAddress.toString(),
          symbol: "IT",
          decimals: 0,
        },
        amountAtomic: transferAmount,
        networkId: "aztec-sandbox",
        offchainEvent: sentEvent,
      })

      // Tamper the first ciphertext field. The codec still parses
      // (schema-valid hex), but the encrypted event will no longer
      // decrypt to a real on-chain TransferEvent.
      const original = content.offchainEvent!.ciphertext[0]
      const lastChar = original[original.length - 1]
      const flipped = lastChar === "0" ? "1" : "0"
      const tampered: AztecSendTransferContent = {
        ...content,
        offchainEvent: {
          ...content.offchainEvent!,
          ciphertext: [
            original.slice(0, original.length - 1) + flipped,
            ...content.offchainEvent!.ciphertext.slice(1),
          ],
        },
      }

      const aliceConvo = await xmtp.alice.client.conversations.newDmWithIdentifier(
        identifierFor(xmtp.bob.ethAddress),
      )
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (aliceConvo as any).send(tampered, AztecSendTransferContentTypeId)

      // Bob receives the tampered message — match on the tampered
      // ciphertext's first field so this test doesn't pick up the
      // happy-path test's untampered message.
      const received = await xmtp.bob.reader.waitFor(
        (c) => c.offchainEvent?.ciphertext[0] === tampered.offchainEvent!.ciphertext[0],
      )
      const hydrated = toTransferEventMessage(received.content.offchainEvent!)

      const verified = await bobTokenService.consumeTransferEventAndVerifyClaims(hydrated, {
        sender: alice.getAddress(),
        recipient: bob.getAddress(),
        amount: transferAmount.toString(),
        blockNumber: hydrated.blockNumber,
        recipientAccount: bob,
      })
      // Tampering doesn't produce a verifier throw — it returns `false`,
      // which is exactly the "rejected" path the receiver maps to a
      // transient deferred (and the wiring eventually flushes to
      // verifier-rejected-final).
      expect(verified).toBe(false)
    },
    TIMEOUT,
  )
})
