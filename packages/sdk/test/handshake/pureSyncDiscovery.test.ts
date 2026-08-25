/**
 * A recipient who has never registered the sender discovers a first-contact AssertedToken transfer
 * (note AND `Transfer` event, with the sender's tag in `meta`) by pure PXE sync. No offchain
 * message, no `registerSender`.
 *
 * This holds because the token's unconstrained delivery resolves its tag secret through the
 * wallet default — a non-interactive handshake on the standard HandshakeRegistry — which the
 * recipient's sync reads back from the registry. Requires `aztec start --local-network`.
 *
 * Two cases, and the difference between them is the point: the first recipient's PXE already
 * existed when the transfer landed, the second's did not. Only the second exercises the tagging
 * store starting empty, which is what a device restore, a reinstall, or cleared browser data
 * gives the chain-native scanner.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { AssertedTokenContract, DEFAULT_CONTRACTS } from "@obsidion/contracts"
import { ContractService, TokenService } from "../../src/index.js"
import { decodeTransferMeta } from "../../src/services/transferMeta.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import type { ObsidionAccount } from "../../src/index.js"
import { TIMEOUT } from "../utils/index.js"
import { setupAdditionalPXE } from "../utils/helper.js"
import {
  setupAssertedTokenSandbox,
  type AssertedTokenSandbox,
} from "../utils/assertedTokenOxideSandbox.js"
import { createFreshAccount, findIncomingTransfers } from "./helpers.js"

const SEND_HUMAN = "25"
const SENDER_TAG = "honk-goose"
const RESTORE_TAG = "quiet-heron"

let sandbox: AssertedTokenSandbox
let walletB: ObsidionWalletTest
let recipient: ObsidionAccount
let recipientTokenService: TokenService
let sendRaw: bigint

beforeAll(async () => {
  sandbox = await setupAssertedTokenSandbox({ initialFundHuman: "500" })
  const setupB = await setupAdditionalPXE(sandbox.node)
  walletB = setupB.wallet
  recipient = (await createFreshAccount(walletB)).account

  const instance = await sandbox.node.getContract(sandbox.tokenContract.address)
  if (!instance) throw new Error("token instance not found on node")
  const artifact = await sandbox.contractService.getArtifactForContract(DEFAULT_CONTRACTS.assertedToken)
  await walletB.pxe.registerContractClass(artifact)
  await walletB.pxe.registerContract(instance)
  recipientTokenService = await TokenService.create(
    walletB,
    recipient,
    sandbox.tokenContract.address,
    sandbox.teeSigner,
  )
  sendRaw = await sandbox.tokenService.parseAmount(SEND_HUMAN)
}, TIMEOUT * 2)

afterAll(() => {
  ContractService.resetInstance()
})

describe("pure-sync discovery of a first-contact transfer (unconstrained delivery)", () => {
  it(
    "recipient finds the note and the tagged Transfer event with no offchain hint",
    async () => {
      const sender = sandbox.accounts[0]!
      const transfer = await sandbox.tokenService.sendToken(recipient.getAddress(), SEND_HUMAN, {
        userAccount: sender,
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
        resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
        senderTag: SENDER_TAG,
        memo: "first contact",
      })
      await transfer.txPromise

      expect(await recipientTokenService.getBalance(recipient)).toBe(sendRaw)

      const events = await findIncomingTransfers(
        walletB,
        sandbox.node,
        AssertedTokenContract.events.Transfer,
        sandbox.tokenContract.address,
        recipient.getAddress(),
        sendRaw,
      )
      expect(events).toHaveLength(1)
      expect(events[0]!.from.toString()).toBe(sender.getAddress().toString())
      const meta = decodeTransferMeta((events[0] as { meta?: unknown[] }).meta as never)
      expect(meta.senderTag).toBe(SENDER_TAG)
      expect(meta.memo).toBe("first contact")
    },
    TIMEOUT,
  )

  it(
    "a PXE built after the transfer landed still finds it (device restore)",
    async () => {
      // walletB only mints the identity so the sender has an address to pay. Every assertion below
      // runs against walletC, which does not exist yet.
      const identity = await createFreshAccount(walletB)
      const sender = sandbox.accounts[0]!

      const transfer = await sandbox.tokenService.sendToken(
        identity.account.getAddress(),
        SEND_HUMAN,
        {
          userAccount: sender,
          resolveSpendMetadata: sandbox.resolveSpendMetadata,
          resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
          senderTag: RESTORE_TAG,
          memo: "restored device",
        },
      )
      await transfer.txPromise

      // The restore: an empty PXE store, the same secret key, nothing replayed into it. Its
      // tagging store starts at index 0 and the handshake is already history.
      const walletC = (await setupAdditionalPXE(sandbox.node, `pxe-restore-${Date.now()}`)).wallet
      const restored = (await createFreshAccount(walletC, identity)).account
      expect(restored.getAddress().toString()).toBe(identity.account.getAddress().toString())

      const instance = await sandbox.node.getContract(sandbox.tokenContract.address)
      if (!instance) throw new Error("token instance not found on node")
      const artifact = await sandbox.contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.assertedToken,
      )
      await walletC.pxe.registerContractClass(artifact)
      await walletC.pxe.registerContract(instance)

      const restoredTokenService = await TokenService.create(
        walletC,
        restored,
        sandbox.tokenContract.address,
        sandbox.teeSigner,
      )
      expect(await restoredTokenService.getBalance(restored)).toBe(sendRaw)

      const events = await findIncomingTransfers(
        walletC,
        sandbox.node,
        AssertedTokenContract.events.Transfer,
        sandbox.tokenContract.address,
        restored.getAddress(),
        sendRaw,
      )
      expect(events).toHaveLength(1)
      expect(events[0]!.from.toString()).toBe(sender.getAddress().toString())
      const meta = decodeTransferMeta((events[0] as { meta?: unknown[] }).meta as never)
      expect(meta.senderTag).toBe(RESTORE_TAG)
      expect(meta.memo).toBe("restored device")
    },
    TIMEOUT * 2,
  )
})
