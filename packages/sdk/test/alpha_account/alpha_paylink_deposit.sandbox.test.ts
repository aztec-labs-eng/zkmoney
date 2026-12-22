import { beforeAll, it, describe } from "vitest"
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
    const sandbox = await setupOxideTokenSandbox({
      relayerAccountIndex: DEFAULT_ACCOUNT_INDEX,
      holderAccountIndex: DEFAULT_ACCOUNT_INDEX,
      initialFundHuman: "1000",
    })
    wallet = sandbox.wallet
    contractService = sandbox.contractService
    teeSigner = sandbox.teeSigner
    token = sandbox.tokenContract.address

    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    const authProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    const secretKey = Fr.random()
    alphaAccount = await wallet.createObsidionAccount(secretKey, authProvider)

    await sandbox.fundPrivateBalance({
      amount: parseUnits("100", sandbox.tokenDecimals),
      recipient: alphaAccount.getAddress(),
    })

    const artifactJsonPath = resolve(
      __dirname,
      "../../../contracts/src/artifacts/target/paylink_direct/paylink_direct-PaylinkDirect.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkDirect, freshArtifact)

    await wallet.setAccounts([alphaAccount])

    tokenService = await TokenService.create(wallet, alphaAccount, token, teeSigner)

    paylinkService = new PaylinkService(
      wallet,
      alphaAccount,
      tokenService,
      contractService,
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

      const resolveSpendMetadata = await alphaAccount.makeSpendMetadataResolver()

      const paylinkParams = await paylinkService.createPaylinkContract(
        {
          amount: 1000000n,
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
    },
    TIMEOUT,
  )
})
