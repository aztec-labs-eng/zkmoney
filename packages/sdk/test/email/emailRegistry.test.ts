import { beforeAll, it, describe, expect, afterAll } from "vitest"
import path from "path"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import {
  restoreFetch,
  setupTest,
  GOOGLE_CLIENT_ID,
  BACKEND_URL,
  createJwtPayload,
  createSecondJwtPayload,
  createThirdJwtPayload,
  setupJwtMocking,
  generateMultipleJwts,
  shouldProfile,
  deployAndSetupEmailRegistry,
  simulateIsValidJwk,
  getChainTimestamp,
  writeZkJwtProverToml,
} from "../utils"
import { EmailTransactionResult } from "../../src/utils"
import { EmailRegistryService } from "../../src/services/EmailRegistryService"
import { Account, BaseAccount } from "@aztec/aztec.js/account"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest"
import { computeNonce, JwtInput, prepareJwtFromProvider } from "../../src/email/utils"
import { EmailRegistryContract } from "@obsidion/contracts"
import { PublicKeyRegistry } from "../../src/email/PublicKeyRegistry"
import { ContractService } from "@obsidion/contracts"
import { AztecNode } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import { generateAppleSignInFixture } from "../utils/appleJwtGenerator"

const profile = shouldProfile()

// Set up handlers for unhandled rejections
process.on("unhandledRejection", (reason, promise) => {
  // This will catch unhandled rejections but allow the tests to continue
  console.log("Unhandled Rejection detected in test. This is probably expected in failing tests.")
  console.log("Reason:", reason)
})

// Define the return type for our safe registration helper
type SafeRegistrationResult =
  | { success: false; error: any }
  | { success: true; result: EmailTransactionResult }

/**
 * Special test helper for safely making email registration calls that are expected to fail
 */
const expectEmailRegistrationToFail = async (
  emailRegistryService: EmailRegistryService,
  account: Account,
  input: JwtInput,
  preEmailHash: bigint,
  subHash: bigint,
): Promise<SafeRegistrationResult> => {
  try {
    // Directly call the method but ensure we catch any errors immediately
    const result = await emailRegistryService.registerEmail(input, preEmailHash, subHash, account)
    // Must await the txPromise to see if the transaction actually succeeds or fails
    await result.txPromise
    console.log("result: ", result)
    return { success: true, result }
  } catch (error: any) {
    // Log the error but don't re-throw - this is expected to fail in test
    console.log("Email registration failed as expected:", error.message)
    return { success: false, error }
  }
}

// pnpm test test/email/emailRegistry.test.ts

