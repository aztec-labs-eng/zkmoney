import { beforeAll, describe, expect, it } from "vitest"
import {
  AccountWallet,
  AccountWalletWithSecretKey,
  AztecAddress,
  AztecNode,
  Contract,
  ContractArtifact,
  createPXEClient,
  loadContractArtifact,
  NoirCompiledContract,
  PXE,
  SendMethodOptions,
} from "@aztec/aztec.js"
import {
  getSponsoredFeePaymentMethod,
  SponsoredFeePaymentMethod,
} from "../../src/fee/sponsored_feepayment_method"
import { createAccount, createAztecNode } from "../helper"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { GasSettings } from "@aztec/stdlib/gas"
import { TeeIDContract } from "../../src/artifacts/TeeID"
import { Fr } from "@aztec/aztec.js"
import { ContractService, EmailRegistryService } from "../../src/services"
import path from "path"
import { generateJwks, generateJwt, loadKeyPairs } from "../utils/jwt"
import { JwtInput, prepareJwtFromGoogle, PublicKeyRegistry } from "../../src/email"
import { setupFetchInterceptor } from "../utils/customizableFetchInterceptor"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { EmailRegistryContract } from "../../src/artifacts"

//purpose for this is so that the user can include a recovery flow for their account.
//will make a demo backend service for this that is not running in TEE and not encrypted first, to amke is easy to import later

const GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID || "obsidion-wallet.apps.googleusercontent.com"
const BACKEND_URL = "http://localhost:5010/email"
const ADDRESS_REGISTRY_ADDRESS =
  "0x16fd882c721c8219c17f6b4158801858e60627df488e808830e5697ad09b29bd"
const RECOVERY_SERVICE_URL = "http://localhost:5001"

