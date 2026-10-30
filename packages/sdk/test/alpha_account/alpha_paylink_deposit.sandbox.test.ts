/**
 * Alpha Account + PaylinkDirect Deposit test.
 *
 * Replicates the wallet flow:
 *   - ObsidionAccountAlphaTest (K256) as sender
 *   - OxideToken as the token
 *   - PaylinkDirect.deposit as the deposit method (with authwit)
 *
 * This isolates the PaylinkDirect deposit + alpha account authwit interaction
 * in Node.js (WASM ACVM).
 *
 * Uses `setupOxideTokenSandbox` to provision the L1 portal + TEE
 * registration + oxide-token contract (same fixture as the paylink suites),
 * then creates an ObsidionAccount on the same wallet and funds it via an L1 deposit recorded as a lazy-claim deposit into the alpha's address. The
 * deposit tx itself runs as the alpha account's first tx, exercising
 * ObsidionAccountEntrypoint end-to-end.
 *
 * Run:
 *   pnpm test:sandbox test/alpha_account/alpha_paylink_deposit.sandbox.test.ts
 */

import { beforeAll, it, describe, expect } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"
import { parseUnits } from "viem"

import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { type ContractService, DEFAULT_CONTRACTS, TokenService } from "../../src/index.js"
import { PaylinkService } from "../../src/services/paylink/PaylinkService.js"
import { TIMEOUT, DEFAULT_ACCOUNT_INDEX, getChainTimestamp } from "../utils/index.js"
import { setupOxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"

describe("Alpha Account + PaylinkDirect deposit", () => {
  let wallet: ObsidionWalletTest
  let contractService: ContractService
  let alphaAccount: ObsidionAccount
  let tokenService: TokenService
  let paylinkService: PaylinkService
  let token: AztecAddress
  let teeSigner: Awaited<ReturnType<typeof setupOxideTokenSandbox>>["teeSigner"]

  beforeAll(async () => {
    // 1. Sandbox bring-up: deploys the L1 portal + TEE stack, registers the
    //    TEE signer on L2, deploys oxide-token, and L1-claims an
    //    initial private balance into `accounts[DEFAULT_ACCOUNT_INDEX]`.
    const sandbox = await setupOxideTokenSandbox({
      relayerAccountIndex: DEFAULT_ACCOUNT_INDEX,
      holderAccountIndex: DEFAULT_ACCOUNT_INDEX,
      initialFundHuman: "1000",
    })
    wallet = sandbox.wallet
    contractService = sandbox.contractService
    teeSigner = sandbox.teeSigner
    token = sandbox.tokenContract.address

    // 2. Create alpha account (K256).
    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    const authProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    const secretKey = Fr.random()
    alphaAccount = await wallet.createObsidionAccount(secretKey, authProvider)

    // 3. Fund the alpha's private balance via an L1 deposit recorded on L2 as a lazy-claim deposit.
    //    The store simulation runs as the registered (not-yet-deployed) alpha, so it owns funds
    //    before being initialized on-chain.
    await sandbox.fundPrivateBalance({
      amount: parseUnits("100", sandbox.tokenDecimals),
      recipient: alphaAccount.getAddress(),
    })

    // 4. Reload the committed PaylinkDirect artifact into the contract service.
    const artifactJsonPath = resolve(
      __dirname,
      "../../../contracts/src/artifacts/target/paylink_direct/paylink_direct-PaylinkDirect.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkDirect, freshArtifact)

    // 5. Switch wallet to the alpha account as the sender.
    await wallet.setAccounts([alphaAccount])

    // 6. Bind a TokenService + PaylinkService to the alpha account, wired
    //    with the sandbox's teeSigner so `getTeeSigner()` is satisfied.
    tokenService = await TokenService.create(wallet, alphaAccount, token, teeSigner)

    paylinkService = new PaylinkService(
      wallet,
      alphaAccount,
      tokenService,
      contractService,
      undefined,
      teeSigner,
    )
  }, TIMEOUT)

  it(
    "should deposit via PaylinkDirect using alpha account with authwit (entrypoint_with_intent)",
    async () => {
      const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect)

      console.log("[Test] Creating paylink contract with alpha account...")
      console.log("[Test] Token:", token.toString())
      console.log("[Test] Sender (alpha):", alphaAccount.getAddress().toString())

      // Alpha-account-owned notes are nullified by the deposit's inner
      // `transfer`, so we hand the TEE dispatch helper
      // the alpha's resolver (Schnorr-fixture resolver wouldn't recognize
      // the owner address).
      const resolveSpendMetadata = await alphaAccount.makeSpendMetadataResolver()

      const paylinkParams = await paylinkService.createPaylinkContract(
        {
          amount: 1000000n, // 1 token (6 decimals)
          hash: commitment,
          token: token,
          window: {
            fromClaimable: 0n,
            untilClaimable: BigInt((await getChainTimestamp(wallet.node)) + 86400),
            refundableUntil: 0n,
          },
          masterSecret: Fr.random(),
        },
        DEFAULT_CONTRACTS.paylinkDirect,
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
