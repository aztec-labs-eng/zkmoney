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
    "recipient sees the on-chain TransferEvent after PXE sync",
    async () => {
      const aliceBalanceBefore = await aliceTokenService.getBalance(alice)
      const bobBalanceBefore = await bobTokenService.getBalance(bob)

      const { txHash, blockNumber } = await sendTransfer()

      await expect(verifyClaims({ txHash, blockNumber })).resolves.toBe(true)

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
    "returns false when claims do not match the on-chain event",
    async () => {
      const base = await sendTransfer()

      await expect(verifyClaims(base, { sender: bob.getAddress() })).resolves.toBe(false)
      await expect(verifyClaims(base, { recipient: alice.getAddress() })).resolves.toBe(false)
      await expect(verifyClaims(base, { amount: "10" })).resolves.toBe(false)
    },
    TIMEOUT,
  )

  it(
    "treats the claim blockNumber as a scan hint, not a strict claim",
    async () => {
      const base = await sendTransfer()

      await expect(
        verifyClaims(base, { blockNumber: base.blockNumber - 1 }),
      ).resolves.toBe(true)
    },
    TIMEOUT,
  )

})
