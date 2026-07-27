/**
 * Phase-2 reclaim (v5 side) — runs in THIS tree against node-v5 (:8081), after the v4
 * frozen-notes exit released the account's underlying ERC20 to the exit recipient on L1.
 *
 * Deploys the v5 TEE portal stack bound to the SAME underlying ERC20 the v4 portal held
 * (value continuity — these are the exact tokens that left v4), re-establishes the
 * migrated account from its persisted keys, deposits the recovered balance from the exit
 * recipient's L1 wallet, claims it privately on v5, and asserts the account ends up with
 * its full pre-migration balance.
 *
 * Gated on the asserted handoff containing `exitedAmount` (written by v4-exit.test.ts).
 */
import { describe, it, expect } from "vitest"
import { existsSync, readFileSync } from "node:fs"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { EthAddress as TeeEthAddress } from "@aztec/foundation/eth-address"
import { createPublicClient, http } from "viem"
import type { Address } from "viem"
import { foundry } from "viem/chains"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import { L1_CHAIN_ID, L1_RPC_URL } from "@obsidion/core/constants"
import {
  DEFAULT_CONTRACTS,
  TokenService,
  getSponsoredFeePaymentMethod,
} from "../../src/index.js"
import { MigrationService } from "../../src/services/MigrationService.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { sendEmptyTxs } from "../../src/utils/helper.js"
import { initializePortalAndRegisterTeeForAssertedToken } from "../utils/assertedTokenOxideSandbox.js"
import {
  EXIT_RECIPIENT_ADDRESS,
  EXIT_RECIPIENT_KEY,
  MIGRATION_RELAYER_KEY,
  deployHarnessTeePortalStack,
  erc20BalanceOf,
  setupHarnessWallet,
} from "./oxideStackHarness.js"

const HANDOFF = process.env.MIGRATION_ASSERTED_HANDOFF
const handoff =
  HANDOFF && existsSync(HANDOFF) ? JSON.parse(readFileSync(HANDOFF, "utf8")) : undefined
const ENABLED = !!handoff?.exitedAmount

const STEP_TIMEOUT = 3_600_000

describe.skipIf(!ENABLED)("migration phase-2 reclaim: exited v4 balance lands on v5", () => {
  it(
    "deposits the recovered ERC20 into the v5 portal and claims it with the migrated keys",
    async () => {
      const exitedAmount = BigInt(handoff.exitedAmount)

      const { node, wallet, contractService } = await setupHarnessWallet({ proverEnabled: true })
      const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)

      // Same keys, new chain — the account carries its secret + signing key across.
      const account = await wallet.createObsidionAccount(
        Fr.fromString(handoff.secretKey),
        new EcdsaK256AlphaAuthProvider(Buffer.from(handoff.signingKey, "hex")),
      )

      const rollupVersion = BigInt((await node.getNodeInfo()).rollupVersion)
      let teeSigner = await LocalTeeSigner.random({
        l1Portal: TeeEthAddress.ZERO,
        l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
        l2Portal: AztecAddress.ZERO,
        rollupVersion,
      })

      // v5 portal bound to the SAME underlying ERC20 the v4 exit released.
      const oxideStack = await deployHarnessTeePortalStack(
        node,
        teeSigner,
        MIGRATION_RELAYER_KEY,
        handoff.testToken as Address,
      )
      expect(oxideStack.l1Deployment.testToken.toLowerCase()).toBe(
        String(handoff.testToken).toLowerCase(),
      )

      const tokenService = await TokenService.create(wallet, account, undefined, teeSigner)
      const portalEth = EthAddress.fromString(oxideStack.l1Deployment.tokenPortal)
      const tokenContract = await tokenService.deployToken(
        portalEth,
        "USD Coin",
        "USDC",
        handoff.decimals,
        { deployerAccount: account },
      )

      teeSigner = teeSigner.withPortalContext({
        l1Portal: TeeEthAddress.fromString(oxideStack.l1Deployment.tokenPortal),
        l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
        l2Portal: tokenContract.address,
        rollupVersion,
      })
      tokenService.setTeeSigner(teeSigner)

      await contractService.setContractAddress(
        DEFAULT_CONTRACTS.assertedToken,
        tokenContract.address,
      )
      const bridgeArtifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.assertedToken,
      )
      await initializePortalAndRegisterTeeForAssertedToken({
        teeSigner,
        oxideStack,
        l2BridgeAddress: tokenContract.address,
        wallet,
        relayerAccount: account,
        feePaymentMethod: sponsoredFeePaymentMethod,
        bridgeArtifact,
      })

      // Deposit the RECOVERED balance (no mint) from the exit recipient's L1 wallet.
      const publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL.LOCAL) })
      const recovered = await erc20BalanceOf(
        publicClient,
        handoff.testToken as Address,
        EXIT_RECIPIENT_ADDRESS,
      )
      expect(recovered).toBeGreaterThanOrEqual(exitedAmount)

      const migration = new MigrationService({ node, token: tokenContract.withWallet(wallet) })
      await migration.reclaimDeposit({
        recipient: account.getAddress(),
        amount: exitedAmount,
        messageSecret: Fr.random(),
        depositorKey: EXIT_RECIPIENT_KEY,
        l1RpcUrl: L1_RPC_URL.LOCAL,
        l1Chain: foundry,
        portalAddress: oxideStack.l1Deployment.tokenPortal as Address,
        erc20Address: oxideStack.l1Deployment.testToken as Address,
        advanceChain: () => sendEmptyTxs(wallet, account, 2, sponsoredFeePaymentMethod),
      })

      // Full circle: the entire pre-migration v4 value is spendable on v5 under the alpha keys —
      // the account's own total (remainder + escrow + swept-unclaimed refund, = migratedTotal)
      // PLUS the per-identity refunds (claim-erased dave, unprocessed erin), which land in the
      // same L1 pot and reclaim together.
      const balance = await tokenService.getBalance(account)
      expect(balance).toBe(exitedAmount)
      expect(balance).toBe(
        BigInt(handoff.migratedTotal) +
          BigInt(handoff.daveDeposit.amount) +
          BigInt(handoff.erinDeposit.amount),
      )
    },
    STEP_TIMEOUT,
  )
})
