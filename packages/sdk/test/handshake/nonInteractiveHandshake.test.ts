/**
 * Leg 1 of the HandshakeRegistry spike (docs/plans/2026-07-01-001): non-interactive send to a
 * brand-new user.
 *
 * Fresh sender on PXE A transfers a constrained-delivery token (→ HandshakeRegistry) to a fresh
 * recipient whose keys exist only on PXE B. The recipient discovers the note via pure PXE sync —
 * no recipient transaction, no offchain message, no registerSender — then spends back in their
 * first (sponsored) transaction.
 *
 * DEVIATION from the plan's R3: this leg runs on the upstream v5 `Token` (also
 * `onchain_constrained` delivery) instead of `wonderland_token`. Wonderland's packed public
 * bytecode (54296 bytes) cannot be published on a default sandbox — the class-publication tx
 * needs 56480 DA gas against a 55882 admission limit — and unpublished private-only usage is
 * rejected at initialization ("Contract ... is not deployed"). The protocol behavior under test
 * (handshake bootstrap + tag-based discovery) is identical; the deploy ceiling is recorded as an
 * evaluation finding in its own right.
 *
 * Requires a live sandbox: `aztec start --local-network`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Contract } from "@aztec/aztec.js/contracts"
import { AztecNode } from "@aztec/aztec.js/node"
import { TokenContract, TokenContractArtifact } from "@aztec/noir-contracts.js/Token"
import { TIMEOUT } from "../utils/index.js"
import { setupTest, setupAdditionalPXE } from "../utils/helper.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { ContractService, ObsidionAccount } from "../../src/index.js"
import { createFreshAccount, ensureHandshakeRegistryPublished, TxTally } from "./helpers.js"

const MINT = 100n * 10n ** 18n
const SEND_1 = 10n * 10n ** 18n
const SPEND_BACK = 4n * 10n ** 18n
const SEND_2 = 5n * 10n ** 18n

let node: AztecNode
let walletA: ObsidionWalletTest
let walletB: ObsidionWalletTest
let funder: ObsidionAccount
let sender: ObsidionAccount
let recipient: ObsidionAccount
let tokenA: TokenContract
let tokenB: TokenContract
const tally = new TxTally()

async function privateBalance(token: TokenContract, owner: { toString(): string }) {
  const res: any = await token.methods
    .balance_of_private(owner as any)
    .simulate({ from: owner as any })
  return BigInt(res?.result ?? res)
}

beforeAll(async () => {
  const setup = await setupTest()
  node = setup.node
  walletA = setup.wallet

  // A fresh alpha "funder" account deploys the token and mints — all sponsored. (The Schnorr
  // fixture accounts cannot drive the upstream Token's PUBLIC initializer through this wallet:
  // the entrypoint simulation dies with "Failed to get a note"; alpha accounts handle it fine.)
  ;({ account: funder } = await createFreshAccount(walletA))
  const deployment = Contract.deploy(
    walletA,
    TokenContractArtifact,
    [funder.getAddress(), "Spike Token", "SPK", 18n],
    "constructor",
  )
  const deployResult = await deployment.send({ from: funder.getAddress() } as any)
  tokenA = deployResult.contract as TokenContract
  const tokenInstance = await deployment.getInstance()
  tally.record("infra", "token deploy (one-time setup, funder-signed, sponsored)")

  // Fresh sender lives on PXE A; the funder mints to it. The mint is itself a
  // constrained-delivery note (funder → sender), delivered in-PXE.
  ;({ account: sender } = await createFreshAccount(walletA))

  await tokenA.methods
    .mint_to_private(sender.getAddress(), MINT)
    .send({ from: funder.getAddress() } as any)
  tally.record("infra", "mint to fresh sender (one-time setup, funder-signed, sponsored)")

  // One-time infrastructure: publish the HandshakeRegistry class + standard instance on-chain.
  await ensureHandshakeRegistryPublished(walletA, funder.getAddress())
  tally.record("infra", "HandshakeRegistry publish (one-time, idempotent)")

  // PXE B shares the node; the fresh recipient's keys exist only here.
  const setupB = await setupAdditionalPXE(node)
  walletB = setupB.wallet
  ;({ account: recipient } = await createFreshAccount(walletB))

  // Registry + token registered on PXE B (registration is local PXE state, not a transaction).
  await ensureHandshakeRegistryPublished(walletB, setupB.accounts[0]!.getAddress())
  await walletB.pxe.registerContract({ instance: tokenInstance, artifact: TokenContractArtifact })
  tokenB = TokenContract.at(tokenA.address, walletB)
}, TIMEOUT)

// createFreshAccount re-points the global ContractService singleton (see helpers.ts); reset it so
// nothing leaks into later files in the shared vitest worker (alpha_account.test.ts pattern).
afterAll(() => {
  ContractService.resetInstance()
})

describe("leg 1: non-interactive handshake via constrained delivery", () => {
  it(
    "delivers a first-contact transfer that PXE B discovers via pure sync",
    async () => {
      // Sender's FIRST transaction: account init (entrypoint_setup) + transfer + handshake
      // bootstrap all fold into this single sponsored tx.
      await tokenA.methods
        .transfer_in_private(sender.getAddress(), recipient.getAddress(), SEND_1, 0)
        .send({ from: sender.getAddress() })
      tally.record("sender", "transfer #1 (bootstraps handshake, first sender tx)")

      // Discovery: the balance read syncs PXE B first (wallet wraps utility calls in syncPXE).
      // The recipient has sent no tx and received no offchain message — addresses only.
      expect(tally.get("recipient")).toBe(0)
      const balance = await privateBalance(tokenB, recipient.getAddress())
      expect(balance).toBe(SEND_1)
    },
    TIMEOUT,
  )

  it(
    "lets the recipient spend back in their first sponsored transaction",
    async () => {
      await tokenB.methods
        .transfer_in_private(recipient.getAddress(), sender.getAddress(), SPEND_BACK, 0)
        .send({ from: recipient.getAddress() })
      tally.record("recipient", "spend-back (first recipient tx, folds account init)")

      expect(await privateBalance(tokenB, recipient.getAddress())).toBe(SEND_1 - SPEND_BACK)
      expect(await privateBalance(tokenA, sender.getAddress())).toBe(MINT - SEND_1 + SPEND_BACK)
    },
    TIMEOUT,
  )

  it(
    "reuses the established handshake for a second transfer with no extra setup",
    async () => {
      await tokenA.methods
        .transfer_in_private(sender.getAddress(), recipient.getAddress(), SEND_2, 0)
        .send({ from: sender.getAddress() })
      tally.record("sender", "transfer #2 (reuses handshake)")

      expect(await privateBalance(tokenB, recipient.getAddress())).toBe(
        SEND_1 - SPEND_BACK + SEND_2,
      )

      // CI-backed tally: the evaluation doc's tx-count table cites these exact numbers.
      expect(tally.summary()).toEqual({ infra: 3, sender: 2, recipient: 1 })
      console.log("[leg-1 tally]", JSON.stringify(tally.summary()))
    },
    TIMEOUT,
  )
})