describe("AccountRecovery", () => {
  let pxe: PXE
  let node: AztecNode
  let adminWallet: AccountWalletWithSecretKey
  let userWallet: AccountWalletWithSecretKey
  let user2Wallet: AccountWalletWithSecretKey
  let emailRegistryService: EmailRegistryService
  let paymentMethod: SponsoredFeePaymentMethod
  let emailRegistryContract: EmailRegistryContract
  let options: SendMethodOptions
  let teeArtifact: ContractArtifact
  let tee_contract: TeeIDContract
  let contractService: ContractService
  let processedJwt: any
  let jwt: string
  let preEmailHash1: bigint
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryAddress: AztecAddress
  let subHash1: bigint
  let subHashBigInt1: bigint
  let email1: string
  let calculatedSubHash1: string
  let userSecretKey: Fr

  const SANDBOX_URL = "http://localhost:8080"
  const TEE_ID = BigInt(0x02d85e78ce1f687e3a304cd13122f6a9585a835ee8f4bd524d1e2d9e9ecc068f)

  beforeAll(async () => {
    pxe = await createPXEClient(SANDBOX_URL)
    node = await createAztecNode(SANDBOX_URL)
    const { wallet, secretKey } = await createAccount(pxe)
    userWallet = wallet
    userSecretKey = secretKey
    adminWallet = (await getDeployedTestAccountsWallets(pxe))[1]
    // Use the third wallet as recipient
    user2Wallet = (await getDeployedTestAccountsWallets(pxe))[2]
    contractService = ContractService.getInstance(node, pxe, "sandbox")

    const gasSettings = GasSettings.default({
      maxFeesPerGas: await pxe.getCurrentBaseFees(),
    })
    paymentMethod = await getSponsoredFeePaymentMethod(pxe)

    options = {
      fee: {
        gasSettings,
        paymentMethod,
      },
    }

    //deploy the emailRegistry
    const now = Math.floor(Date.now() / 1000)
    const jwtPayload1 = {
      iat: now,
      exp: now + 86400,
      azp: "123456789-abc123.apps.googleusercontent.com",
      picture: "https://obsidion.xyz/obsidion-logo.png",
      jti: "abcdef123456789abcdef123456789abcdef1234",
      iss: "https://accounts.google.com",
      email_verified: true,
      sub: "123456789",
      aud: GOOGLE_CLIENT_ID,
      email: "johnny@obsidion.xyz",
      name: "Johnny Silverhand",
      family_name: "Silverhand",
      given_name: "Johnny",
      nonce: "42",
    }

    const keyFilePath = path.join(__dirname, "../fixtures/jwks.json")
    const keyPairs = loadKeyPairs(keyFilePath)
    const jwks = generateJwks(keyPairs)
    // Use the first key pair for signing
    const signingKeyPair = keyPairs[0]
    // Generate JWT tokens
    jwt = generateJwt(jwtPayload1, signingKeyPair)

    // Set up the fetch interceptor to intercept the google certs request
    setupFetchInterceptor({
      shouldIntercept: (url) => url === "https://www.googleapis.com/oauth2/v3/certs",
      mockResponse: jwks,
      statusCode: 200,
    })

    const networkID = poseidon2Hash([BigInt(await pxe.getBlockNumber())])

    // Initialize EmailRegistryService for contract deployment and Google key management
    emailRegistryService = new EmailRegistryService(
      adminWallet,
      BACKEND_URL,
      GOOGLE_CLIENT_ID,
      networkID.toString(),
      AztecAddress.fromString(ADDRESS_REGISTRY_ADDRESS),
    )

    emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryAddress = emailRegistryContract.address
    console.log("deployed email registry", emailRegistryAddress)
    // Update Google public keys using the service
    // await emailRegistryService.updateContractJWK_ID(emailRegistryContract)
    await emailRegistryService.addAudToContract()

    // Setup for JWT processing
    publicKeyRegistry = new PublicKeyRegistry()
    const processedJwt1 = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    processedJwt = processedJwt1.input
    preEmailHash1 = processedJwt1.emailHash
    subHash1 = processedJwt1.subHash
    calculatedSubHash1 = subHash1.toString()
    subHashBigInt1 = BigInt(subHash1)
  })

  it("deploys the TEEID contract", async () => {
    if (contractService.getActiveNetwork() === "sandbox") {
      try {
        const IdentityRegistryContractArtifactJson = await import(
          "../../contracts/teeID/target/tee_ID-TeeID.json"
        )
        teeArtifact = loadContractArtifact(
          IdentityRegistryContractArtifactJson as NoirCompiledContract,
        )
        console.log("artifact fetched locally")
      } catch (error) {
        console.error("Error loading artifact: ", error)
      }
    } else {
      teeArtifact = await contractService.getArtifactForContract("identityRegistry")
    }

    const tee_contract = await TeeIDContract.deploy(
      adminWallet,
      adminWallet.getAddress(),
      TEE_ID,
      teeArtifact,
    )
      .send(options)
      .deployed()
    expect(tee_contract).toBeDefined()

    //return the TeeID
    const Tee_ID = await tee_contract.withWallet(userWallet).methods.readTeeID().simulate()
    expect(BigInt(Tee_ID)).toBe(BigInt(TEE_ID))
  })

  it("talks to the recovery service", async () => {
    // Recovery service configuration

    // 1. Check TEE_ID matches what recovery service expects
    const teeInfoResponse = await fetch(`${RECOVERY_SERVICE_URL}/tee-info`)
    const teeInfo = await teeInfoResponse.json()
    expect(teeInfo.success).toBe(true)
    expect(teeInfo.teeId).toBe(TEE_ID.toString())
    console.log("✅ TEE_ID verified:", teeInfo.teeId)

    // 2. Add the secret key to the backend using zkJWT recovery method
    const accountId = userWallet.getAddress().toString()
    const masterKey = userSecretKey.toString() // Convert Fr to string
    const recoveryMethod = "zkJWT"
    const recoveryIdentifier = calculatedSubHash1 // Use the JWT subject hash

    const addRecoveryResponse = await fetch(`${RECOVERY_SERVICE_URL}/add-recovery`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        accountId,
        masterKey,
        recoveryMethod,
        recoveryIdentifier,
      }),
    })

    const addRecoveryResult = await addRecoveryResponse.json()
    expect(addRecoveryResult.success).toBe(true)
    expect(addRecoveryResult.teeId).toBe(teeInfo.teeId)
    console.log("✅ Recovery method added:", addRecoveryResult.message)

    // 3. Test recovery by proving JWT identity
    const recoverResponse = await fetch(`${RECOVERY_SERVICE_URL}/recover/jwt`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jwtSubject: calculatedSubHash1,
      }),
    })

    const recoverResult = await recoverResponse.json()
    expect(recoverResult.success).toBe(true)
    expect(recoverResult.masterKey).toBe(masterKey)
    expect(recoverResult.recoveryMethod).toBe("zkJWT")
    console.log("✅ Master key recovered successfully!")

    // 4. Mark the recovery as used (optional)
    const markRecoveredResponse = await fetch(`${RECOVERY_SERVICE_URL}/mark-recovered`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        accountId,
        recoveryMethod: "zkJWT",
      }),
    })

    const markRecoveredResult = await markRecoveredResponse.json()
    expect(markRecoveredResult.success).toBe(true)
    console.log("✅ Recovery marked as used")

    // 5. Verify the recovery was marked as used
    const verifyResponse = await fetch(`${RECOVERY_SERVICE_URL}/recover/jwt`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jwtSubject: calculatedSubHash1,
      }),
    })

    const verifyResult = await verifyResponse.json()
    expect(verifyResult.success).toBe(true)
    expect(verifyResult.hasBeenRecovered).toBe(true)
    console.log("✅ Recovery status verified")
  })
})
