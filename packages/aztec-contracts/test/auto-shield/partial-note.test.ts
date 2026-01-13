/**
 * Partial Note Test
 *
 * Tests the commitment-based shielding flow (public -> private):
 * 1. initialize_transfer_commitment (private) - creates partial note + pushes validity nullifier
 * 2. transfer_public_to_commitment (public) - checks nullifier exists + completes partial note
 *
 * Key insight: These CAN be combined in a single tx when done via contract-level enqueue,
 * because private execution runs first (pushing nullifier) and public execution runs after
 * (seeing that nullifier).
 */
import { beforeAll, describe, expect, it } from "vitest"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { TxStatus } from "@aztec/stdlib/tx"
import { loadContractArtifact, NoirCompiledContract } from "@aztec/aztec.js/abi"
import { DepositContract, TokenContract } from "../../src/artifacts/index.js"
import { setupTest, deployToken, getTokenArtifact, TIMEOUT } from "../utils/index.js"
import { shouldProfile } from "../utils/testFlags.js"
import { profile } from "../utils/profiler.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"

// pnpm test test/partial-note.test.ts

describe("Partial Note - Commitment Transfer", () => {
  let wallet: ObsidionWalletTest
  let feePaymentMethod: SponsoredFeePaymentMethod

  // Same account acts as both sender and recipient (shielding own tokens)
  let user: AccountWithSecretKey

  let tokenContract: TokenContract
  let depositContract: DepositContract

  const INITIAL_PUBLIC_BALANCE = BigInt(1000e18)
  const TRANSFER_AMOUNT = BigInt(100e18)

  beforeAll(async () => {
    const {
      wallet: _wallet,
      accounts: _accounts,
      feePaymentMethod: _feePaymentMethod,
    } = await setupTest(false)

    wallet = _wallet
    user = _accounts[0] // Single account for both sender and recipient
    feePaymentMethod = _feePaymentMethod

    // Deploy token with initial PUBLIC balance for user (we'll shield from public to private)
    const tokenResult = await deployToken(
      wallet,
      user.getAddress(),
      user.getAddress(),
      0n, // No initial private balance
      undefined,
      "TestToken",
      "TT",
      18n,
      {
        from: user.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      },
    )

    tokenContract = tokenResult.contract as TokenContract
    console.log("Token deployed at:", tokenContract.address.toString())
    // console.log(
    //   "transfer_public_to_private selector:",
    //   (await tokenContract.methods.transfer_public_to_private.selector()).toString(),
    // )

    // Mint tokens to user's PUBLIC balance
    console.log("Minting tokens to user's public balance...")
    await tokenContract
      .withWallet(wallet)
      .methods.mint_to_public(user.getAddress(), INITIAL_PUBLIC_BALANCE)
      .send({ from: user.getAddress(), fee: { paymentMethod: feePaymentMethod } })
      .wait()

    // Verify public balance
    const publicBalance = await tokenContract
      .withWallet(wallet)
      .methods.balance_of_public(user.getAddress())
      .simulate({ from: user.getAddress() })
    console.log("User public balance:", publicBalance.toString())
    expect(publicBalance).toBe(INITIAL_PUBLIC_BALANCE)

    // Deploy Deposit contract
    console.log("Deploying Deposit contract...")
    const pre_artifact = await import(
      "../../src/artifacts/target/deposit/deposit_contract-Deposit.json"
    )
    const depositArtifact = loadContractArtifact(pre_artifact as unknown as NoirCompiledContract)

    depositContract = (
      await DepositContract.deploy(wallet, depositArtifact)
        .send({
          from: user.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        })
        .wait()
    ).contract

    console.log("Deposit contract deployed at:", depositContract.address.toString())
  }, TIMEOUT)

  it(
    "should shield tokens via Deposit.shield_with_commitment (SINGLE TX for commitment flow)",
    async () => {
      const tokenArtifact = await getTokenArtifact()

      // Get contract instances
      const tokenAsUser = TokenContract.at(tokenContract.address, tokenArtifact, wallet)
      const pre_artifact = await import(
        "../../src/artifacts/target/deposit/deposit_contract-Deposit.json"
      )
      const depositArtifact = loadContractArtifact(pre_artifact as unknown as NoirCompiledContract)
      const depositAsUser = DepositContract.at(depositContract.address, depositArtifact, wallet)

      // ============================================
      // Step 1: Transfer tokens to Deposit's public balance
      // ============================================
      console.log("Transferring tokens to Deposit contract's public balance...")

      const transferTx = await tokenAsUser.methods
        .transfer_public_to_public(
          user.getAddress(), // from
          depositContract.address, // to: Deposit contract
          TRANSFER_AMOUNT, // amount
          0, // nonce
        )
        .send({ from: user.getAddress(), fee: { paymentMethod: feePaymentMethod } })
        .wait()

      console.log("Transfer tx transaction fee:", transferTx.transactionFee)
      console.log("Transfer tx status:", transferTx.status)
      expect(transferTx.status).toBe(TxStatus.SUCCESS)

      // Verify Deposit has the tokens
      const depositBalance = await tokenAsUser.methods
        .balance_of_public(depositContract.address)
        .simulate({ from: user.getAddress() })
      console.log("Deposit contract public balance:", depositBalance.toString())
      expect(depositBalance).toBe(TRANSFER_AMOUNT)

      // ============================================
      // Step 2: Call shield_with_commitment (SINGLE TX!)
      // This combines initialize_transfer_commitment + transfer_public_to_commitment
      // via contract-level enqueue - no authwit needed!
      // ============================================
      console.log("Calling Deposit.shield_with_commitment (single tx for commitment flow)...")

      const shieldMethod = depositAsUser.methods.shield_with_commitment(
        user.getAddress(), // to: user will own the private note
        TRANSFER_AMOUNT, // amount: tokens to shield
        tokenContract.address, // asset: token contract
      )

      if (shouldProfile()) {
        await profile(shieldMethod, {
          from: user.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        })
      }

      const shieldTx = await shieldMethod
        .send({ from: user.getAddress(), fee: { paymentMethod: feePaymentMethod } })
        .wait()

      console.log("Shield tx transaction fee:", shieldTx.transactionFee)
      console.log("Shield tx status:", shieldTx.status)
      expect(shieldTx.status).toBe(TxStatus.SUCCESS)

      // ============================================
      // Verify balances
      // ============================================
      // Deposit's public balance should be 0
      const depositBalanceAfter = await tokenAsUser.methods
        .balance_of_public(depositContract.address)
        .simulate({ from: user.getAddress() })
      console.log("Deposit public balance after:", depositBalanceAfter.toString())
      expect(depositBalanceAfter).toBe(0n)

      // User's public balance should have decreased by TRANSFER_AMOUNT
      const userPublicBalance = await tokenContract
        .withWallet(wallet)
        .methods.balance_of_public(user.getAddress())
        .simulate({ from: user.getAddress() })
      console.log("User public balance after:", userPublicBalance.toString())
      expect(userPublicBalance).toBe(INITIAL_PUBLIC_BALANCE - TRANSFER_AMOUNT)

      // User's private balance should increase
      const userPrivateBalance = await tokenContract
        .withWallet(wallet)
        .methods.balance_of_private(user.getAddress())
        .simulate({ from: user.getAddress() })
      console.log("User private balance:", userPrivateBalance.toString())
      expect(userPrivateBalance).toBe(TRANSFER_AMOUNT)
    },
    TIMEOUT,
  )
})
