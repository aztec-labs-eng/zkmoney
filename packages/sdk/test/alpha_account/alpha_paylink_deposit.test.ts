/**
 * Alpha Account + PaylinkEmail Deposit test.
 *
 * Replicates the exact mobile wallet flow:
 *   - ObsidionAccountAlphaTest (K256) as sender
 *   - AssertedToken (USDC) as the token
 *   - PaylinkEmail.deposit as the deposit method (with authwit)
 *
 * This isolates whether the PaylinkEmail deposit + alpha account authwit
 * interaction works in Node.js (WASM ACVM) vs failing on mobile (native JSI ACVM).
 *
 * Uses `setupAssertedTokenSandbox` to provision the L1 portal + TEE
 * registration + asserted-token contract (same fixture as paylink/email
 * happy-path / failures), then creates an ObsidionAccount on the same wallet
 * and funds it via an L1 deposit → L2 claim into the alpha's address. The
 * deposit tx itself runs as the alpha account's first tx (entrypoint_setup
 * is bundled), exercising ObsidionAccountEntrypoint end-to-end.
 *
 * Run:
 *   pnpm test test/alpha_account/alpha_paylink_deposit.test.ts
 */

import { beforeAll, afterAll, it, describe, expect } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { BaseAccount } from "@aztec/aztec.js/account"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"
import { parseUnits } from "viem"
import { poseidon2Hash } from "@zkpassport/poseidon2"

import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { ContractService, DEFAULT_CONTRACTS, TokenService } from "../../src/index.js"
import { PaylinkService } from "../../src/services/PaylinkService.js"
import { patchAndCompilePaylinkEmailZk } from "../utils/patchPaylinkEmailZk.js"
import { TIMEOUT } from "../utils/index.js"
import {
  setupJwtMocking,
  restoreFetch,
  createJwtPayload,
  GOOGLE_CLIENT_ID,
  DEFAULT_ACCOUNT_INDEX,
  getChainTimestamp,
} from "../utils/index.js"
import { setupAssertedTokenSandbox } from "../utils/assertedTokenOxideSandbox.js"
import { OidcKeyRegistryServer } from "../../../backend/email-registry/src/services/OidcKeyRegistryServer.js"
import { PublicKeyRegistry } from "../../src/email/index.js"
import { fixtureVkeyHash, loadZkJwtFixture } from "../utils/zkJwtFixtureHelpers.js"

describe("Alpha Account + PaylinkEmail deposit", () => {
  let wallet: ObsidionWalletTest
  let deployerAccount: BaseAccount
  let contractService: ContractService
  let alphaAccount: ObsidionAccount
  let tokenService: TokenService
  let paylinkService: PaylinkService
  let token: AztecAddress
  let oidcKeyRegistryAddress: AztecAddress
  let restorePatch: (() => void) | undefined
  let teeSigner: Awaited<ReturnType<typeof setupAssertedTokenSandbox>>["teeSigner"]

  beforeAll(async () => {
    // 1. Sandbox bring-up: deploys the L1 portal + TEE stack, registers the
    //    TEE signer on L2, deploys asserted-token (USDC), and L1-claims an
    //    initial private balance into `accounts[DEFAULT_ACCOUNT_INDEX]`.
    const sandbox = await setupAssertedTokenSandbox({
      relayerAccountIndex: DEFAULT_ACCOUNT_INDEX,
      holderAccountIndex: DEFAULT_ACCOUNT_INDEX,
      initialFundHuman: "1000",
    })
    wallet = sandbox.wallet
    contractService = sandbox.contractService
    teeSigner = sandbox.teeSigner
    deployerAccount = sandbox.accounts[DEFAULT_ACCOUNT_INDEX]!
    token = sandbox.tokenContract.address

    // 2. Create alpha account (K256) — same as mobile's test account mode.
    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    const authProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    const secretKey = Fr.random()
    alphaAccount = await wallet.createObsidionAccount(secretKey, authProvider)

    // 3. Fund the alpha's private balance directly via L1 deposit → L2 claim.
    //    The claim sender stays the Schnorr `deployerAccount` (default), so
    //    we don't need to initialize the alpha account before it owns funds.
    await sandbox.fundPrivateBalance({
      amount: parseUnits("100", sandbox.tokenDecimals),
      recipient: alphaAccount.getAddress(),
    })

    // 4. Deploy email registry (deployer = Schnorr account 0).
    const jwtPayload = createJwtPayload("test@example.com", "testnonce")
    setupJwtMocking(jwtPayload)

    const networkID = poseidon2Hash([BigInt(await wallet.node.getBlockNumber())])
    const emailRegistryServer = new OidcKeyRegistryServer(
      // @ts-ignore
      wallet,
      deployerAccount,
      networkID.toString(),
      contractService,
    )
    const emailRegistryContract = await emailRegistryServer.deployOidcKeyRegistryAndInitialize(
      GOOGLE_CLIENT_ID,
    )
    oidcKeyRegistryAddress = emailRegistryContract.address

    const pkr = new PublicKeyRegistry()
    const publicKeys = await pkr.getPublicKeys()
    for (const key of publicKeys) {
      await emailRegistryServer.addJWK(BigInt(key.jwk_id!))
    }

    // 5. Patch + compile PaylinkEmail with the real token + registry addresses
    //    so the contract's hard-coded constants line up with our deployment.
    restorePatch = await patchAndCompilePaylinkEmailZk({
      tokenAddress: token.toString(),
    })
    const artifactJsonPath = resolve(
      __dirname,
      "../../../contracts/src/artifacts/target/paylink_email/paylink_email-PaylinkEmail.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkEmail, freshArtifact)

    // 6. Switch wallet to the alpha account as the sender.
    await wallet.setAccounts([alphaAccount])

    // 7. Bind a TokenService + PaylinkService to the alpha account, wired
    //    with the sandbox's teeSigner so `getTeeSigner()` is satisfied.
    tokenService = await TokenService.create(wallet, alphaAccount, token, teeSigner)

    paylinkService = new PaylinkService(
      wallet,
      alphaAccount,
      tokenService,
      contractService,
      oidcKeyRegistryAddress,
      undefined,
      teeSigner,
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
      console.log("[Test] EmailRegistry:", oidcKeyRegistryAddress.toString())
      console.log("[Test] Sender (alpha):", alphaAccount.getAddress().toString())

      // Alpha-account-owned notes are nullified by the deposit's inner
      // `transfer_private_to_private`, so we hand the TEE dispatch helper
      // the alpha's resolver (Schnorr-fixture resolver wouldn't recognize
      // the owner address).
      const resolveSpendMetadata = await alphaAccount.makeSpendMetadataResolver()

      const paylinkParams = await paylinkService.createPaylinkContract(
        {
          amount: 1000000n, // 1 USDC (6 decimals)
          hash: commitment,
          token: token,
          registry_address: oidcKeyRegistryAddress,
          vkey_hash: fixtureVkeyHash(loadZkJwtFixture()),
          from_claimable: 0n,
          until_claimable: BigInt((await getChainTimestamp(wallet.node)) + 86400),
        },
        DEFAULT_CONTRACTS.paylinkEmail,
        { resolveSpendMetadata },
      )

      console.log("[Test] Paylink deposit succeeded!")
      console.log("[Test] txHash:", paylinkParams.txHash)
      expect(paylinkParams.txHash).toBeDefined()
      expect(paylinkParams.secret).toBeDefined()
    },
    TIMEOUT,
  )
})
