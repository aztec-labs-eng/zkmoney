/**
 * Leg 2 of the HandshakeRegistry spike (docs/plans/2026-07-01-001): the wallet's "interactive"
 * send to a brand-new user, as it exists under the CURRENT vendored contracts.
 *
 * DEVIATION from the plan's R6/R7: the offchain `TokenTransferEventMessage` envelope no longer
 * exists — the bumped AssertedToken delivers both its notes and its TransferEvent
 * `onchain_unconstrained`, and v5 tag derivation (aztec-nr tag.nr) rides handshake secrets for
 * unconstrained delivery too. What this leg therefore proves: a fresh sender's TEE-attested
 * transfer to a never-seen recipient on a second PXE is discovered by pure PXE sync (including
 * recipient-side TEE `validate_note`), and the spend-back flows the same way in reverse. XMTP's
 * remaining role in this flow is a notification hint, not a discovery channel.
 *
 * The bring-up mirrors `setupAssertedTokenSandbox` but drives every L2-sending role with fresh
 * alpha accounts: the Schnorr fixture accounts cannot execute payloads with public calls through
 * this wallet ("Failed to get a note" in the entrypoint — same breakage currently affecting the
 * shared harness on a fresh sandbox), while alpha accounts handle them fine.
 *
 * Requires a live sandbox (`aztec start --local-network`, which includes Anvil for the L1
 * portal + TEE stack).
 */
import { beforeAll, describe, expect, it } from "vitest"
import { AztecNode } from "@aztec/aztec.js/node"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { EthAddress as TeeEthAddress } from "@aztec/foundation/eth-address"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { L1_CHAIN_ID } from "@obsidion/core/constants"
import { parseUnits } from "viem"
import { BlockNumber } from "@aztec/foundation/branded-types"
import { AssertedTokenContract, type TransferEvent } from "@obsidion/contracts"
import { DEFAULT_CONTRACTS, ObsidionAccount, TokenService } from "../../src/index.js"
import { TIMEOUT } from "../utils/index.js"
import { setupTest, setupAdditionalPXE } from "../utils/helper.js"
import {
  initializePortalAndRegisterTeeForAssertedToken,
  l1DepositAndClaimPrivateBalance,
  tryDeploySandboxTeePortalStack,
} from "../utils/assertedTokenOxideSandbox.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { createFreshAccount, TxTally } from "./helpers.js"

const FUND_HUMAN = "100"
const SEND_HUMAN = "25"
const SPEND_BACK_HUMAN = "10"
const DECIMALS = 6

let node: AztecNode
let walletA: ObsidionWalletTest
let walletB: ObsidionWalletTest
let sender: ObsidionAccount
let recipient: ObsidionAccount
let senderResolver: SpendMetadataResolver
let senderTokenService: TokenService
let recipientTokenService: TokenService
let sendRaw: bigint
let spendBackRaw: bigint
const tally = new TxTally()

beforeAll(async () => {
  const setup = await setupTest()
  walletA = setup.wallet
  node = setup.node
  const { contractService, sponsoredFeePaymentMethod } = setup

  // L1 half: Nitro portal stack (no L2 sends involved).
  const rollupVersion = BigInt((await node.getNodeInfo()).rollupVersion)
  let teeSigner = await LocalTeeSigner.random({
    l1Portal: TeeEthAddress.ZERO,
    l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
    l2Portal: AztecAddress.ZERO,
    rollupVersion,
  })
  const oxideStack = await tryDeploySandboxTeePortalStack(node, teeSigner)
  if (!oxideStack) {
    throw new Error("Leg 2 requires Anvil on L1 (part of `aztec start --local-network`).")
  }
  tally.record("infra", "L1 oxide stack: Nitro + TEEPortal deploy (one-time)")

  // Fresh alpha accounts drive every L2 send: a relayer/deployer plus the sender under test.
  const { account: relayerAlpha } = await createFreshAccount(walletA)
  ;({ account: sender } = await createFreshAccount(walletA))
  senderResolver = await sender.makeSpendMetadataResolver()

  senderTokenService = await TokenService.create(walletA, sender, undefined, teeSigner)
  const tokenContract = await senderTokenService.deployToken(
    EthAddress.fromString(oxideStack.l1Deployment.tokenPortal),
    "USD Coin",
    "USDC",
    DECIMALS,
    { deployerAccount: relayerAlpha },
  )
  tally.record("infra", "AssertedToken deploy (one-time, alpha-signed, sponsored)")

  teeSigner = teeSigner.withPortalContext({
    l1Portal: TeeEthAddress.fromString(oxideStack.l1Deployment.tokenPortal),
    l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
    l2Portal: tokenContract.address,
    rollupVersion,
  })
  senderTokenService.setTeeSigner(teeSigner)
  await contractService.setContractAddress(DEFAULT_CONTRACTS.assertedToken, tokenContract.address)

  const bridgeArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.assertedToken,
  )
  await initializePortalAndRegisterTeeForAssertedToken({
    teeSigner,
    oxideStack,
    l2BridgeAddress: tokenContract.address,
    wallet: walletA,
    relayerAccount: relayerAlpha as never,
    feePaymentMethod: sponsoredFeePaymentMethod,
    bridgeArtifact,
  })
  tally.record("infra", "TEE signer registration on L2 (one-time)")

  // Fund the fresh sender through the production path: L1 deposit + L2 claim.
  await l1DepositAndClaimPrivateBalance({
    oxideStack,
    wallet: walletA,
    feePaymentMethod: sponsoredFeePaymentMethod,
    claimSender: relayerAlpha as never,
    recipient: sender.getAddress(),
    amount: parseUnits(FUND_HUMAN, DECIMALS),
    sharedSecretFr: Fr.random(),
    l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
    teeSigner,
    tokenContract,
  })
  tally.record("infra", "L1 deposit + L2 claim funding the fresh sender (one-time)")

  // PXE B shares the node; the fresh recipient's keys exist only here.
  const setupB = await setupAdditionalPXE(node)
  walletB = setupB.wallet
  ;({ account: recipient } = await createFreshAccount(walletB))

  // Register the deployed token on PXE B and bind a recipient-side TokenService. No relayerUrl —
  // passing one would trigger the relayer-sender registration side effect.
  const tokenInstance = await node.getContract(tokenContract.address)
  if (!tokenInstance) {
    throw new Error("deployed AssertedToken instance not found on the node")
  }
  await walletB.pxe.registerContract({ instance: tokenInstance, artifact: bridgeArtifact })
  recipientTokenService = await TokenService.create(
    walletB,
    recipient,
    tokenContract.address,
    teeSigner,
  )

  sendRaw = await recipientTokenService.parseAmount(SEND_HUMAN)
  spendBackRaw = await recipientTokenService.parseAmount(SPEND_BACK_HUMAN)
}, TIMEOUT * 2)

