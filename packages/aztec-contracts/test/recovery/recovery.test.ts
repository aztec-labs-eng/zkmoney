import { beforeAll, describe, expect, it } from "vitest"
import {
  AccountWallet,
  AccountWalletWithSecretKey,
  AztecAddress,
  AztecNode,
  Contract,
  ContractArtifact,
  createPXEClient,
  deriveKeys,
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
import {
  decodeJwt,
  EmailRegistryStoreClient,
  getEmailHashFromJwt,
  JwtInput,
  prepareJwtFromGoogle,
  processAud,
  PublicKeyRegistry,
  stringToFixedByteArray,
} from "../../src/email"
import { setupFetchInterceptor } from "../utils/customizableFetchInterceptor"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { EmailRegistryContract } from "../../src/artifacts"
import { TESTNET_TIMEOUT } from "../../src/utils"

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
  let jwtPayload1: any
  let Tee_ID: string | bigint
  let emailRegistryStoreClient: EmailRegistryStoreClient
  let processedJwt1: any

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
    jwtPayload1 = {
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
    // emailRegistryService = new EmailRegistryService(
    //   adminWallet,
    //   BACKEND_URL,
    //   GOOGLE_CLIENT_ID,
    //   networkID.toString(),
    //   AztecAddress.fromString(ADDRESS_REGISTRY_ADDRESS),
    // )
    // emailRegistryStoreClient = new EmailRegistryStoreClient(BACKEND_URL, networkID.toString())

    // // emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    // emailRegistryContract = await deployEmailRegistry(adminWallet)
    // await updateContractJWK_ID(true, adminWallet, emailRegistryContract, emailRegistryStoreClient)
    // await addAudToContract(emailRegistryContract)
    // emailRegistryAddress = emailRegistryContract.address
    // console.log("deployed email registry", emailRegistryAddress)
    // Update Google public keys using the service
    // await emailRegistryService.updateContractJWK_ID(emailRegistryContract)

    // Setup for JWT processing
    publicKeyRegistry = new PublicKeyRegistry()
    processedJwt1 = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    console.log("processedJwt1", processedJwt1)
    processedJwt = processedJwt1.input
    preEmailHash1 = processedJwt1.emailHash
    subHash1 = processedJwt1.subHash
    calculatedSubHash1 = subHash1.toString()
    subHashBigInt1 = BigInt(subHash1)

    // const decodedJwt = decodeJwt(jwt)
    // console.log("decodedJwt", decodedJwt.payload.aud)
    // const audToBytes = stringToFixedByteArray(decodedJwt.payload.aud, 128)
    // console.log("audToBytes", audToBytes)
  })

  it("deploys the TEEID contract", async () => {
    if (contractService.getActiveNetwork() === "sandbox") {
      try {
        const teeArtifactJSON = await import("../../contracts/teeID/target/tee_ID-TeeID.json")
        teeArtifact = loadContractArtifact(teeArtifactJSON as NoirCompiledContract)
        console.log("artifact fetched locally")
      } catch (error) {
        console.error("Error loading artifact: ", error)
      }
    } else {
      // teeArtifact = await contractService.getArtifactForContract("identityRegistry")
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
    Tee_ID = await tee_contract.withWallet(userWallet).methods.readTeeID().simulate()
    expect(BigInt(Tee_ID)).toBe(BigInt(TEE_ID))
  })

  it("talks to the recovery service", async () => {
    // Recovery service configuration

    // // 1. Check TEE_ID matches what recovery service expects, this needs to be part of the add recovery method
    // const teeInfoResponse = await fetch(`${RECOVERY_SERVICE_URL}/tee-info`)
    // const teeInfo = await teeInfoResponse.json()
    // expect(teeInfo.success).toBe(true)
    // expect(teeInfo.teeId).toBe(TEE_ID.toString())
    // console.log("✅ TEE_ID verified:", teeInfo.teeId)

    // 2. Add the secret key to the backend using zkJWT recovery method
    const accountId = userWallet.getAddress().toString()
    const masterKey = userSecretKey.toString() // Convert Fr to string
    const recoveryMethod = "zkJWT"
    const recoveryIdentifier = await getEmailHashFromJwt(jwt)
    console.log("recoveryIdentifier", recoveryIdentifier)
    // Use the JWT subject hash

    console.log(
      "adding recovery",
      accountId,
      masterKey,
      recoveryMethod,
      recoveryIdentifier,
      jwt,
      Tee_ID,
    )

    const addRecoveryResponse = await fetch(`${RECOVERY_SERVICE_URL}/add-recovery`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        accountId,
        masterKey,
        recoveryMethod,
        recoveryIdentifier: recoveryIdentifier.toString(),
        jwt,
        teeId: Tee_ID.toString(),
      }),
    })

    const addRecoveryResult = await addRecoveryResponse.json()
    expect(addRecoveryResult.success).toBe(true)
    console.log("✅ Recovery method added:", addRecoveryResult.message)

    // 3. Test recovery by proving JWT identity
    const recoverResponse = await fetch(`${RECOVERY_SERVICE_URL}/recover/jwt`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jwt,
        expectedNonce: jwtPayload1.nonce,
        processedJwt: {
          input: processedJwt1.input,
          subHash: processedJwt1.subHash.toString(),
          emailHash: processedJwt1.emailHash.toString(),
          email: processedJwt1.email,
        },
      }),
    })

    const recoverResult = await recoverResponse.json()
    expect(recoverResult.success).toBe(true)
    expect(recoverResult.masterKey).toBe(masterKey)
    expect(recoverResult.recoveryMethod).toBe("zkJWT")
    console.log("✅ Master key recovered successfully!")

    // // 4. Mark the recovery as used (optional)
    // const markRecoveredResponse = await fetch(`${RECOVERY_SERVICE_URL}/mark-recovered`, {
    //   method: "POST",
    //   headers: {
    //     "Content-Type": "application/json",
    //   },
    //   body: JSON.stringify({
    //     accountId,
    //     recoveryMethod: "zkJWT",
    //   }),
    // })

    // const markRecoveredResult = await markRecoveredResponse.json()
    // expect(markRecoveredResult.success).toBe(true)
    // console.log("✅ Recovery marked as used")

    // // 5. Verify the recovery was marked as used
    // const verifyResponse = await fetch(`${RECOVERY_SERVICE_URL}/recover/jwt`, {
    //   method: "POST",
    //   headers: {
    //     "Content-Type": "application/json",
    //   },
    //   body: JSON.stringify({
    //     jwt,
    //     expectedNonce: jwtPayload1.nonce,
    //   }),
    // })

    // const verifyResult = await verifyResponse.json()
    // expect(verifyResult.success).toBe(true)
    // expect(verifyResult.hasBeenRecovered).toBe(true)
    // console.log("✅ Recovery status verified")
  })
})

