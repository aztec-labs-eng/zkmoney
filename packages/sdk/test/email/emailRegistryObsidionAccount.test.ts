import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import {
  restoreFetch,
  setupTest,
  GOOGLE_CLIENT_ID,
  EMAIL_REGISTRY_URL,
  createJwtPayload,
  createThirdJwtPayload,
  setupJwtMocking,
  generateMultipleJwts,
  shouldProfile,
  APPLE_AUD,
  deployAndSetupEmailRegistry,
  simulateIsValidJwk,
  getChainTimestamp,
} from "../utils"
import {
  ContractService,
  EcdsaK256AlphaAuthProvider,
  EmailRegistryContract,
} from "../../src"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest"
import { OidcKeyRegistryService } from "../../src/services/OidcKeyRegistryService"
import { Account, BaseAccount } from "@aztec/aztec.js/account"
import { computeNonce, prepareJwtFromProvider, PublicKeyRegistry } from "../../src/email"
import { AztecNode } from "@aztec/aztec.js/node"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { Fr } from "@aztec/aztec.js/fields"

const profile = shouldProfile()

// Set up handlers for unhandled rejections
process.on("unhandledRejection", (reason, promise) => {
  console.log("Unhandled Rejection detected in test. This is probably expected in failing tests.")
  console.log("Reason:", reason)
})

// pnpm test test/email/emailRegistryObsidionAccount.test.ts

describe("EmailRegistryContract with ObsidionAccount", () => {
  let wallet: ObsidionWalletTest
  let node: AztecNode
  let emailRegistryContract: EmailRegistryContract
  let deployerAccount: BaseAccount
  let jwt: string
  let publicKeyRegistry: PublicKeyRegistry
  let oidcKeyRegistryService: OidcKeyRegistryService
  let contractService: ContractService
  let obsidionAccount: Account
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let jwkId1: `0x${string}`
  let obsidionJwt1Preimage: bigint

  beforeAll(async () => {
    // Set up test infrastructure first so we have the obsidion account address for nonce binding
    const {
      node: _node,
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      sponsoredFeePaymentMethod: _sponsoredFeePaymentMethod,
    } = await setupTest()

    node = _node
    wallet = _wallet
    contractService = _contractService
    deployerAccount = _accounts[0]
    sponsoredFeePaymentMethod = _sponsoredFeePaymentMethod

    // Deploy obsidion account first so we can bind the JWT nonce to its address

    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    const ecdsaAuthWitnessProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    const secretKey = Fr.random()
    obsidionAccount = await wallet.createObsidionAccount(secretKey, ecdsaAuthWitnessProvider)
    console.log("Obsidion account created at:", obsidionAccount.getAddress().toString())

    // Generate nonce preimage and compute nonce bound to the obsidion account address
    obsidionJwt1Preimage = Fr.random().toBigInt()
    const obsidionNonce1 = computeNonce(
      obsidionJwt1Preimage,
      obsidionAccount.getAddress().toBigInt(),
    )

    // Create JWT payload for the surviving "validate JWT ID" test.
    // Anchor `iat` to chain time (sandbox block clock runs faster than wall clock).
    const iatForJwt = (await getChainTimestamp(node)) - 60
    const jwtPayload1 = createJwtPayload(undefined, obsidionNonce1, { iat: iatForJwt })

    // Set up JWT mocking (loads keypairs, generates JWKS, intercepts Google certs)
    const { jwt: jwt1 } = setupJwtMocking(jwtPayload1)
    jwt = jwt1

    const networkID = poseidon2Hash([BigInt(await node.getBlockNumber())])

    // Deploy email registry and batch add AUDs + JWKs
    emailRegistryContract = await deployAndSetupEmailRegistry(
      wallet,
      deployerAccount,
      [GOOGLE_CLIENT_ID, APPLE_AUD],
      contractService,
    )
    console.log("Deployed email registry at:", emailRegistryContract.address.toString())

    // Initialize OidcKeyRegistryService for client operations (requires running email-registry server)
    oidcKeyRegistryService = new OidcKeyRegistryService(
      wallet,
      EMAIL_REGISTRY_URL,
      networkID.toString(),
      emailRegistryContract.address,
    )

    // Process JWT and capture the JWK id used by the surviving test
    publicKeyRegistry = new PublicKeyRegistry()
    const processedJwt1 = await prepareJwtFromProvider(
      jwt,
      obsidionJwt1Preimage,
      publicKeyRegistry,
      "google",
    )
    jwkId1 = processedJwt1.jwk_id

    console.log("Current block:", await node.getBlockNumber())
  })

  afterAll(() => {
    restoreFetch()
  })

  it("should validate JWT ID with obsidion account", async () => {
    const isValid = await simulateIsValidJwk(emailRegistryContract, BigInt(jwkId1), deployerAccount)

    console.log(`JWT ID ${jwkId1} - Valid: ${isValid}`)
    expect(isValid).toBe(true)
  })

})
