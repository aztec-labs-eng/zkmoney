/**
 * AutoShielder Module E2E Tests
 *
 * Tests the admin-triggered auto-shielding flow:
 * 1. User installs auto-shield for a token
 * 2. Admin executes auto-shield to convert user's public tokens to private
 *
 * Flow:
 * - Admin calls execute_auto_shield(account, token, amount)
 * - Module calls initialize_transfer_commitment (generates commitment in private)
 * - Module delegates transfer_public_to_commitment to account (public)
 * - Account receives private tokens
 */
import { beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { BaseAccount } from "@aztec/aztec.js/account"
import { DeployOptions } from "@aztec/aztec.js/contracts"
import { AztecNode } from "@aztec/aztec.js/node"
import { PXE } from "@aztec/pxe/server"
import { TxStatus } from "@aztec/stdlib/tx"

import {
  ObsidionAccount,
  ObsidionAuthenticatorInterface,
  ObsidionWalletTest,
} from "../src/obsidion/index.js"
import { ContractService, TokenContract, AutoShielderContract } from "../src/index.js"
import {
  createEcdsaK256AuthenticatorService,
  type EcdsaK256AuthenticatorService,
} from "../src/services/EcdsaK256AuthenticatorService.js"
import { AutoShielderService } from "../src/services/AutoShielderService.js"
import { EcdsaK256ModuleContract } from "../src/artifacts/index.js"
import { AUTH_TYPE } from "../src/utils/types.js"
import {
  TIMEOUT,
  setupTest,
  deployToken,
  getTokenArtifact,
  shouldProfile,
  profile,
} from "./utils/index.js"
import { deployEcdsaAuthenticatorContract, createAuthenticator } from "./account/utils.js"

// pnpm test test/auto-shield.test.ts

let feePaymentMethod: SponsoredFeePaymentMethod
let deployOption: DeployOptions
let deployer: BaseAccount

// ECDSA Authenticator Service
let ecdsaK256Service: EcdsaK256AuthenticatorService
let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
let ecdsaAuthWitnessProvider: ObsidionAuthenticatorInterface

// AutoShielder Module Service
let autoShielderService: AutoShielderService
let autoShielderContract: AutoShielderContract

// Obsidion Account (user)
let obsidionWallet: ObsidionWalletTest
let obsidionAccount: ObsidionAccount
let secretKey: Fr

// Token contract
let tokenContract: TokenContract

// Test amounts
const INITIAL_PUBLIC_BALANCE = BigInt(1000e18)
const SHIELD_AMOUNT = BigInt(100e18)

describe("E2E AutoShielder Module Tests", () => {
  beforeAll(async () => {
    // =========================================================================
    // Aztec Setup
    // =========================================================================
    const {
      node: _node,
      pxe: _pxe,
      wallet,
      accounts: _accounts,
      contractService: _contractService,
      feePaymentMethod: _feePaymentMethod,
      deployOptions: _deployOptions,
    } = await setupTest(false)

    obsidionWallet = wallet
    deployer = _accounts[0]
    feePaymentMethod = _feePaymentMethod
    deployOption = _deployOptions

    // Setup ECDSA K256 authenticator service
    ecdsaK256Service = createEcdsaK256AuthenticatorService(obsidionWallet, deployer)
    obsidionWallet.registerAuthenticatorService(AUTH_TYPE.ECDSA_K256, ecdsaK256Service)

    // Deploy ECDSA authenticator module
    console.log("Deploying ECDSA authenticator contract...")
    ecdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(
      ecdsaK256Service,
      deployOption,
    )
    console.log("ECDSA authenticator:", ecdsaAuthenticatorContract.address.toString())
  }, TIMEOUT)

  describe("Module Deployment", () => {
    it(
      "deploys AutoShielder contract with admin",
      async () => {
        console.log("Deploying AutoShielder contract...")

        // Create service
        autoShielderService = new AutoShielderService(obsidionWallet, deployer)

        // Deploy module with deployer as admin
        autoShielderContract = await autoShielderService.deployModule(
          deployer.getAddress(),
          deployOption,
        )

        console.log("AutoShielder deployed:", autoShielderContract.address.toString())
        expect(autoShielderContract.address).toBeDefined()

        // Verify admin
        const admin = await autoShielderService.getAdmin()
        console.log("AutoShielder admin:", admin.toString())
        expect(admin.toString()).toBe(deployer.getAddress().toString())
      },
      TIMEOUT,
    )
  })

  describe("Account Setup", () => {
    it(
      "creates ObsidionAccount with ECDSA authenticator",
      async () => {
        // Create authenticator
        ecdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)

        // Create account
        secretKey = Fr.random()
        obsidionAccount = await obsidionWallet.createObsidionAccount(
          secretKey,
          ecdsaAuthWitnessProvider,
        )

        console.log("Obsidion account created:", obsidionAccount.getAddress().toString())
        expect(obsidionAccount.getAddress()).toBeDefined()
      },
      TIMEOUT,
    )

    it(
      "deploys token and mints public balance to user",
      async () => {
        console.log("Deploying token contract...")

        const tokenResult = await deployToken(
          obsidionWallet,
          deployer.getAddress(),
          obsidionAccount.getAddress(),
          0n, // No initial private balance
          undefined,
          "TestToken",
          "TT",
          18n,
          deployOption,
        )

        tokenContract = tokenResult.contract as TokenContract
        console.log("Token deployed at:", tokenContract.address.toString())

        // Mint tokens to user's PUBLIC balance
        console.log("Minting tokens to user's public balance...")
        await tokenContract
          .withWallet(obsidionWallet)
          .methods.mint_to_public(obsidionAccount.getAddress(), INITIAL_PUBLIC_BALANCE)
          .send(deployOption)
          .wait()

        // Verify public balance
        const publicBalance = await tokenContract
          .withWallet(obsidionWallet)
          .methods.balance_of_public(obsidionAccount.getAddress())
          .simulate({ from: obsidionAccount.getAddress() })
        console.log("User public balance:", publicBalance.toString())
        expect(publicBalance).toBe(INITIAL_PUBLIC_BALANCE)
      },
      TIMEOUT,
    )

    it(
      "enables AutoShielder module and installs for token",
      async () => {
        console.log("Building setup payload (enable module + install for token)...")

        // Build combined setup payload
        const setupPayload = await autoShielderService.buildSetupPayload(
          obsidionAccount,
          tokenContract.address,
        )

        console.log(
          "Setup payload created:",
          setupPayload?.calls.length ?? 0,
          "calls:",
          setupPayload?.calls.map((c) => c.name),
        )
        expect(setupPayload).toBeDefined()
        expect(setupPayload!.calls.length).toBeGreaterThan(0)

        if (!setupPayload) {
          throw new Error("Setup payload is undefined")
        }

        // Send the setup transaction via the account
        const tx = await obsidionAccount.sendTxWithFee(setupPayload, feePaymentMethod)

        expect(tx.status).toBe(TxStatus.SUCCESS)
        console.log("Setup transaction hash:", tx.txHash.toString())

        // Verify auto-shield is enabled for the token
        const isEnabled = await autoShielderService.isTokenShieldEnabled(
          obsidionAccount.getAddress(),
          tokenContract.address,
        )
        console.log("Token shield enabled:", isEnabled)
        expect(isEnabled).toBe(true)
      },
      TIMEOUT,
    )
  })

  describe("Auto Shield Execution", () => {
    it(
      "admin executes auto-shield, user receives private tokens",
      async () => {
        console.log("\n=== Execute Auto Shield Test ===")
        console.log("  account:", obsidionAccount.getAddress().toString())
        console.log("  token:", tokenContract.address.toString())
        console.log("  amount:", SHIELD_AMOUNT.toString())

        // Get execute_auto_shield call
        const executePayload = await autoShielderService.getExecuteAutoShieldCall(
          obsidionAccount.getAddress(),
          tokenContract.address,
          SHIELD_AMOUNT,
        )

        console.log(
          "Execute payload calls:",
          executePayload.calls.map((c) => c.name),
        )

        // Profile if enabled
        const executeMethod = autoShielderContract
          .withWallet(obsidionWallet)
          .methods.execute_auto_shield(
            obsidionAccount.getAddress(),
            tokenContract.address,
            SHIELD_AMOUNT,
          )

        if (shouldProfile()) {
          await profile(executeMethod, deployOption)
        }

        // Send the execute transaction (admin is deployer)
        console.log("Sending execute_auto_shield transaction...")
        const tx = await executeMethod.send(deployOption).wait()

        console.log("Execute tx status:", tx.status)
        console.log("Execute tx hash:", tx.txHash.toString())
        expect(tx.status).toBe(TxStatus.SUCCESS)

        // Verify balances changed
        const tokenArtifact = await getTokenArtifact()
        const tokenAsUser = TokenContract.at(tokenContract.address, tokenArtifact, obsidionWallet)

        // User's public balance should have decreased
        const userPublicBalance = await tokenAsUser.methods
          .balance_of_public(obsidionAccount.getAddress())
          .simulate({ from: obsidionAccount.getAddress() })
        console.log("User public balance after:", userPublicBalance.toString())
        expect(userPublicBalance).toBe(INITIAL_PUBLIC_BALANCE - SHIELD_AMOUNT)

        // User's private balance should have increased
        const userPrivateBalance = await tokenAsUser.methods
          .balance_of_private(obsidionAccount.getAddress())
          .simulate({ from: obsidionAccount.getAddress() })
        console.log("User private balance after:", userPrivateBalance.toString())
        expect(userPrivateBalance).toBe(SHIELD_AMOUNT)

        console.log("=== Execute Auto Shield Test PASSED ===")
      },
      TIMEOUT,
    )

    it(
      "rejects execution from non-admin",
      async () => {
        console.log("\n=== Non-Admin Rejection Test ===")

        // Create a second account that is NOT the admin
        const nonAdminAuth = await createAuthenticator(ecdsaK256Service)
        const nonAdminSecretKey = Fr.random()
        const nonAdminAccount = await obsidionWallet.createObsidionAccount(
          nonAdminSecretKey,
          nonAdminAuth,
        )
        console.log("Non-admin account:", nonAdminAccount.getAddress().toString())

        // Try to execute auto-shield from non-admin
        const executeMethod = autoShielderContract
          .withWallet(obsidionWallet)
          .methods.execute_auto_shield(
            obsidionAccount.getAddress(),
            tokenContract.address,
            SHIELD_AMOUNT,
          )

        // Send from non-admin (should fail)
        let txFailed = false
        try {
          const tx = await executeMethod
            .send({
              from: nonAdminAccount.getAddress(),
              fee: { paymentMethod: feePaymentMethod },
            })
            .wait()
          console.log("Tx status:", tx.status)
          txFailed = tx.status !== TxStatus.SUCCESS
        } catch (error) {
          console.log("Transaction correctly rejected for non-admin")
          txFailed = true
        }

        expect(txFailed).toBe(true)
        console.log("=== Non-Admin Rejection Test PASSED ===")
      },
      TIMEOUT,
    )

    it(
      "rejects execution for disabled token",
      async () => {
        console.log("\n=== Disabled Token Rejection Test ===")

        // Create another token that the user has NOT installed
        const tokenResult = await deployToken(
          obsidionWallet,
          deployer.getAddress(),
          obsidionAccount.getAddress(),
          0n,
          undefined,
          "DisabledToken",
          "DT",
          18n,
          deployOption,
        )
        const disabledToken = tokenResult.contract as TokenContract
        console.log("Disabled token deployed:", disabledToken.address.toString())

        // Mint some public balance
        await disabledToken
          .withWallet(obsidionWallet)
          .methods.mint_to_public(obsidionAccount.getAddress(), INITIAL_PUBLIC_BALANCE)
          .send(deployOption)
          .wait()

        // Try to execute auto-shield for the disabled token (not installed)
        const executeMethod = autoShielderContract
          .withWallet(obsidionWallet)
          .methods.execute_auto_shield(
            obsidionAccount.getAddress(),
            disabledToken.address,
            SHIELD_AMOUNT,
          )

        // Should fail because token shield is not enabled
        let txFailed = false
        try {
          const tx = await executeMethod.send(deployOption).wait()
          console.log("Tx status:", tx.status)
          txFailed = tx.status !== TxStatus.SUCCESS
        } catch (error) {
          console.log("Transaction correctly rejected for disabled token")
          txFailed = true
        }

        expect(txFailed).toBe(true)
        console.log("=== Disabled Token Rejection Test PASSED ===")
      },
      TIMEOUT,
    )
  })

  describe("Module Management", () => {
    it(
      "user can uninstall auto-shield for token",
      async () => {
        console.log("\n=== Uninstall Test ===")

        // Compute the key for uninstall
        const key = await autoShielderService.computeKey(
          obsidionAccount.getAddress(),
          tokenContract.address,
        )
        console.log("Uninstall key:", key.toString())

        // Get uninstall call
        const uninstallPayload = await autoShielderService.getUninstallCall(key)

        // Send the uninstall transaction via the account
        const tx = await obsidionAccount.sendTxWithFee(uninstallPayload, feePaymentMethod)

        expect(tx.status).toBe(TxStatus.SUCCESS)
        console.log("Uninstall tx hash:", tx.txHash.toString())

        // Verify auto-shield is now disabled
        const isEnabled = await autoShielderService.isTokenShieldEnabled(
          obsidionAccount.getAddress(),
          tokenContract.address,
        )
        console.log("Token shield enabled after uninstall:", isEnabled)
        expect(isEnabled).toBe(false)

        console.log("=== Uninstall Test PASSED ===")
      },
      TIMEOUT,
    )

    it(
      "rejects execution after uninstall",
      async () => {
        console.log("\n=== Post-Uninstall Rejection Test ===")

        // Try to execute auto-shield after uninstall
        const executeMethod = autoShielderContract
          .withWallet(obsidionWallet)
          .methods.execute_auto_shield(
            obsidionAccount.getAddress(),
            tokenContract.address,
            SHIELD_AMOUNT,
          )

        // Should fail because token shield was uninstalled
        let txFailed = false
        try {
          const tx = await executeMethod.send(deployOption).wait()
          console.log("Tx status:", tx.status)
          txFailed = tx.status !== TxStatus.SUCCESS
        } catch (error) {
          console.log("Transaction correctly rejected after uninstall")
          txFailed = true
        }

        expect(txFailed).toBe(true)
        console.log("=== Post-Uninstall Rejection Test PASSED ===")
      },
      TIMEOUT,
    )

    it(
      "user can re-install auto-shield for token",
      async () => {
        console.log("\n=== Re-Install Test ===")

        // Get install call
        const installPayload = await autoShielderService.getInstallCall(tokenContract.address)

        // Send the install transaction via the account
        const tx = await obsidionAccount.sendTxWithFee(installPayload, feePaymentMethod)

        expect(tx.status).toBe(TxStatus.SUCCESS)
        console.log("Re-install tx hash:", tx.txHash.toString())

        // Verify auto-shield is now enabled again
        const isEnabled = await autoShielderService.isTokenShieldEnabled(
          obsidionAccount.getAddress(),
          tokenContract.address,
        )
        console.log("Token shield enabled after re-install:", isEnabled)
        expect(isEnabled).toBe(true)

        console.log("=== Re-Install Test PASSED ===")
      },
      TIMEOUT,
    )
  })
})
