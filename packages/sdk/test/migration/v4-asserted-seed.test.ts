/**
 * Phase-2 seed — runs in the v4-pinned worktree (copied there with `oxideStackHarness.ts`
 * by `run-migration-tests.sh`), against the harness's node-v4 (:8080).
 *
 * Gives the migration alpha account a PORTAL-BACKED balance: deploys the local TEE portal
 * stack (LocalTeeSigner + self-issued Nitro attestation — no enclave) on the harness anvil,
 * deploys AssertedToken on v4, funds the account via a real L1 deposit → L2 claim, and
 * sends a couple of asserted transfers. Persists everything the post-cutover exit needs:
 * account secrets, the TEE secp key (LocalTeeSigner is reconstructable from it), portal +
 * ERC20 + L2 token addresses, and the PXE data directory (the exit reuses the same store
 * so the notes don't depend on re-sync discovery).
 *
 * Gated on MIGRATION_ASSERTED_SEED=1.
 */
import { describe, it, expect } from "vitest"
import { mkdirSync, writeFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { dirname } from "node:path"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { getSponsoredFeePaymentMethod } from "../../src/index.js"
import { DEFAULT_CONTRACTS, TokenService } from "../../src/index.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { EthAddress as TeeEthAddress } from "@aztec/foundation/eth-address"
import { Buffer32 } from "@aztec/foundation/buffer"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import { L1_CHAIN_ID } from "@obsidion/core/constants"
import {
  initializePortalAndRegisterTeeForAssertedToken,
  l1DepositAndClaimPrivateBalance,
} from "../utils/assertedTokenOxideSandbox.js"
import {
  MIGRATION_RELAYER_KEY,
  deployHarnessTeePortalStack,
  setupHarnessWallet,
} from "./oxideStackHarness.js"

const HANDOFF = process.env.MIGRATION_ASSERTED_HANDOFF
const PXE_DIR = process.env.MIGRATION_PXE_DIR
const ENABLED = process.env.MIGRATION_ASSERTED_SEED === "1" && !!HANDOFF && !!PXE_DIR

const SEED_TIMEOUT = 3_600_000

const FUND_AMOUNT = 1_000_000n // 1 USDC at 6 decimals
const TRANSFER_HUMAN = "0.1"
const NUM_TRANSFERS = 2
const DECIMALS = 6

describe.skipIf(!ENABLED)("migration phase-2 seed: asserted balance on v4", () => {
  it(
    "funds the alpha account with portal-backed AssertedToken and transfers",
    async () => {
      const { node, wallet, contractService } = await setupHarnessWallet({
        proverEnabled: true,
        dataDirectory: PXE_DIR,
      })
      const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)

      // Migration account + a recipient for the transfers (receive-only: no deploy needed).
      const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
      const authProvider = new EcdsaK256AlphaAuthProvider(signingKey)
      const secretKey = Fr.random()
      const account = await wallet.createObsidionAccount(secretKey, authProvider)
      const recipient = await wallet.createObsidionAccount(
        Fr.random(),
        new EcdsaK256AlphaAuthProvider(new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()),
      )

      // TEE signer whose secp key WE own, so the post-cutover exit can reconstruct it.
      const teeSecretKey = Buffer32.fromBuffer(randomBytes(32))
      const rollupVersion = BigInt((await node.getNodeInfo()).rollupVersion)
      let teeSigner = new LocalTeeSigner(teeSecretKey, {
        l1Portal: TeeEthAddress.ZERO,
        l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
        l2Bridge: AztecAddress.ZERO,
        rollupVersion,
      })

      const oxideStack = await deployHarnessTeePortalStack(node, teeSigner, MIGRATION_RELAYER_KEY)

      const tokenService = await TokenService.create(wallet, account, undefined, teeSigner)
      const portalEth = EthAddress.fromString(oxideStack.l1Deployment.tokenPortal)
      const tokenContract = await tokenService.deployToken(portalEth, "USD Coin", "USDC", DECIMALS, {
        deployerAccount: account,
      })

      teeSigner = teeSigner.withBridgeContext({
        l1Portal: TeeEthAddress.fromString(oxideStack.l1Deployment.tokenPortal),
        l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
        l2Bridge: tokenContract.address,
        rollupVersion,
      })
      tokenService.setTeeSigner(teeSigner)

      await contractService.setContractAddress(DEFAULT_CONTRACTS.assertedToken, tokenContract.address)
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

      // Real L1 deposit → L2 claim into the migration account.
      const bridgeSharedSecret = Fr.random()
      await l1DepositAndClaimPrivateBalance({
        oxideStack,
        wallet,
        feePaymentMethod: sponsoredFeePaymentMethod,
        claimSender: account,
        recipient: account.getAddress(),
        amount: FUND_AMOUNT,
        sharedSecretFr: bridgeSharedSecret,
        l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
        teeSigner,
        tokenContract,
      })

      // A few asserted transfers — the "sent transactions on v4" with the real token.
      const resolveSpendMetadata = await account.makeSpendMetadataResolver()
      const txHashes: string[] = []
      for (let i = 0; i < NUM_TRANSFERS; i++) {
        const result = await tokenService.sendToken(recipient.getAddress(), TRANSFER_HUMAN, {
          userAccount: account,
          resolveSpendMetadata,
        })
        const receipt: any = await result.txPromise
        const txHash = receipt?.txHash ?? receipt?.receipt?.txHash
        if (txHash) txHashes.push(String(txHash))
      }
      expect(txHashes.length).toBe(NUM_TRANSFERS)

      const balance = await tokenService.getBalance(account)
      const transferredOut =
        BigInt(NUM_TRANSFERS) * BigInt(Number(TRANSFER_HUMAN) * 10 ** DECIMALS)
      expect(balance).toBe(FUND_AMOUNT - transferredOut)

      const l2BlockHeight = await node.getBlockNumber()

      mkdirSync(dirname(HANDOFF!), { recursive: true })
      writeFileSync(
        HANDOFF!,
        JSON.stringify(
          {
            nodeUrl: process.env.AZTEC_NODE_URL ?? "http://localhost:8080",
            secretKey: secretKey.toString(),
            signingKey: signingKey.toString("hex"),
            accountAddress: account.getAddress().toString(),
            teeSecretKey: teeSecretKey.toString(),
            rollupVersion: rollupVersion.toString(),
            tokenPortal: oxideStack.l1Deployment.tokenPortal,
            testToken: oxideStack.l1Deployment.testToken,
            tokenL2: tokenContract.address.toString(),
            pxeDataDirectory: PXE_DIR,
            decimals: DECIMALS,
            remainingBalance: balance.toString(),
            txHashes,
            l2BlockHeight,
          },
          null,
          2,
        ),
      )
    },
    SEED_TIMEOUT,
  )
})
