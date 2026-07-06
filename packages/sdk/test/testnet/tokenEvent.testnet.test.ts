/**
 * Manual testnet E2E for the TokenService transfer-event verifier
 * (MessageDelivery.ONCHAIN_UNCONSTRAINED delivery).
 *
 * This is the testnet companion to the sandbox suite in
 * `packages/sdk/test/token/tokenEvent.test.ts`. It deploys a real token,
 * submits a real private transfer to Aztec testnet, then asserts the
 * recipient's PXE syncs the on-chain `TransferEvent` and
 * `TokenService.verifyTransferClaims` decodes + matches it.
 *
 * Unlike the sandbox test (one wallet, two pre-funded Schnorr accounts), the
 * testnet harness has no pre-funded accounts: `setupTestnet()` mints fresh
 * keys per call and returns one ObsidionAccount per wallet, paying fees via
 * Obsidion's sponsorFPC. So this uses the two-wallet pattern established by
 * `xmtp-transfer-lifecycle.testnet.test.ts` — sender + receiver each get their
 * own wallet/PXE/account.
 *
 * Prerequisites:
 *   pnpm --prefix packages/backend/address-registry start
 *
 * Run:
 *   TESTNET_TOKEN_EVENT=1 \
 *     pnpm --prefix packages/sdk exec vitest run \
 *     test/testnet/tokenEvent.testnet.test.ts
 */

import { beforeAll, describe, expect, it } from "vitest"
import { BlockNumber } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"
import { ObsidionTokenContract, type TransferEvent } from "@obsidion/contracts"
import { ContractService, TokenService } from "../../src/index.js"
import { setupTestnet, skipUnlessTestnet, type TestnetSetupResult } from "./setupTestnet.js"

const RUN_TESTNET_TOKEN_EVENT = process.env.TESTNET_TOKEN_EVENT === "1"

const TEST_TIMEOUT_MS = 45 * 60_000
// After `txPromise` resolves the tx is mined, but the *receiver's* PXE still
// has to sync the block before the event is visible — verifyTransferClaims
// returns `not-yet-available` until then.
const EVENT_SYNC_TIMEOUT_MS = 8 * 60_000
const SENDER_BALANCE_POLL_TIMEOUT_MS = 90_000
const POLL_INTERVAL_MS = 5_000

const TOKEN_NAME = "Testnet Token Event"
const TOKEN_SYMBOL = "TTE"
const TOKEN_DECIMALS = 0
const INITIAL_BALANCE = 100n
const TRANSFER_AMOUNT = 25n

