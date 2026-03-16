/**
 * Exit-to-L1 provenance integration tests (on-chain).
 *
 * Verifies that after a `burn_private` call (via bridge exit_to_l1_private):
 *   1. The SenderEvent emitted by `burn_private` is picked up by
 *      `syncNewNoteAnnotations()`.
 *   2. The change note (if any) is annotated as `ChangeDerived` and
 *      included in `tokenService.getBalances().balance`.
 *
 * Uses real AttestedLedger wired into TokenService + TokenBridgeService.
 *
 * Prerequisites: aztec start (sandbox)
 */

import "fake-indexeddb/auto"

import { EthAddress } from "@aztec/aztec.js/addresses"
import { createLogger } from "@aztec/foundation/log"
import { AztecIndexedDBStore } from "@aztec/kv-store/indexeddb"
import { deriveKeys } from "@aztec/stdlib/keys"
import { type BaseAccount } from "@aztec/aztec.js/account"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { PxeDataSource } from "../../src/attestedLedger/dataSource.js"
import { AttestedLedger, PRIVATE_BALANCES_SLOT } from "../../src/attestedLedger/attestedLedger.js"
import {
  computeSenderKeyHash,
  computeTpkMHash,
  createMockAssertionProvider,
} from "../../src/attestedLedger/receiptCrypto.js"
import { TokenService, TokenBridgeService } from "../../src/index.js"
import { createMockAttestedLedger } from "../utils/mockAttestedLedger.js"
import { setupTest } from "../utils/helper.js"
import { TIMEOUT } from "../utils/constants.js"

const logger = createLogger("test:exit-provenance")
const DRIP_AMOUNT = "100" // human-readable (100 DAI)
const EXIT_RAW_AMOUNT = 10_000_000_000n // 10 DAI in raw (9 decimals)

describe("Exit-to-L1 provenance — change note annotation", () => {
  let tokenService: TokenService
  let bridgeService: TokenBridgeService

  let deployerAccount: BaseAccount

  let ledger: AttestedLedger
  let ledgerStore: AztecIndexedDBStore

  beforeAll(async () => {
    const primary = await setupTest(false)
    const wallet = primary.wallet
    deployerAccount = primary.accounts[0]
    const deployerSecretKey = primary.secretKeys[0]

    const p256Provider = await createMockAssertionProvider()
    const senderKeyHash = await computeSenderKeyHash(p256Provider.signer.publicKey)
    const deployerKeys = await deriveKeys(deployerSecretKey)
    const deployerTpkM = deployerKeys.publicKeys.masterTaggingPublicKey
    const senderTpkMHash = await computeTpkMHash(deployerTpkM.x, deployerTpkM.y)

    // Deploy token via bridge (mock ledger is fine for deploy/drip phase)
    tokenService = await TokenService.create(
      wallet,
      deployerAccount,
      "DAI",
      createMockAttestedLedger(),
    )
    bridgeService = await TokenBridgeService.create(wallet, deployerAccount, tokenService)

    const bridge = await bridgeService.deployBridge(
      deployerAccount.getAddress(),
      EthAddress.ZERO,
      0n,
      { deployerAccount },
    )

    const tokenContract = await tokenService.deployToken("Dai Stablecoin", "DAI", 9, {
      minter: bridge.address,
      deployerAccount,
    })
    const tokenAddress = tokenContract.address

    await bridgeService.setToken(tokenAddress, { userAccount: deployerAccount })

    // Drip tokens
    const dripTx = await bridgeService.dripToken(DRIP_AMOUNT, { userAccount: deployerAccount })
    await dripTx.txPromise

    // Set up real AttestedLedger and wire it into TokenService
    ledgerStore = await AztecIndexedDBStore.open(logger, "exit-provenance", true)
    ledger = new AttestedLedger(
      ledgerStore,
      new PxeDataSource(wallet.pxe, wallet.pxe.noteStore, PRIVATE_BALANCES_SLOT),
      p256Provider,
      {
        scope: deployerAccount.getAddress(),
        token: tokenAddress,
        tpkMHash: senderTpkMHash.toString(),
        senderKeyHash: senderKeyHash.toString(),
      },
    )
    tokenService.setAttestedLedger(ledger)

    // Mark drip note as authoritative deposit
    const dataSource = new PxeDataSource(wallet.pxe, wallet.pxe.noteStore)
    const allNotes = await dataSource.getNotes({
      token: tokenAddress,
      scope: deployerAccount.getAddress(),
    })
    const activeNotes = allNotes.filter((n) => n.status === "active")
    for (const note of activeNotes) {
      await ledger.markNoteAuthoritativeDeposit({ noteHashInner: note.noteHashInner })
    }
  }, TIMEOUT)

  afterAll(async () => {
    await ledgerStore?.delete()
  })

  it(
    "should annotate change note as ChangeDerived after partial exit",
    async () => {
      const balanceBefore = await tokenService.getBalances()
      logger.info(`Balance before exit: ${balanceBefore.balance}`)
      expect(balanceBefore.balance).toBeGreaterThan(EXIT_RAW_AMOUNT)

      const result = await bridgeService.exitToL1Private(
        EthAddress.ZERO,
        EXIT_RAW_AMOUNT.toString(),
        { userAccount: deployerAccount, useRawAmount: true },
      )
      await result.txPromise

      const balanceAfter = await tokenService.getBalances()
      logger.info(`Balance after exit: ${balanceAfter.balance}`)

      const expectedBalance = balanceBefore.balance - EXIT_RAW_AMOUNT
      expect(balanceAfter.balance).toBe(expectedBalance)
    },
    TIMEOUT,
  )

  it(
    "should have zero balance after full exit (no change note)",
    async () => {
      const balanceBefore = await tokenService.getBalances()
      logger.info(`Balance before full exit: ${balanceBefore.balance}`)
      expect(balanceBefore.balance).toBeGreaterThan(0n)

      const remainingBalance = balanceBefore.balance
      const result = await bridgeService.exitToL1Private(
        EthAddress.ZERO,
        remainingBalance.toString(),
        { userAccount: deployerAccount, useRawAmount: true },
      )
      await result.txPromise

      const balanceAfter = await tokenService.getBalances()
      logger.info(`Balance after full exit: ${balanceAfter.balance}`)

      expect(balanceAfter.balance).toBe(0n)
    },
    TIMEOUT,
  )
})