describe("EmailRegistryContract", () => {
  // let pxe: PXE
  let wallet: ObsidionWalletTest
  let emailRegistryContract: EmailRegistryContract
  let userAccount: BaseAccount
  let deployerAccount: BaseAccount
  let jwt: string
  let jwt2: string
  let jwt3: string
  let jwtStaleIat: string
  let mockApple: any
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryService: EmailRegistryService
  let processedJwt: any
  let processedJwt2: any
  let processedJwt3: any
  let processedJwtStaleIat: any
  let processedAppleJwt: any
  let preEmailHash1: bigint
  let preEmailHash2: bigint
  let preEmailHash3: bigint
  let subHash1: bigint
  let subHash2: bigint
  let subHash3: bigint
  let calculatedSubHash1: string
  let contractService: ContractService
  let node: AztecNode
  let email1: string
  let email2: string
  let appleAccount: BaseAccount
  let appleNonce: string
  let appleNoncePreimage: bigint
  let userJwt1Preimage: bigint
  let userJwt2Preimage: bigint
  let userJwt3Preimage: bigint

  // TODO: need to generate the accounts first and add the nonce

  beforeAll(async () => {
    // Create JWT payloads using shared utilities

    const {
      node: _node,
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
    } = await setupTest()

    node = _node
    wallet = _wallet
    contractService = _contractService
    deployerAccount = _accounts[0]
    userAccount = _accounts[1]
    appleAccount = _accounts[2]

    appleNoncePreimage = Fr.random().toBigInt()
    userJwt1Preimage = Fr.random().toBigInt()
    userJwt2Preimage = Fr.random().toBigInt()
    userJwt3Preimage = Fr.random().toBigInt()

    const userNonce1 = computeNonce(userJwt1Preimage, userAccount.getAddress().toBigInt())
    const userNonce3 = computeNonce(userJwt3Preimage, userAccount.getAddress().toBigInt())
    appleNonce = computeNonce(appleNoncePreimage, appleAccount.getAddress().toBigInt())

    // Anchor JWT `iat` to chain clock, not wall clock. The sandbox's block
    // timestamps advance faster than real time, so Date.now() can fall
    // outside the contract's iat / context.timestamp() window.
    const chainNow = await getChainTimestamp(node)
    const iatForJwt = chainNow - 60

    const jwtPayload1 = createJwtPayload(undefined, userNonce1, { iat: iatForJwt })
    const jwtPayload2 = createSecondJwtPayload(jwtPayload1)
    // jwtPayload2 needs additional overrides for the specific test case (different issuer/iat)
    const jwtPayload2WithOverrides = {
      ...jwtPayload2,
      iat: iatForJwt - 1000000,
      iss: "https://accounts.googles.com",
    }
    const jwtPayload3 = createThirdJwtPayload(jwtPayload1, userNonce3)
    // Correct iss and nonce for userAccount, but iat far in the past — triggers Timestamp mismatch
    const jwtPayloadStaleIat = createJwtPayload(undefined, userNonce1, {
      iat: iatForJwt - 1000000,
    })

    // Generate mock Apple JWT and keys
    mockApple = generateAppleSignInFixture("test@apple.com", appleNonce, iatForJwt)

    console.log("mockApple aud", mockApple.aud)

    // Set up JWT mocking (loads keypairs, generates JWKS, intercepts Google and Apple certs)
    // Pass Apple JWKS so the Apple endpoint returns the correct keys
    const { jwt: jwt1, keyPairs } = setupJwtMocking(jwtPayload1, undefined, mockApple.jwks)
    jwt = jwt1

    // Generate additional JWTs with the same signing key
    const [generatedJwt2, generatedJwt3, generatedJwtStaleIat] = generateMultipleJwts(
      [jwtPayload2WithOverrides, jwtPayload3, jwtPayloadStaleIat],
      keyPairs,
    )
    jwt2 = generatedJwt2
    jwt3 = generatedJwt3
    jwtStaleIat = generatedJwtStaleIat

    const networkID = poseidon2Hash([BigInt(await node.getBlockNumber())])

    // Deploy email registry and batch add AUDs + JWKs
    emailRegistryContract = await deployAndSetupEmailRegistry(
      wallet,
      deployerAccount,
      [GOOGLE_CLIENT_ID, mockApple.aud],
      contractService,
    )
    console.log("deployed email registry", emailRegistryContract.address)

    // Initialize EmailRegistryService for client operations (requires running email-registry server)
    emailRegistryService = new EmailRegistryService(
      wallet,
      BACKEND_URL,
      networkID.toString(),
      emailRegistryContract.address,
    )

    // Setup for JWT processing
    publicKeyRegistry = new PublicKeyRegistry()
    const processedJwt1 = await prepareJwtFromProvider(
      jwt,
      userJwt1Preimage,
      publicKeyRegistry,
      "google",
    )
    const processedJwt2Result = await prepareJwtFromProvider(
      jwt2,
      userJwt2Preimage,
      publicKeyRegistry,
      "google",
    )
    const processedJwtStaleIatResult = await prepareJwtFromProvider(
      jwtStaleIat,
      userJwt1Preimage,
      publicKeyRegistry,
      "google",
    )
    const processedJwt3Result = await prepareJwtFromProvider(
      jwt3,
      userJwt3Preimage,
      publicKeyRegistry,
      "google",
    )

    processedJwt = processedJwt1.input
    processedJwt2 = processedJwt2Result.input
    processedJwtStaleIat = processedJwtStaleIatResult.input
    processedJwt3 = processedJwt3Result.input
    preEmailHash1 = processedJwt1.emailHash
    preEmailHash2 = processedJwt2Result.emailHash
    preEmailHash3 = processedJwt3Result.emailHash
    subHash1 = processedJwt1.subHash
    subHash2 = processedJwt2Result.subHash
    subHash3 = processedJwt3Result.subHash

    calculatedSubHash1 = subHash1.toString()

    // Opt-in: dump the happy-path JwtInput into the zkJWT circuit's Prover.toml
    // so `pnpm prove:zkjwt --prove` can regenerate a matching proof.
    if (process.env.DUMP_ZKJWT_PROVER_TOML) {
      const dest = path.resolve(__dirname, "../../../contracts/circuits/zkJWT/Prover.toml")
      writeZkJwtProverToml(dest, processedJwt, userAccount.getAddress().toString())
      console.log(`Wrote zkJWT Prover.toml: ${dest}`)
    }
  })

  // Restore the original fetch after all tests
  afterAll(() => {
    restoreFetch()
  })

  it("processes Apple JWT", async () => {
    processedAppleJwt = await prepareJwtFromProvider(
      // mockApple.fixture.authorizationCode,
      mockApple.fixture.identityToken,
      appleNoncePreimage,
      publicKeyRegistry,
      "apple",
    )
  })

  it("adds the Apple JWT to the contract", async () => {
    // Check if the jwk_id is in the contract (should have been added during deployment)
    const jwkId = processedAppleJwt.jwk_id

    const isJwkIdInContract = await simulateIsValidJwk(
      emailRegistryContract,
      BigInt(jwkId!),
      deployerAccount,
    )
    expect(isJwkIdInContract).toBe(true)

    // Ensure appleAccount is registered with the wallet
    await wallet.setAccounts([appleAccount])

    const result = await emailRegistryService.registerEmail(
      processedAppleJwt.input,
      processedAppleJwt.emailHash,
      processedAppleJwt.subHash,
      appleAccount,
      { profile },
    )
    await result.txPromise
    expect(result).toBeDefined()

    const address = await emailRegistryService.getRegisteredAddress(
      processedAppleJwt.email,
      appleAccount,
    )
    console.log("address", address?.toString())
    expect(address?.toString()).toBe(appleAccount.getAddress().toString())
  })

  it("rejects a valid JWT used by the wrong address", async () => {
    // processedJwt was created with userAccount's address baked into the nonce.
    // Calling with deployerAccount should fail the nonce check.
    const result = await expectEmailRegistrationToFail(
      emailRegistryService,
      deployerAccount,
      processedJwt,
      preEmailHash1,
      subHash1,
    )

    console.log("result: ", result)

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.message).toContain("nonce mismatch")
    }
  })

  it("uses a different header and payload", async () => {
    const updatedProcessedJwt = {
      ...processedJwt,
      header_and_payload: processedJwt2.header_and_payload,
    }

    // Use safe registration helper - expected to fail
    const result = await expectEmailRegistrationToFail(
      emailRegistryService,
      deployerAccount,
      updatedProcessedJwt,
      preEmailHash1,
      subHash1,
    )

    console.log("result: ", result)

    expect(result.success).toBe(false)
  })

  it("uses a different signature", async () => {
    const updatedProcessedJwt = {
      ...processedJwt,
      signature_limbs: processedJwt2.signature_limbs,
    }

    // Use safe registration helper - expected to fail with padded_sha256_hash error
    const result = await expectEmailRegistrationToFail(
      emailRegistryService,
      deployerAccount,
      updatedProcessedJwt,
      preEmailHash1,
      subHash1,
    )

    console.log("result: ", result)

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.message).toContain("padded_sha256_hash")
    }
  })

  it("uses a wrong nonce_preimage", async () => {
    // Swap nonce_preimage for a random wrong value — poseidon2(wrong_r, address)
    // won't match the nonce embedded in the JWT payload.
    const updatedProcessedJwt = {
      ...processedJwt,
      nonce_preimage: Fr.random().toBigInt(),
    }

    const result = await expectEmailRegistrationToFail(
      emailRegistryService,
      userAccount,
      updatedProcessedJwt,
      preEmailHash1,
      subHash1,
    )

    console.log("result: ", result)

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.message).toContain("nonce mismatch")
    }
  })

  it("rejects a JWT with a stale iat", async () => {
    // processedJwtStaleIat has iat = now - 1000000, which exceeds ALLOWED_DELAY.
    // The _add_email_pub public function checks: iat < timestamp <= iat + ALLOWED_DELAY.
    const result = await expectEmailRegistrationToFail(
      emailRegistryService,
      userAccount,
      processedJwtStaleIat,
      preEmailHash1,
      subHash1,
    )

    console.log("result: ", result)

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.message).toContain("Timestamp mismatch")
    }
  })

  it("uses a different payload", async () => {
    // payload_json no longer exists as a separate field — the payload is decoded from
    // header_and_payload inside the circuit, so swapping just the payload requires
    // swapping the full header_and_payload (tested in "uses a different header and payload").
    // Here we swap header_and_payload from jwt2 (different nonce/address) as a proxy.
    const updatedProcessedJwt = {
      ...processedJwt,
      header_and_payload: processedJwt2.header_and_payload,
      base64_decode_offset: processedJwt2.base64_decode_offset,
    }

    // Use safe registration helper - expected to fail
    const result = await expectEmailRegistrationToFail(
      emailRegistryService,
      deployerAccount,
      updatedProcessedJwt,
      preEmailHash1,
      subHash1,
    )
    console.log("result: ", result)

    expect(result.success).toBe(false)
  })

  it("it works", async () => {
    const result = await emailRegistryService.registerEmail(
      processedJwt,
      preEmailHash1,
      subHash1,
      userAccount,
      { profile },
    )

    await result.txPromise
    email1 = (await result.txPromise).email

    expect(result).toBeDefined()

    const address = await emailRegistryService.getRegisteredAddress(email1, userAccount)
    console.log("address", address?.toString())
    expect(address?.toString()).toBe(userAccount.getAddress().toString())
  })

  it("should fail if the email is already registered", async () => {
    // const new_account = wallets[2]
    //check the email in the registry to advance the block

    // Use safe registration helper - expected to fail with Email already exists
    const result = await expectEmailRegistrationToFail(
      emailRegistryService,
      userAccount,
      processedJwt,
      preEmailHash1,
      subHash1,
    )
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.message).toContain("Email already exists")
    }
  })

  it("changes the email", async () => {
    // First calculate the old email hash correctly using the same subHash we used for registration
    console.log("Sending empty transactions...")

    const oldAddress = await emailRegistryService.getRegisteredAddress(email1, userAccount)
    console.log("oldAddress", oldAddress?.toString())
    expect(oldAddress?.toString()).toBe(userAccount.getAddress().toString())

    // Change the email
    const change = await emailRegistryService.changeEmail(
      email1,
      processedJwt3,
      preEmailHash3,
      subHash3,
      userAccount,
      { profile },
    )
    await change.txPromise
    email2 = (await change.txPromise).email

    const newAddress = await emailRegistryService.getRegisteredAddress(email2, userAccount)
    console.log("newAddress", newAddress?.toString())

    expect(newAddress?.toString()).toBe(userAccount.getAddress().toString())
  })

  it("removes the email", async () => {
    const address = await emailRegistryService.getRegisteredAddress(email2, userAccount)
    expect(address?.toString()).toBe(userAccount.getAddress().toString())

    const remove = await emailRegistryService.removeEmail(email2, userAccount, { profile })
    await remove.txPromise

    // Check the email is removed
    const address2 = await emailRegistryService.getRegisteredAddress(email2, userAccount)
    expect(address2).toBe(null)
  })

  it("it works 2", async () => {
    const block2 = await node.getBlockNumber()
    console.log("block2", block2)

    const result = await emailRegistryService.registerEmail(
      processedJwt,
      preEmailHash1,
      subHash1,
      userAccount,
      { profile },
    )
    await result.txPromise
    console.log("result", result)
    expect(result).toBeDefined()

    // Calculate final hash using pre-computed hashes from beforeAll
    const finalEmailHash = poseidon2Hash([BigInt(calculatedSubHash1), preEmailHash1])

    const { result: address } = await emailRegistryContract.methods
      .get_associated_address(finalEmailHash)
      .simulate({ from: userAccount.getAddress() })
    console.log("address", address.toString())
    expect(address.toString()).toBe(userAccount.getAddress().toString())
  })

  it("removes email with proof", async () => {
    // After "it works 2", email1 is registered for userAccount.
    // Use the same JWT (processedJwt) to remove it via removeEmailWithProof.
    const finalEmailHash = poseidon2Hash([BigInt(calculatedSubHash1), preEmailHash1])

    // Verify email is registered
    const { result: addressBefore } = await emailRegistryContract.methods
      .get_associated_address(finalEmailHash)
      .simulate({ from: userAccount.getAddress() })
    expect(addressBefore.toString()).toBe(userAccount.getAddress().toString())

    // Remove with proof using the same JWT
    const remove = await emailRegistryService.removeEmailWithProof(processedJwt, userAccount, {
      profile,
    })
    await remove.txPromise

    // Verify email is removed (should throw "address does not exist")
    await expect(
      emailRegistryContract.methods
        .get_associated_address(finalEmailHash)
        .simulate({ from: userAccount.getAddress() }),
    ).rejects.toThrow()
    console.log("Email removed with proof successfully")
  })

  // Add tests to verify Google public key management
  it("has valid public keys", async () => {
    // Get the current Google public keys
    const pkr = new PublicKeyRegistry()
    const publicKeys = await pkr.getPublicKeys()

    // Verify each key is valid in the contract
    for (const key of publicKeys) {
      const isValid = await simulateIsValidJwk(
        emailRegistryContract,
        BigInt(key.jwk_id!),
        deployerAccount,
      )
      expect(isValid).toBe(true)
    }
  })
})
