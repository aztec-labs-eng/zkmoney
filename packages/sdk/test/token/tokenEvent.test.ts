import { beforeAll, describe, expect, it } from "vitest"
import type { BaseAccount } from "@aztec/aztec.js/account"
import { deployTestToken, setupTest, TIMEOUT } from "../utils"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { TokenService, type TokenTransferEventMessage } from "../../src/index.js"

describe("TokenService transfer events", () => {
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

  const verifyClaims = (
    message: TokenTransferEventMessage,
    overrides: Partial<Parameters<TokenService["consumeTransferEventAndVerifyClaims"]>[1]> = {},
  ) => {
    return bobTokenService.consumeTransferEventAndVerifyClaims(message, {
      sender: alice.getAddress(),
      recipient: bob.getAddress(),
      amount: transferAmount.toString(),
      blockNumber: message.blockNumber,
      recipientAccount: bob,
      ...overrides,
    })
  }

  it(
    "returns an offchain transfer event message and verifies matching claims",
    async () => {
      const aliceBalanceBefore = await aliceTokenService.getBalance(alice)
      const bobBalanceBefore = await bobTokenService.getBalance(bob)

      const transfer = await aliceTokenService.sendToken(
        bob.getAddress(),
        transferAmount.toString(),
        { userAccount: alice },
      )
      const result = await transfer.txPromise

      expect(result.transferEventMessage).toBeDefined()
      const message = result.transferEventMessage!
      expect(message.recipient).toStrictEqual(bob.getAddress())
      expect(message.contractAddress).toStrictEqual(aliceTokenService.tokenAddress)
      expect(message.anchorBlockTimestamp).toBeTypeOf("bigint")
      expect(message.blockNumber).toBeTypeOf("number")

      await expect(verifyClaims(message)).resolves.toBe(true)

      const aliceBalanceAfter = await aliceTokenService.getBalance(alice)
      const bobBalanceAfter = await bobTokenService.getBalance(bob)

      expect(aliceBalanceAfter).toBe(aliceBalanceBefore - transferAmount)
      expect(bobBalanceAfter).toBe(bobBalanceBefore + transferAmount)
    },
    TIMEOUT,
  )

  it(
    "returns false when the message claims do not match the consumed event",
    async () => {
      const transfer = await aliceTokenService.sendToken(
        bob.getAddress(),
        transferAmount.toString(),
        { userAccount: alice },
      )
      const result = await transfer.txPromise
      const message = result.transferEventMessage!

      await expect(verifyClaims(message, { sender: bob.getAddress() })).resolves.toBe(false)
      await expect(verifyClaims(message, { recipient: alice.getAddress() })).resolves.toBe(false)
      await expect(verifyClaims(message, { amount: "10" })).resolves.toBe(false)
      await expect(verifyClaims(message, { blockNumber: message.blockNumber + 1 })).resolves.toBe(
        false,
      )
    },
    TIMEOUT,
  )
})
