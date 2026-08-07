/**
 * End-to-end lifecycle test for the XMTP-delivered Aztec transfer flow.
 *
 * This is the integration test the rest of the receiver scope leans on for
 * cross-package confidence. It exercises the **real** components, end to
 * end:
 *
 *   sandbox PXE  →  TokenService.sendToken  →  TransferEvent emitted via
 *                                              MessageDelivery.ONCHAIN_UNCONSTRAINED
 *                ↘                              (PXE sync surfaces it to
 *                 build AztecSendTransferContent recipient's scope)
 *                ↘
 *                 @xmtp/node-sdk `dev` env  →  real XMTP delivery
 *                                          ↘
 *                                           recipient client decodes via
 *                                           AztecSendTransferCodec
 *                                          ↘
 *                                           recipient's TokenService.
 *                                           verifyTransferClaims against
 *                                           real PXE (no offchain envelope
 *                                           — the on-chain log alone
 *                                           drives discovery)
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

import { TxHash } from "@aztec/stdlib/tx"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../../src/oxide/index.js"

import { TIMEOUT } from "../utils/index.js"
import { setupAssertedTokenSandbox } from "../utils/assertedTokenOxideSandbox.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import {
  AztecSendTransferContentTypeId,
  buildAztecSendTransfer,
  TokenService,
  type AztecSendTransferContent,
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
  // Single asserted-token service; send/verify select the acting account
  // per call (`userAccount` / `recipientAccount`), matching tokenEvent.test.ts.
  let tokenService: TokenService
  let resolveSpendMetadata: SpendMetadataResolver
  let resolveDepositSpendMetadata: DepositSpendMetadataResolver

  // ──── XMTP state ───────────────────────────────────────────────────────
  let xmtp: TwoPartyXmtpResult

  const transferAmount = 25n

  beforeAll(async () => {
    // `sendToken` / `verifyTransferClaims` take the human amount string
    // ("25"), parsed against the token's decimals; the XMTP wire content
    // carries its own self-described amount. The relayer (accounts[0] ==
    // alice) receives the initial L1→L2 funded balance (100 > 25).
    const sandbox = await setupAssertedTokenSandbox({
      initialFundHuman: "100",
    })
    wallet = sandbox.wallet
    tokenService = sandbox.tokenService
    resolveSpendMetadata = sandbox.resolveSpendMetadata
    resolveDepositSpendMetadata = sandbox.resolveDepositSpendMetadata
    alice = sandbox.accounts[0]!
    bob = sandbox.accounts[1]!

    xmtp = await twoPartyXmtpClients("dev")
  }, TIMEOUT)

  afterAll(async () => {
    if (xmtp) await xmtp.cleanup()
  })

  it(
    "delivers a verified transfer end-to-end via real XMTP + real PXE",
    async () => {
      // ── 1. Alice sends an on-chain transfer to Bob. ─────────────────────
      const transfer = await tokenService.sendToken(bob.getAddress(), transferAmount.toString(), {
        userAccount: alice,
        resolveSpendMetadata,
        resolveDepositSpendMetadata,
      })
      const result = await transfer.txPromise
      if (result.receipt.blockNumber === undefined) {
        throw new Error("expected mined transfer to have a block number")
      }
      const txHash = TxHash.fromString(result.txHash)
      const blockNumber = Number(result.receipt.blockNumber)

      // ── 2. Alice builds the 2.0 AztecSendTransferContent.
      //      `txHash` is the required top-level identifier that lets the
      //      recipient look up the receipt and run the verifier against
      //      the on-chain TransferEvent.
      const content: AztecSendTransferContent = buildAztecSendTransfer({
        senderTag: "alice-it",
        token: {
          address: tokenService.tokenAddress.toString(),
          symbol: "IT",
          decimals: 0,
        },
        amountAtomic: transferAmount,
        networkId: "aztec-sandbox",
        memo: "integration-test",
        txHash: txHash.toString(),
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
      expect(received.content.txHash).toBe(txHash.toString())
      expect("offchainEvent" in received.content).toBe(false)

      // ── 5. Bob runs the verifier against real PXE — happy path.
      //      The on-chain log alone drives discovery; no envelope hydration
      //      is required. The verifier returns the decoded on-chain
      //      `event`, which the receiver propagates downstream — claims
      //      values must NOT be echoed.
      const verified = await tokenService.verifyTransferClaims({
        sender: alice.getAddress(),
        recipient: bob.getAddress(),
        amount: transferAmount.toString(),
        blockNumber,
        txHash,
        recipientAccount: bob,
      })
      expect(verified.ok).toBe(true)
      if (!verified.ok) throw new Error("unreachable")
      // The on-chain TransferEvent carries the atomic amount (human × 10^decimals),
      // not the human value echoed on the wire.
      const transferRaw = await tokenService.parseAmount(transferAmount.toString())
      expect(verified.event.from.toString()).toBe(alice.getAddress().toString())
      expect(verified.event.to.toString()).toBe(bob.getAddress().toString())
      expect(verified.event.amount).toBe(transferRaw)
      expect(verified.event.blockNumber).toBe(blockNumber)
    },
    TIMEOUT,
  )

  it(
    "rejects a mismatched claim after a real XMTP round-trip",
    async () => {
      const transfer = await tokenService.sendToken(bob.getAddress(), transferAmount.toString(), {
        userAccount: alice,
        resolveSpendMetadata,
        resolveDepositSpendMetadata,
      })
      const result = await transfer.txPromise
      if (result.receipt.blockNumber === undefined) {
        throw new Error("expected mined transfer to have a block number")
      }
      const txHash = TxHash.fromString(result.txHash)
      const blockNumber = Number(result.receipt.blockNumber)

      const content = buildAztecSendTransfer({
        senderTag: "alice-it",
        token: {
          address: tokenService.tokenAddress.toString(),
          symbol: "IT",
          decimals: 0,
        },
        amountAtomic: transferAmount,
        networkId: "aztec-sandbox",
        memo: "mismatch-claim",
        txHash: txHash.toString(),
      })

      const aliceConvo = await xmtp.alice.client.conversations.newDmWithIdentifier(
        identifierFor(xmtp.bob.ethAddress),
      )
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (aliceConvo as any).send(content, AztecSendTransferContentTypeId)

      // Match on the mismatch-claim memo so this test doesn't pick up the
      // happy-path test's message.
      const received = await xmtp.bob.reader.waitFor((c) => c.memo === "mismatch-claim")
      expect(received.content.amount).toBe(transferAmount.toString())

      // Bob calls the verifier with a deliberately wrong amount. The
      // verifier reads the on-chain TransferEvent (real PXE) and returns
      // `{ok:false, reason:"mismatch"}` — the receiver maps this to a
      // verifier-rejected-final outcome.
      const verified = await tokenService.verifyTransferClaims({
        sender: alice.getAddress(),
        recipient: bob.getAddress(),
        amount: (transferAmount + 1n).toString(),
        blockNumber,
        txHash,
        recipientAccount: bob,
      })
      expect(verified).toEqual({ ok: false, reason: "mismatch" })
    },
    TIMEOUT,
  )
})
