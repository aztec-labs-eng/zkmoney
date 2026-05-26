import { beforeAll, describe, expect, it } from "vitest"
import type { BaseAccount } from "@aztec/aztec.js/account"
import { BlockNumber } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"
import { deployTestToken, setupTest, TIMEOUT } from "../utils"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { TokenService } from "../../src/index.js"
import { ObsidionTokenContract, type TransferEvent } from "@obsidion/contracts"

describe("TokenService transfer events (ONCHAIN_UNCONSTRAINED delivery)", () => {
  let wallet: ObsidionWalletTest
  let alice: BaseAccount
  let bob: BaseAccount
  let aliceTokenService: TokenService
  let bobTokenService: TokenService

  const initialBalance = 100n
  const transferAmount = 25n

  beforeAll(async () => {
    const setup = await setupTest(false)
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
      "Test Token",
      "TT",
      0n,
    )

    aliceTokenService = await TokenService.create(wallet, alice, "DAI", token.contract.address)
    bobTokenService = await TokenService.create(wallet, bob, "DAI", token.contract.address)
  }, TIMEOUT)

  const sendTransfer = async () => {
    const transfer = await aliceTokenService.sendToken(
      bob.getAddress(),
      transferAmount.toString(),
      { userAccount: alice },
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

  const verifyClaims = (
    base: { txHash: TxHash; blockNumber: number },
    overrides: Partial<Parameters<TokenService["verifyTransferClaims"]>[0]> = {},
  ) =>
    bobTokenService.verifyTransferClaims({
      sender: alice.getAddress(),
      recipient: bob.getAddress(),
      amount: transferAmount.toString(),
      blockNumber: base.blockNumber,
      txHash: base.txHash,
      recipientAccount: bob,
      ...overrides,
    })

  it(
    "verifier returns ok:true with decoded on-chain event after PXE sync",
    async () => {
      const aliceBalanceBefore = await aliceTokenService.getBalance(alice)
      const bobBalanceBefore = await bobTokenService.getBalance(bob)

      const { txHash, blockNumber } = await sendTransfer()

      const result = await verifyClaims({ txHash, blockNumber })
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error("unreachable")
      // Decoded on-chain values — not echoed from claims.
      expect(result.event.from.toString()).toBe(alice.getAddress().toString())
      expect(result.event.to.toString()).toBe(bob.getAddress().toString())
      expect(result.event.amount).toBe(transferAmount)
      expect(result.event.blockNumber).toBe(blockNumber)

      // Also confirm directly via getPrivateEvents that exactly one matching
      // event landed in Bob's scope — this is the property that verifyTransferClaims
      // wraps, and asserting it independently guards against the verifier
      // returning `true` for the wrong reason.
      const events = await wallet.getPrivateEvents<TransferEvent>(
        ObsidionTokenContract.events.TransferEvent,
        {
          contractAddress: aliceTokenService.tokenAddress,
          txHash,
          fromBlock: BlockNumber(blockNumber),
          toBlock: BlockNumber(blockNumber + 1),
          scopes: [bob.getAddress()],
        },
      )
      expect(events.length).toBeGreaterThanOrEqual(1)
      expect(events.some(({ event }) => BigInt(event.amount) === transferAmount)).toBe(true)

      const aliceBalanceAfter = await aliceTokenService.getBalance(alice)
      const bobBalanceAfter = await bobTokenService.getBalance(bob)
      expect(aliceBalanceAfter).toBe(aliceBalanceBefore - transferAmount)
      expect(bobBalanceAfter).toBe(bobBalanceBefore + transferAmount)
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
      // "mismatch" — the verifier cannot tell the difference between "wrong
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
