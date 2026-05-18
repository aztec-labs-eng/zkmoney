import { beforeAll, describe, expect, it } from "vitest"
import type { BaseAccount } from "@aztec/aztec.js/account"
import type { AztecNode } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"

import { TokenService, type TokenTransferEventMessage } from "../../src/index.js"
import { TIMEOUT } from "../utils/index.js"
import { setupAssertedTokenSandbox } from "../utils/assertedTokenOxideSandbox.js"

describe("TokenService transfer events", () => {
  let node: AztecNode
  let alice: BaseAccount
  let bob: BaseAccount
  /**
   * Same instance that called `deployToken` — keeps `tokenInfo.decimals` aligned with the chain
   * (fresh `TokenService.create(..., "DAI", addr)` would fall back to static DAI=18 and break `parseAmount`).
   */
  let tokenService: TokenService
  let resolveSpendMetadata: SpendMetadataResolver

  /** Human amount string sent each transfer (`parseAmount` uses deployed token decimals). */
  const transferHuman = "25"

  beforeAll(async () => {
    const sandbox = await setupAssertedTokenSandbox({ initialFundHuman: "500" })
    node = sandbox.node
    tokenService = sandbox.tokenService
    resolveSpendMetadata = sandbox.resolveSpendMetadata
    alice = sandbox.accounts[0]!
    bob = sandbox.accounts[1]!
  }, TIMEOUT)

  const verifyClaims = (
    message: TokenTransferEventMessage,
    overrides: Partial<Parameters<TokenService["consumeTransferEventAndVerifyClaims"]>[1]> = {},
  ) => {
    return tokenService.consumeTransferEventAndVerifyClaims(message, {
      sender: alice.getAddress(),
      recipient: bob.getAddress(),
      amount: transferHuman,
      blockNumber: message.blockNumber,
      recipientAccount: bob,
      ...overrides,
    })
  }

  it(
    "returns an offchain transfer event message and verifies matching claims",
    async () => {
      const transferRaw = await tokenService.parseAmount(transferHuman)

      const aliceBalanceBefore = await tokenService.getBalance(alice)
      const bobBalanceBefore = await tokenService.getBalance(bob)

      const transfer = await tokenService.sendToken(bob.getAddress(), transferHuman, {
        userAccount: alice,
        resolveSpendMetadata,
      })
      const result = await transfer.txPromise

      expect(result.transferEventMessage).toBeDefined()
      const message = result.transferEventMessage!
      expect(message.ciphertext.length).toBeGreaterThan(0)
      expect(message.recipient).toStrictEqual(bob.getAddress())
      expect(message.contractAddress).toStrictEqual(tokenService.tokenAddress)
      expect(message.anchorBlockTimestamp).toBeTypeOf("bigint")
      expect(message.blockNumber).toBeTypeOf("number")

      await expect(verifyClaims(message)).resolves.toBe(true)

      const aliceBalanceAfter = await tokenService.getBalance(alice)
      const bobBalanceAfter = await tokenService.getBalance(bob)

      expect(aliceBalanceAfter).toBe(aliceBalanceBefore - transferRaw)
      expect(bobBalanceAfter).toBe(bobBalanceBefore + transferRaw)
    },
    TIMEOUT,
  )

  it(
    "returns false when the message claims do not match the consumed event",
    async () => {
      const transfer = await tokenService.sendToken(bob.getAddress(), transferHuman, {
        userAccount: alice,
        resolveSpendMetadata,
      })
      const result = await transfer.txPromise
      const message = result.transferEventMessage!

      await expect(verifyClaims(message, { sender: bob.getAddress() })).resolves.toBe(false)
      await expect(verifyClaims(message, { recipient: alice.getAddress() })).resolves.toBe(false)
      await expect(verifyClaims(message, { amount: "10" })).resolves.toBe(false)
    },
    TIMEOUT,
  )

  it(
    "treats the message blockNumber as a scan hint, not a strict claim",
    async () => {
      const transfer = await tokenService.sendToken(bob.getAddress(), transferHuman, {
        userAccount: alice,
        resolveSpendMetadata,
      })
      const result = await transfer.txPromise
      const message = {
        ...result.transferEventMessage!,
        blockNumber: result.transferEventMessage!.blockNumber - 1,
      }

      await expect(
        verifyClaims(message, { blockNumber: result.transferEventMessage!.blockNumber }),
      ).resolves.toBe(true)
    },
    TIMEOUT,
  )

  it(
    "the offchain event commitment is anchored as an on-chain nullifier",
    async () => {
      const transfer = await tokenService.sendToken(bob.getAddress(), transferHuman, {
        userAccount: alice,
        resolveSpendMetadata,
      })
      const result = await transfer.txPromise
      const message = result.transferEventMessage!

      const txEffect = await node.getTxEffect(TxHash.fromString(result.txHash))
      expect(txEffect).toBeDefined()
      const nullifiers = txEffect!.data.nullifiers

      // (2) Intercept PXE's `findIndex` lookup on `txEffect.data.nullifiers` so we can read
      //     out the *exact siloed event commitment* PXE computed internally.
      //
      //     `EventService.validateAndStoreEvent` runs:
      //         const siloedEventCommitment = await siloNullifier(contractAddress, eventCommitment)
      //         const eventIndexInTx = txEffect.data.nullifiers.findIndex(
      //             n => n.equals(siloedEventCommitment),
      //         )
      //     We can't easily intercept the `siloNullifier` call across pnpm-isolated module
      //     graphs, but we control the `AztecNode` instance PXE uses (same `node` we got from
      //     setupTest). So we wrap `node.getTxEffect` to patch every returned nullifier Fr's
      //     `.equals` method with a recorder. When PXE calls `findIndex`, every comparison
      //     records the argument — which is PXE's computed siloed commitment.
      const capturedComparisons: Fr[] = []
      const originalGetTxEffect = node.getTxEffect.bind(node)
      node.getTxEffect = async (txHash: TxHash) => {
        const eff = await originalGetTxEffect(txHash)
        if (eff) {
          for (const fr of eff.data.nullifiers) {
            const originalEquals = fr.equals.bind(fr)
            fr.equals = (other: Fr) => {
              capturedComparisons.push(other)
              return originalEquals(other)
            }
          }
        }
        return eff
      }

      try {
        await expect(verifyClaims(message)).resolves.toBe(true)
      } finally {
        node.getTxEffect = originalGetTxEffect
      }

      const uniqueCaptured = Array.from(
        new Map(capturedComparisons.map((fr) => [fr.toString(), fr])).values(),
      )
      const nullifierBigInts = new Set(nullifiers.map((n) => n.toBigInt()))
      const matches = uniqueCaptured.filter((fr) => nullifierBigInts.has(fr.toBigInt()))
      expect(matches.length).toBeGreaterThanOrEqual(1)
    },
    TIMEOUT,
  )
})
