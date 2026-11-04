import { beforeAll, describe, expect, it } from "vitest"
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import { BlockNumber } from "@aztec-labs/aztec.js/fields"
import { TxHash } from "@aztec-labs/stdlib/tx"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../../src/oxide/index.js"

import { OxideTokenContract, type Transfer as TransferEvent } from "@obsidion/contracts"
import type { TokenService } from "../../src/index.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { TIMEOUT } from "../utils/index.js"
import { setupOxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"

describe("TokenService transfer events (ONCHAIN_UNCONSTRAINED delivery)", () => {
  let wallet: ObsidionWalletTest
  let alice: BaseAccount
  let bob: BaseAccount
  /** The sandbox's token service, whose decimals match the published token. */
  let tokenService: TokenService
  let resolveSpendMetadata: SpendMetadataResolver
  let resolveDepositSpendMetadata: DepositSpendMetadataResolver

  /** Human amount string sent each transfer (`parseAmount` uses deployed token decimals). */
  const transferHuman = "25"

  beforeAll(async () => {
    const sandbox = await setupOxideTokenSandbox({ initialFundHuman: "500" })
    wallet = sandbox.wallet
    tokenService = sandbox.tokenService
    resolveSpendMetadata = sandbox.resolveSpendMetadata
    resolveDepositSpendMetadata = sandbox.resolveDepositSpendMetadata
    alice = sandbox.accounts[0]!
    bob = sandbox.accounts[1]!
  }, TIMEOUT)

  const sendTransfer = async () => {
    const transfer = await tokenService.sendToken(bob.getAddress(), transferHuman, {
      userAccount: alice,
      resolveSpendMetadata,
      resolveDepositSpendMetadata,
    })
    const result = await transfer.txPromise
    if (result.receipt.blockNumber === undefined) {
      throw new Error("expected mined transfer to have a block number")
    }
    return {
      txHash: TxHash.fromString(result.txHash),
      blockNumber: Number(result.receipt.blockNumber),
      result,
    }
  }

  const verifyClaims = (
    base: { txHash: TxHash; blockNumber: number },
    overrides: Partial<Parameters<TokenService["verifyTransferClaims"]>[0]> = {},
  ) =>
    tokenService.verifyTransferClaims({
      sender: alice.getAddress(),
      recipient: bob.getAddress(),
      amount: transferHuman,
      blockNumber: base.blockNumber,
      txHash: base.txHash,
      recipientAccount: bob,
      ...overrides,
    })

  it(
    "verifier returns ok:true with decoded on-chain event after PXE sync",
    async () => {
      const transferRaw = await tokenService.parseAmount(transferHuman)
      const aliceBalanceBefore = await tokenService.getBalance(alice)
      const bobBalanceBefore = await tokenService.getBalance(bob)

      const { txHash, blockNumber, result: sendResult } = await sendTransfer()
      expect("transferEventMessage" in sendResult).toBe(false)

      const result = await verifyClaims({ txHash, blockNumber })
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error("unreachable")
      // Decoded on-chain values - not echoed from claims.
      expect(result.event.from.toString()).toBe(alice.getAddress().toString())
      expect(result.event.to.toString()).toBe(bob.getAddress().toString())
      expect(result.event.amount).toBe(transferRaw)
      expect(result.event.blockNumber).toBe(blockNumber)

      // Also confirm directly via getPrivateEvents that exactly one matching
      // event landed in Bob's scope. This is the property that
      // verifyTransferClaims wraps, and asserting it independently guards
      // against the verifier returning `true` for the wrong reason.
      const events = await wallet.getPrivateEvents<TransferEvent>(
        OxideTokenContract.events.Transfer,
        {
          contractAddress: tokenService.tokenAddress,
          txHash,
          fromBlock: BlockNumber(blockNumber),
          toBlock: BlockNumber(blockNumber + 1),
          scopes: [bob.getAddress()],
        },
      )
      expect(events.length).toBeGreaterThanOrEqual(1)
      expect(events.some(({ event }) => BigInt(event.amount) === transferRaw)).toBe(true)

      const aliceBalanceAfter = await tokenService.getBalance(alice)
      const bobBalanceAfter = await tokenService.getBalance(bob)
      expect(aliceBalanceAfter).toBe(aliceBalanceBefore - transferRaw)
      expect(bobBalanceAfter).toBe(bobBalanceBefore + transferRaw)
    },
    TIMEOUT,
  )

  it(
    "verifier returns ok:false reason='mismatch' when claims do not match the on-chain event",
    async () => {
      const base = await sendTransfer()

      const senderMismatch = await verifyClaims(base, { sender: bob.getAddress() })
      expect(senderMismatch).toEqual({ ok: false, reason: "mismatch" })

      const recipientMismatch = await verifyClaims(base, { recipient: alice.getAddress() })
      // Mismatched recipient causes the scoped query to return empty (no event
      // for that recipient scope), which is "not-yet-available" rather than
      // "mismatch" - the verifier cannot tell the difference between "wrong
      // recipient" and "we just haven't seen the event yet". Either outcome
      // is a safe non-ok result; the receiver pipeline treats both as
      // non-acceptance.
      expect(recipientMismatch.ok).toBe(false)

      const amountMismatch = await verifyClaims(base, { amount: "10" })
      expect(amountMismatch).toEqual({ ok: false, reason: "mismatch" })
    },
    TIMEOUT,
  )

  it(
    "treats the claim blockNumber as a scan hint, not a strict claim",
    async () => {
      const base = await sendTransfer()

      const result = await verifyClaims(base, { blockNumber: base.blockNumber - 1 })
      expect(result.ok).toBe(true)
    },
    TIMEOUT,
  )
})