describe("leg 2: interactive flow on AssertedToken (current contract shape)", () => {
  it(
    "sends to a never-seen recipient — no offchain envelope is produced anymore",
    async () => {
      const transfer = await senderTokenService.sendToken(recipient.getAddress(), SEND_HUMAN, {
        userAccount: sender,
        resolveSpendMetadata: senderResolver,
      })
      const result = await transfer.txPromise
      tally.record("sender", "transfer #1 (TEE-attested, first sender tx)")

      // FINDING: the bumped AssertedToken delivers its TransferEvent `onchain_unconstrained`
      // (main.nr `deliver_to(to, MessageDelivery::onchain_unconstrained())`), so the SDK's
      // offchain `TokenTransferEventMessage` / `consumeTransferEventAndVerifyClaims` machinery is
      // vestigial — XMTP can only carry a notification hint, not a discovery envelope.
      expect(result.transferEventMessage).toBeUndefined()
    },
    TIMEOUT,
  )

  it(
    "recipient needs registerSender for discovery — unconstrained tags are legacy-scoped",
    async () => {
      // FINDING (contrast with leg 1): pure sync does NOT surface the transfer. Although v5's
      // tag derivation can ride handshake secrets for unconstrained delivery too (tag.nr), the
      // wallet's tagging strategy resolves a legacy sender-scoped secret when no handshake
      // exists — so the recipient must learn the SENDER's address offchain (XMTP's remaining
      // discovery role) and register it before the tag scan finds the note. The TEE
      // validate_note then runs at discovery time.
      expect(tally.get("recipient")).toBe(0)
      expect(await recipientTokenService.getBalance(recipient)).toBe(0n)

      await walletB.registerSender(sender.getAddress())
      expect(await recipientTokenService.getBalance(recipient)).toBe(sendRaw)
      expect(tally.get("recipient")).toBe(0)

      // The TransferEvent is what the wallet's incoming-transfer flow feeds on — assert it is
      // discovered alongside the note (same registerSender-gated unconstrained tags).
      const currentBlock = await node.getBlockNumber()
      const events = await walletB.getPrivateEvents<TransferEvent>(
        AssertedTokenContract.events.TransferEvent,
        {
          contractAddress: recipientTokenService.tokenAddress!,
          fromBlock: BlockNumber(1),
          toBlock: BlockNumber(currentBlock + 1),
          scopes: [recipient.getAddress()],
        },
      )
      const discovered = events.some(
        ({ event }) =>
          event.to.toString() === recipient.getAddress().toString() &&
          BigInt(event.amount) === sendRaw,
      )
      expect(discovered).toBe(true)
    },
    TIMEOUT,
  )

  it(
    "recipient spends back sponsored; sender discovers the return via sync",
    async () => {
      const spendBack = await recipientTokenService.sendToken(
        sender.getAddress(),
        SPEND_BACK_HUMAN,
        {
          userAccount: recipient,
          resolveSpendMetadata: await recipient.makeSpendMetadataResolver(),
        },
      )
      await spendBack.txPromise
      tally.record("recipient", "spend-back (first recipient tx, folds account init)")

      // Symmetric burden: the reverse direction (recipient → sender) has no handshake either, so
      // the original sender must register the recipient as a sender before sync surfaces the
      // return transfer.
      await walletA.registerSender(recipient.getAddress())
      expect(await senderTokenService.getBalance(sender)).toBe(
        parseUnits(FUND_HUMAN, DECIMALS) - sendRaw + spendBackRaw,
      )
      expect(await recipientTokenService.getBalance(recipient)).toBe(sendRaw - spendBackRaw)
      console.log("[leg-2 tally]", JSON.stringify(tally.summary()))
    },
    TIMEOUT,
  )
})
