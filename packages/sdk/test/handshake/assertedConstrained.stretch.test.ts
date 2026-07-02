/**
 * Stretch unit of the HandshakeRegistry spike (docs/plans/2026-07-01-001, R8): does AssertedToken
 * behave like leg 1 when its note delivery is flipped to `onchain_constrained`?
 *
 * SKIPPED by default — requires a locally modified oxide contract. To run:
 *
 *   1. Flip `vendor/oxide/noir-projects/asserted_token_contract/src/delivery.nr`
 *      `MessageDelivery::onchain_unconstrained()` → `MessageDelivery::onchain_constrained()`
 *   2. `./scripts/build_contracts.sh -contract asserted_token_contract`
 *   3. `cd packages/contracts && pnpm build`
 *   4. `cd packages/sdk && RUN_STRETCH=1 pnpm vitest run test/handshake/assertedConstrained.stretch.test.ts`
 *   5. Revert the oxide edit and the regenerated artifacts (nothing lands).
 *
 * Pass = the fresh recipient on PXE B discovers the TEE-attested transfer via pure sync (no
 * registerSender, no offchain message) — leg 1 semantics on the production token. A discovery
 * failure here is a *result* to record in the evaluation, not a bug to debug.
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
import { DEFAULT_CONTRACTS, ObsidionAccount, TokenService } from "../../src/index.js"
import { TIMEOUT } from "../utils/index.js"
import { setupTest, setupAdditionalPXE } from "../utils/helper.js"
import {
  initializePortalAndRegisterTeeForAssertedToken,
  l1DepositAndClaimPrivateBalance,
  tryDeploySandboxTeePortalStack,
} from "../utils/assertedTokenOxideSandbox.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { createFreshAccount, ensureHandshakeRegistryPublished } from "./helpers.js"

const FUND_HUMAN = "100"
const SEND_HUMAN = "25"
const DECIMALS = 6

const runStretch = process.env.RUN_STRETCH === "1"

let node: AztecNode
let walletA: ObsidionWalletTest
let walletB: ObsidionWalletTest
let sender: ObsidionAccount
let recipient: ObsidionAccount
let senderResolver: SpendMetadataResolver
let senderTokenService: TokenService
let recipientTokenService: TokenService
let sendRaw: bigint

describe.skipIf(!runStretch)("stretch: AssertedToken with onchain_constrained delivery", () => {
  beforeAll(async () => {
    const setup = await setupTest()
    walletA = setup.wallet
    node = setup.node
    const { contractService, sponsoredFeePaymentMethod } = setup

    const rollupVersion = BigInt((await node.getNodeInfo()).rollupVersion)
    let teeSigner = await LocalTeeSigner.random({
      l1Portal: TeeEthAddress.ZERO,
      l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
      l2Portal: AztecAddress.ZERO,
      rollupVersion,
    })
    const oxideStack = await tryDeploySandboxTeePortalStack(node, teeSigner)
    if (!oxideStack) {
      throw new Error("Stretch requires Anvil on L1 (part of `aztec start --local-network`).")
    }

    const { account: relayerAlpha } = await createFreshAccount(walletA)
    ;({ account: sender } = await createFreshAccount(walletA))
    senderResolver = await sender.makeSpendMetadataResolver()

    // Constrained delivery routes through the HandshakeRegistry — publish it (idempotent, also
    // needed by the claim below once the flip is active).
    await ensureHandshakeRegistryPublished(walletA, relayerAlpha.getAddress())

    senderTokenService = await TokenService.create(walletA, sender, undefined, teeSigner)
    const tokenContract = await senderTokenService.deployToken(
      EthAddress.fromString(oxideStack.l1Deployment.tokenPortal),
      "USD Coin",
      "USDC",
      DECIMALS,
      { deployerAccount: relayerAlpha },
    )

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

    const setupB = await setupAdditionalPXE(node)
    walletB = setupB.wallet
    ;({ account: recipient } = await createFreshAccount(walletB))
    await ensureHandshakeRegistryPublished(walletB, setupB.accounts[0]!.getAddress())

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
  }, TIMEOUT * 2)

  it(
    "fresh recipient discovers the constrained TEE-attested transfer via pure sync",
    async () => {
      const transfer = await senderTokenService.sendToken(recipient.getAddress(), SEND_HUMAN, {
        userAccount: sender,
        resolveSpendMetadata: senderResolver,
      })
      await transfer.txPromise

      // Leg-1 semantics on the production token: no registerSender, no offchain message —
      // the handshake bootstrapped inside the sender's tx is all discovery needs. TEE
      // validate_note runs at discovery time (proven to work under sync in leg 2).
      expect(await recipientTokenService.getBalance(recipient)).toBe(sendRaw)
    },
    TIMEOUT,
  )
})