describe.skipIf(skipUnlessTestnet() || !RUN_TESTNET_TOKEN_EVENT)(
  "TokenService transfer events (ONCHAIN_UNCONSTRAINED delivery) — testnet E2E",
  () => {
    let senderSetup: TestnetSetupResult
    let receiverSetup: TestnetSetupResult
    let senderTokenService: TokenService
    let receiverTokenService: TokenService

    beforeAll(async () => {
      // Two independent wallets/PXEs/accounts (sender = "alice", receiver = "bob").
      senderSetup = await setupTestnet()
      receiverSetup = await setupTestnet()

      // Use "DAI" (not "USDC"): all of USDC/DAI/WETH map to the same local
      // ObsidionToken artifact, but "USDC" is the one token name present in the
      // testnet address registry. TokenService.create resolves a registered
      // name to its canonical on-chain instance and tries to register it with
      // the local artifact — which fails with an artifact class-id mismatch
      // whenever the local artifact has drifted from the deployed USDC. "DAI"
      // is absent from the registry, so registerContractWithName no-ops and we
      // only ever register the fresh token we deploy below. (Mirrors the
      // sandbox tokenEvent.test.ts, which also uses "DAI".)
      senderTokenService = await TokenService.create(senderSetup.wallet, senderSetup.account, "DAI")

      // Deploy + mint through TokenService with sponsorFPC send options — NOT
      // the sandbox `deployTestToken` helper, which falls back to
      // getDefaultSendOptions and assumes pre-existing fee juice the fresh
      // account doesn't have.
      await senderTokenService.deployToken(TOKEN_NAME, TOKEN_SYMBOL, TOKEN_DECIMALS, {
        deployerAccount: senderSetup.account,
        sendOptions: testnetSendOptions(senderSetup),
      })
      console.log(`[token-event-testnet] token deployed: ${senderTokenService.tokenAddress}`)

      const mint = await senderTokenService.mintToken(
        senderSetup.fromAddress,
        INITIAL_BALANCE.toString(),
        {
          userAccount: senderSetup.account,
          useRawAmount: true,
          sendOptions: testnetSendOptions(senderSetup),
        },
      )
      await mint.txPromise
      console.log(`[token-event-testnet] minted ${INITIAL_BALANCE} ${TOKEN_SYMBOL} to sender`)

      // Make the token + sender visible to the receiver's PXE so its block
      // sync can discover and decode the TransferEvent. The ContractService
      // singleton points at the receiver's PXE because setupTestnet() ran for
      // the receiver last (same ordering the XMTP testnet test relies on).
      await ContractService.getInstance().registerContractWithAddress(
        senderTokenService.tokenAddress,
        "DAI",
      )
      receiverTokenService = await TokenService.create(
        receiverSetup.wallet,
        receiverSetup.account,
        "DAI",
        senderTokenService.tokenAddress,
      )
      await receiverSetup.wallet.pxe.registerSender(senderSetup.fromAddress)
    }, TEST_TIMEOUT_MS)

    const sendTransfer = async () => {
      const transfer = await senderTokenService.sendToken(
        receiverSetup.fromAddress,
        TRANSFER_AMOUNT.toString(),
        {
          userAccount: senderSetup.account,
          useRawAmount: true,
          sendOptions: testnetSendOptions(senderSetup),
        },
      )
      const result = await transfer.txPromise
      if (result.receipt.blockNumber === undefined) {
        throw new Error("expected mined transfer to have a block number")
      }
      return {
        txHash: TxHash.fromString(result.txHash),
        blockNumber: Number(result.receipt.blockNumber),
      }
    }

    const verifyClaims = (base: { txHash: TxHash; blockNumber: number }) =>
      receiverTokenService.verifyTransferClaims({
        sender: senderSetup.fromAddress,
        recipient: receiverSetup.fromAddress,
        amount: TRANSFER_AMOUNT.toString(),
        blockNumber: base.blockNumber,
        txHash: base.txHash,
        recipientAccount: receiverSetup.account,
        useRawAmount: true,
      })

    it(
      "verifier returns ok:true with decoded on-chain event after PXE sync",
      async () => {
        const senderBalanceBefore = await senderTokenService.getBalance(senderSetup.account)
        const receiverBalanceBefore = await receiverTokenService.getBalance(receiverSetup.account)

        const { txHash, blockNumber } = await sendTransfer()
        console.log(`[token-event-testnet] transfer mined: ${txHash} @ block ${blockNumber}`)

        const result = await pollUntilVerified({ txHash, blockNumber }, verifyClaims)
        expect(result.ok).toBe(true)
        if (!result.ok) throw new Error("unreachable")
        // Decoded on-chain values — not echoed from claims.
        expect(result.event.from.toString()).toBe(senderSetup.fromAddress.toString())
        expect(result.event.to.toString()).toBe(receiverSetup.fromAddress.toString())
        expect(result.event.amount).toBe(TRANSFER_AMOUNT)
        expect(result.event.blockNumber).toBe(blockNumber)

        // Independently confirm via getPrivateEvents that a matching event
        // landed in the receiver's scope — the property verifyTransferClaims
        // wraps, asserted directly to guard against the verifier returning
        // `true` for the wrong reason.
        const events = await receiverSetup.wallet.getPrivateEvents<TransferEvent>(
          ObsidionTokenContract.events.TransferEvent,
          {
            contractAddress: receiverTokenService.tokenAddress,
            txHash,
            fromBlock: BlockNumber(blockNumber),
            toBlock: BlockNumber(blockNumber + 1),
            scopes: [receiverSetup.fromAddress],
          },
        )
        expect(events.length).toBeGreaterThanOrEqual(1)
        expect(events.some(({ event }) => BigInt(event.amount) === TRANSFER_AMOUNT)).toBe(true)

        const receiverBalanceAfter = await receiverTokenService.getBalance(receiverSetup.account)
        expect(receiverBalanceAfter - receiverBalanceBefore).toBe(TRANSFER_AMOUNT)

        // The sender's PXE lags behind the receiver's; only warn if it hasn't
        // caught up within the poll window (mirrors the XMTP testnet test).
        const senderBalanceAfter = await pollSenderBalanceDelta({
          tokenService: senderTokenService,
          account: senderSetup.account,
          before: senderBalanceBefore,
          expectedDelta: TRANSFER_AMOUNT,
        })
        if (senderBalanceBefore - senderBalanceAfter !== TRANSFER_AMOUNT) {
          console.warn("[token-event-testnet] sender balance did not catch up within poll window", {
            senderBefore: senderBalanceBefore.toString(),
            senderAfter: senderBalanceAfter.toString(),
            expectedDelta: TRANSFER_AMOUNT.toString(),
          })
        }
      },
      TEST_TIMEOUT_MS,
    )
  },
)

function testnetSendOptions(setup: TestnetSetupResult) {
  return {
    from: setup.fromAddress,
    fee: {
      paymentMethod: setup.sponsoredFeePaymentMethod,
    },
  }
}

async function pollUntilVerified(
  base: { txHash: TxHash; blockNumber: number },
  verifyClaims: (base: {
    txHash: TxHash
    blockNumber: number
  }) => Promise<Awaited<ReturnType<TokenService["verifyTransferClaims"]>>>,
): Promise<Awaited<ReturnType<TokenService["verifyTransferClaims"]>>> {
  const startedAt = Date.now()
  let last: Awaited<ReturnType<TokenService["verifyTransferClaims"]>> = {
    ok: false,
    reason: "not-yet-available",
  }
  while (Date.now() - startedAt < EVENT_SYNC_TIMEOUT_MS) {
    last = await verifyClaims(base)
    if (last.ok) return last
    console.log("[token-event-testnet] verify poll", {
      txHash: base.txHash.toString(),
      elapsedMs: Date.now() - startedAt,
      reason: last.reason,
    })
    // `mismatch` is a permanent rejection — no point polling further.
    if (last.reason === "mismatch") return last
    await sleep(POLL_INTERVAL_MS)
  }
  return last
}

async function pollSenderBalanceDelta({
  tokenService,
  account,
  before,
  expectedDelta,
}: {
  tokenService: TokenService
  account: TestnetSetupResult["account"]
  before: bigint
  expectedDelta: bigint
}): Promise<bigint> {
  const startedAt = Date.now()
  let lastBalance = await tokenService.getBalance(account)
  while (Date.now() - startedAt < SENDER_BALANCE_POLL_TIMEOUT_MS) {
    if (before - lastBalance === expectedDelta) return lastBalance
    await sleep(POLL_INTERVAL_MS)
    lastBalance = await tokenService.getBalance(account)
  }
  return lastBalance
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