async function deployEmailRegistry(adminWallet: AccountWallet) {
  console.log("Deploying new registry contract...")

  const emailRegistrySecretKey = Fr.random()
  const emailRegistryPublicKeys = (await deriveKeys(emailRegistrySecretKey)).publicKeys

  let artifact: ContractArtifact
  try {
    const artifactJSON = await import(
      "../../contracts/email_registry/target/email_registry-EmailRegistry.json"
    )
    artifact = loadContractArtifact(artifactJSON as unknown as NoirCompiledContract)
  } catch (error) {
    console.error("Error loading artifact:", error)
    throw new Error("Failed to load artifact")
  }

  const contract = EmailRegistryContract.deployWithPublicKeys(
    emailRegistryPublicKeys,
    adminWallet,
    adminWallet.getAddress(),
    artifact,
  )

  const deployed = await contract.send().deployed({
    timeout: TESTNET_TIMEOUT,
  })
  return deployed
}

async function updateContractJWK_ID(
  init?: boolean,
  account?: AccountWallet,
  emailRegistry?: EmailRegistryContract,
  emailRegistryStoreClient?: EmailRegistryStoreClient,
) {
  const hashFields = await fetchGooglePublicKeys()

  if (!emailRegistry || !account || !emailRegistryStoreClient) {
    throw new Error("Email registry not found")
  }

  // Check each hash and add if not already whitelisted
  for (const hash of hashFields) {
    let valid = false
    valid = await emailRegistry.withWallet(account).methods.is_valid_jwk(hash).simulate()
    if (!valid) {
      const tx = await emailRegistry.withWallet(account).methods.add_jwk(hash).send()

      await tx.wait({
        timeout: TESTNET_TIMEOUT,
      })

      await emailRegistryStoreClient.addJwtToBackend(hash.toString())

      console.log(`Added JWK ID: ${hash.toString()}`)
    }
  }
}

async function fetchGooglePublicKeys(): Promise<Fr[]> {
  const publicKeyRegistry = new PublicKeyRegistry()
  const publicKeys = await publicKeyRegistry.getPublicKeys()
  return publicKeys.map((key) => Fr.fromString(key.hash))
}

async function simulatePublicIsValidJwk(
  args: Fr,
  account: AccountWallet,
  emailRegistry: EmailRegistryContract,
): Promise<boolean> {
  const response = await emailRegistry.withWallet(account).methods.is_valid_jwk(args).simulate()
  console.log(response)
  return response
}

async function addAudToContract(emailRegistry: EmailRegistryContract) {
  //check if aud is already in the contract
  const audHashFr = Fr.fromString(processAud(GOOGLE_CLIENT_ID))
  if (!emailRegistry) {
    throw new Error("Email registry not found")
  }

  try {
    const isAudInContract = await emailRegistry.methods.is_aud_allowed(audHashFr).simulate()
    if (isAudInContract) {
      console.log("Aud already in contract")
      return
    }

    const tx = await emailRegistry.methods.add_aud(audHashFr).send()
    await tx.wait({
      timeout: TESTNET_TIMEOUT,
    })
    console.log("Aud added to contract")
  } catch (error) {
    console.error("Error adding aud to contract:", error)
  }
}
