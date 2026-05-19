import { beforeAll, describe, expect, it } from "vitest"
import type { BaseAccount } from "@aztec/aztec.js/account"
import type { AztecNode } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"
import { deployTestToken, setupTest, TIMEOUT } from "../utils"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { TokenService, type TokenTransferEventMessage } from "../../src/index.js"

describe("TokenService transfer events", () => {
  let wallet: ObsidionWalletTest
  let node: AztecNode
  let alice: BaseAccount
  let bob: BaseAccount
  let aliceTokenService: TokenService
  let bobTokenService: TokenService

  const initialBalance = 100n
  const transferAmount = 25n

  beforeAll(async () => {
    const setup = await setupTest(false)
    wallet = setup.wallet
    node = setup.node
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

    aliceTokenService = await TokenService.create(wallet, alice, "USDC", token.contract.address)
    bobTokenService = await TokenService.create(wallet, bob, "USDC", token.contract.address)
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
      expect(message.ciphertext).toHaveLength(15)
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
    },
    TIMEOUT,
  )

  it(
    "treats the message blockNumber as a scan hint, not a strict claim",
    async () => {
      const transfer = await aliceTokenService.sendToken(
        bob.getAddress(),
        transferAmount.toString(),
        { userAccount: alice },
      )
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
      const transfer = await aliceTokenService.sendToken(
        bob.getAddress(),
        transferAmount.toString(),
        { userAccount: alice },
      )
      const result = await transfer.txPromise
      const message = result.transferEventMessage!

      // (1) Independently fetch the on-chain effects for this tx.
      const txEffect = await node.getTxEffect(TxHash.fromString(result.txHash))
      expect(txEffect).toBeDefined()
      const nullifiers = txEffect!.data.nullifiers
      console.log(`tx ${result.txHash} nullifiers (${nullifiers.length}):`)
      nullifiers.forEach((n, i) => console.log(`  [${i}] ${n.toString()}`))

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

      // PXE may run `findIndex` against this tx's nullifiers more than once (sync can
      // re-process the inbox during the simulate call). Dedup the captured arguments —
      // each unique value is a candidate "siloed nullifier-tree leaf PXE was looking for".
      const uniqueCaptured = Array.from(
        new Map(capturedComparisons.map((fr) => [fr.toString(), fr])).values(),
      )
      console.log(
        `PXE compared ${capturedComparisons.length} time(s), ${uniqueCaptured.length} unique value(s):`,
      )
      uniqueCaptured.forEach((fr) => console.log(`  ${fr.toString()}`))

      // (3) Pass B finale: at least one of PXE's computed siloed commitments must match an
      //     on-chain nullifier from step (1) — that's the slot the TransferEvent commitment
      //     was pushed into by `emit_event_in_private` before the offchain delivery ran.
      //     Use toBigInt() to dodge any leftover patched-equals on the captured Fr (the
      //     originals are unpatched since we restored getTxEffect).
      const nullifierBigInts = new Set(nullifiers.map((n) => n.toBigInt()))
      const matches = uniqueCaptured.filter((fr) => nullifierBigInts.has(fr.toBigInt()))
      matches.forEach((fr) => {
        const slot = nullifiers.findIndex((n) => n.toBigInt() === fr.toBigInt())
        console.log(`MATCH → nullifier slot [${slot}] = ${fr.toString()}`)
      })
      expect(matches.length).toBeGreaterThanOrEqual(1)
    },
    TIMEOUT,
  )
})
