/**
 * Alpha Account + PaylinkEmail Deposit test.
 *
 * Replicates the exact mobile wallet flow:
 *   - ObsidionAccountAlphaTest (K256) as sender
 *   - ObsidionToken (USDC) as the token
 *   - PaylinkEmail.deposit as the deposit method (with authwit)
 *
 * This isolates whether the PaylinkEmail deposit + alpha account authwit
 * interaction works in Node.js (WASM ACVM) vs failing on mobile (native JSI ACVM).
 *
 * Run:
 *   pnpm test test/alpha_account/alpha_paylink_deposit.test.ts
 */

import { beforeAll, afterAll, it, describe, expect } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { BaseAccount } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"
import { poseidon2Hash } from "@zkpassport/poseidon2"

import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { ContractService, DEFAULT_CONTRACTS, TokenService, TokenContract } from "../../src/index.js"
import { PaylinkService } from "../../src/services/PaylinkService.js"
import { patchAndCompilePaylinkEmailZk } from "../utils/patchPaylinkEmailZk.js"
import { TIMEOUT, deployTestToken } from "../utils/index.js"
import {
  setupTest,
  setupJwtMocking,
  restoreFetch,
  createJwtPayload,
  GOOGLE_CLIENT_ID,
  DEFAULT_ACCOUNT_INDEX,
} from "../utils/index.js"
import { EmailRegistryServer } from "../../../backend/email-registry/src/services/EmailRegistryServer.js"
import { PublicKeyRegistry } from "../../src/email/index.js"

// Skipped during the v4.3.0-nightly bump: PaylinkEmail depends on email_registry,
// whose noir_base64 / sha256 / bignum transitive deps are stuck on u1-era APIs.
// See bump-4.3.0.md for the dep chain and fix plan.
describe.skip("Alpha Account + PaylinkEmail deposit", () => {
  let wallet: ObsidionWalletTest
  let deployerAccount: BaseAccount
  let contractService: ContractService
  let alphaAccount: ObsidionAccount
  let tokenContract: TokenContract
  let tokenService: TokenService
  let paylinkService: PaylinkService
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let token: AztecAddress
  let emailRegistryAddress: AztecAddress
  let restorePatch: (() => void) | undefined

  beforeAll(async () => {
    // 1. Setup test environment with alpha account support
    const {
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      sponsoredFeePaymentMethod: _sponsoredFeePaymentMethod,
    } = await setupTest(false)

    wallet = _wallet
    deployerAccount = _accounts[DEFAULT_ACCOUNT_INDEX]
    contractService = _contractService
    sponsoredFeePaymentMethod = _sponsoredFeePaymentMethod

    // 2. Create alpha account (K256) - same as mobile's test account mode
    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    const authProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    const secretKey = Fr.random()
    alphaAccount = await wallet.createObsidionAccount(secretKey, authProvider)

    // 3. Deploy token and fund alpha account (deployer mints to alpha)
    const tokenResult = await deployTestToken(
      wallet,
      deployerAccount.getAddress(),
      deployerAccount.getAddress(),
      alphaAccount.getAddress(),
      BigInt(100e6), // 100 USDC (6 decimals)
    )
    tokenContract = tokenResult.contract as TokenContract
    token = tokenContract.address

    // 4. Deploy email registry
    const jwtPayload = createJwtPayload("test@example.com", "testnonce")
    setupJwtMocking(jwtPayload)

    const networkID = poseidon2Hash([BigInt(await wallet.node.getBlockNumber())])
    const emailRegistryServer = new EmailRegistryServer(
      // @ts-ignore
      wallet,
      deployerAccount,
      networkID.toString(),
      contractService,
    )
    const emailRegistryContract = await emailRegistryServer.deployEmailRegistryAndInitialize(
      GOOGLE_CLIENT_ID,
    )
    emailRegistryAddress = emailRegistryContract.address

    // Add Google public keys
    const pkr = new PublicKeyRegistry()
    const publicKeys = await pkr.getPublicKeys()
    for (const key of publicKeys) {
      await emailRegistryServer.addJWK(BigInt(key.jwk_id!))
    }

    // 5. Patch and compile PaylinkEmail with actual addresses
    restorePatch = await patchAndCompilePaylinkEmailZk({
      tokenAddress: token.toString(),
      emailRegistryAddress: emailRegistryAddress.toString(),
    })

    // Load fresh artifact
    const artifactJsonPath = resolve(
      __dirname,
      "../../../contracts/src/artifacts/target/paylink_email/paylink_email-PaylinkEmail.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkEmail, freshArtifact)

    // 6. Switch wallet to use alpha account as sender
    await wallet.setAccounts([alphaAccount])

    // 7. Initialize alpha account (first tx via entrypoint_setup)
    const randomRecipient = await AztecAddress.random()
    await tokenContract.methods
      .transfer_private_to_private(alphaAccount.getAddress(), randomRecipient, 1n, 0)
      .send({ from: alphaAccount.getAddress() })
    console.log("Alpha account initialized via first tx")

    // 8. Create services for paylink deposit (registry USDC may differ from deployTestToken)
    tokenService = await TokenService.create(wallet, alphaAccount, "USDC", token)

    paylinkService = new PaylinkService(
      wallet,
      alphaAccount,
      tokenService,
      contractService,
      emailRegistryAddress,
    )
  }, TIMEOUT)

  afterAll(() => {
    restoreFetch()
    if (restorePatch) restorePatch()
  })

  it(
    "should deposit via PaylinkEmail using alpha account with authwit (entrypoint_with_intent)",
    async () => {
      const commitment = await paylinkService.computeCommitmentHash(
        DEFAULT_CONTRACTS.paylinkEmail,
        { email: "recipient@example.com" },
      )

      console.log("[Test] Creating paylink contract with alpha account...")
      console.log("[Test] Token:", token.toString())
      console.log("[Test] EmailRegistry:", emailRegistryAddress.toString())
      console.log("[Test] Sender (alpha):", alphaAccount.getAddress().toString())

      const paylinkParams = await paylinkService.createPaylinkContract(
        {
          amount: 1000000n, // 1 USDC (6 decimals)
          hash: commitment,
          token: token,
          registry_address: emailRegistryAddress,
          from_claimable: 0n,
          until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
        },
        DEFAULT_CONTRACTS.paylinkEmail,
        {
          sendOptions: {
            fee: { paymentMethod: sponsoredFeePaymentMethod },
            from: alphaAccount.getAddress(),
          },
        },
      )

      console.log("[Test] Paylink deposit succeeded!")
      console.log("[Test] txHash:", paylinkParams.txHash)
      expect(paylinkParams.txHash).toBeDefined()
      expect(paylinkParams.secret).toBeDefined()
    },
    TIMEOUT,
  )
})
