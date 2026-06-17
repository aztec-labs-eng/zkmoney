import { beforeAll, it, describe, expect, afterAll } from "vitest"
import path from "path"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import {
  restoreFetch,
  setupTest,
  GOOGLE_CLIENT_ID,
  EMAIL_REGISTRY_URL,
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
import { OidcKeyRegistryService } from "../../src/services/OidcKeyRegistryService"
import { Account, BaseAccount } from "@aztec/aztec.js/account"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest"
import { computeNonce, encodeJwtInput, JwtInput, prepareJwtFromProvider } from "../../src/email/utils"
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
  | { success: true; result: any }

/**
 * Special test helper for safely making email registration calls that are expected to fail.
 *
 * The SDK no longer exposes `registerEmail` (the binding mutators were removed when the
 * account ↔ email feature was nuked). These admin / JWT-validation tests still need to
 * exercise the contract's `_add_email_pub` validation paths (nonce mismatch, signature
 * tampering, stale iat, etc.), so the helper now invokes the contract directly via
 * `add_email`, mirroring the deleted SDK method.
 */
const expectEmailRegistrationToFail = async (
  oidcKeyRegistryService: OidcKeyRegistryService,
  account: Account,
  input: JwtInput,
  _preEmailHash: bigint,
  _subHash: bigint,
): Promise<SafeRegistrationResult> => {
  try {
    const emailRegistry = await oidcKeyRegistryService.getOidcKeyRegistryContract()
    const { receipt: result } = await emailRegistry.methods
      .add_email(encodeJwtInput(input))
      .send({ from: account.getAddress() })
    console.log("result: ", result)
    return { success: true, result }
  } catch (error: any) {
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
  let oidcKeyRegistryService: OidcKeyRegistryService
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

    // Initialize OidcKeyRegistryService for client operations (requires running email-registry server)
    oidcKeyRegistryService = new OidcKeyRegistryService(
      wallet,
      EMAIL_REGISTRY_URL,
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

    // Invoke add_email directly (the SDK's registerEmail wrapper was removed
    // when the account ↔ email binding feature was nuked). The validation
    // path under test is the contract's, not the wrapper's.
    await emailRegistryContract.methods
      .add_email(encodeJwtInput(processedAppleJwt.input))
      .send({ from: appleAccount.getAddress() })

    // Look up the registration directly via the contract using the storage key
    // it actually uses: email_hash = poseidon2(sub_hash, pre_email_hash).
    // `processedAppleJwt.emailHash` is the pre-email hash (a misnomer in
    // prepareJwtFromProvider). The deleted registerEmail wrapper used to push
    // subHash -> backend so OidcKeyRegistryService.getRegisteredAddress could
    // recover this composition; that backend write is out of scope here.
    const fullEmailHash = poseidon2Hash([
      processedAppleJwt.subHash,
      processedAppleJwt.emailHash,
    ])
    const { result: address } = await emailRegistryContract.methods
      .get_associated_address(new Fr(fullEmailHash))
      .simulate({ from: appleAccount.getAddress() })
    console.log("address", address?.toString())
    expect(address?.toString()).toBe(appleAccount.getAddress().toString())
  })

  it("rejects a valid JWT used by the wrong address", async () => {
    // processedJwt was created with userAccount's address baked into the nonce.
    // Calling with deployerAccount should fail the nonce check.
    const result = await expectEmailRegistrationToFail(
      oidcKeyRegistryService,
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
      oidcKeyRegistryService,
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
      oidcKeyRegistryService,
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
      oidcKeyRegistryService,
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
    // This assertion fires in public execution, not the private side, so we simulate
    // (rather than send) — public revert reasons are intentionally opaque on receipts
    // for privacy, but the simulator surfaces the assertion message.
    const emailRegistry = await oidcKeyRegistryService.getOidcKeyRegistryContract()
    let error: any
    try {
      await emailRegistry.methods
        .add_email(encodeJwtInput(processedJwtStaleIat))
        .simulate({ from: userAccount.getAddress() })
    } catch (e) {
      error = e
    }

    console.log("stale-iat simulate error: ", error)

    expect(error).toBeDefined()
    expect(error.message).toContain("Timestamp mismatch")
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
      oidcKeyRegistryService,
      deployerAccount,
      updatedProcessedJwt,
      preEmailHash1,
      subHash1,
    )
    console.log("result: ", result)

    expect(result.success).toBe(false)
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
