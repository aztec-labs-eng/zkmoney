import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import {
  restoreFetch,
  setupTest,
  GOOGLE_CLIENT_ID,
  BACKEND_URL,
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
import { EmailRegistryService } from "../../src/services/EmailRegistryService"
import { Account, BaseAccount } from "@aztec/aztec.js/account"
import { computeNonce, JwtInput, prepareJwtFromProvider, PublicKeyRegistry } from "../../src/email"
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
  let jwt3: string
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryService: EmailRegistryService
  let processedJwt: JwtInput
  let processedJwt3: JwtInput
  let preEmailHash1: bigint
  let preEmailHash3: bigint
  let subHash: bigint
  let subHash3: bigint
  let subHashBigInt: bigint
  let contractService: ContractService
  let obsidionAccount: Account
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let email1: string
  let email2: string
  let jwkId1: `0x${string}`
  let obsidionJwt1Preimage: bigint
  let obsidionJwt3Preimage: bigint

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

    // Generate nonce preimages and compute nonces bound to the obsidion account address
    obsidionJwt1Preimage = Fr.random().toBigInt()
    obsidionJwt3Preimage = Fr.random().toBigInt()
    const obsidionNonce1 = computeNonce(
      obsidionJwt1Preimage,
      obsidionAccount.getAddress().toBigInt(),
    )
    const obsidionNonce3 = computeNonce(
      obsidionJwt3Preimage,
      obsidionAccount.getAddress().toBigInt(),
    )

    // Create JWT payloads using shared utilities.
    // Anchor `iat` to chain time (sandbox block clock runs faster than wall clock).
    // jwtPayload1: Initial email registration (johnny@obsidion.xyz)
    // jwtPayload3: For changeEmail test - same sub as payload1, different email (goober@gmail.com)
    const iatForJwt = (await getChainTimestamp(node)) - 60
    const jwtPayload1 = createJwtPayload(undefined, obsidionNonce1, { iat: iatForJwt })
    const jwtPayload3 = createThirdJwtPayload(jwtPayload1, obsidionNonce3)

    // Set up JWT mocking (loads keypairs, generates JWKS, intercepts Google certs)
    const { jwt: jwt1, keyPairs } = setupJwtMocking(jwtPayload1)
    jwt = jwt1

    // Generate jwt3 for changeEmail test (valid issuer, different email, same sub)
    const [generatedJwt3] = generateMultipleJwts([jwtPayload3], keyPairs)
    jwt3 = generatedJwt3

    const networkID = poseidon2Hash([BigInt(await node.getBlockNumber())])

    // Deploy email registry and batch add AUDs + JWKs
    emailRegistryContract = await deployAndSetupEmailRegistry(
      wallet,
      deployerAccount,
      [GOOGLE_CLIENT_ID, APPLE_AUD],
      contractService,
    )
    console.log("Deployed email registry at:", emailRegistryContract.address.toString())

    // Initialize EmailRegistryService for client operations (requires running email-registry server)
    emailRegistryService = new EmailRegistryService(
      wallet,
      BACKEND_URL,
      networkID.toString(),
      emailRegistryContract.address,
    )

    // Process JWT tokens
    publicKeyRegistry = new PublicKeyRegistry()
    const processedJwt1 = await prepareJwtFromProvider(
      jwt,
      obsidionJwt1Preimage,
      publicKeyRegistry,
      "google",
    )
    const processedJwt3Result = await prepareJwtFromProvider(
      jwt3,
      obsidionJwt3Preimage,
      publicKeyRegistry,
      "google",
    )

    // Store processed JWT data
    processedJwt = processedJwt1.input
    processedJwt3 = processedJwt3Result.input
    preEmailHash1 = processedJwt1.emailHash
    preEmailHash3 = processedJwt3Result.emailHash
    subHash = processedJwt1.subHash
    subHash3 = processedJwt3Result.subHash
    subHashBigInt = BigInt(subHash)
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
