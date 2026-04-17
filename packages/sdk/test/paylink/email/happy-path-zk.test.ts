/**
 * PaylinkEmailZk: deposit → claim_zk (pre-generated zkJWT proof)
 *
 * Uses PaylinkService.createPaylinkContract + claimPaylink to exercise the
 * full service flow (same as happy-path.test.ts for paylink_email).
 *
 * The fixture at test/fixtures/zkjwt/fixture.json was generated on-device via
 * bb-rn.js (packages/mobile/wallet-mobile/src/backend/zkJwt/ZkJwtProver.ts).
 *
 * IMPORTANT: The fixture's public_inputs[0] (caller) is bound to the address
 * in Prover.toml. If the test's recipient account has a different address,
 * claim_zk will revert with "caller mismatch". To fix: regenerate the fixture
 * on mobile with the correct address, then update fixture.json.
 *
 * Prerequisites: aztec start (sandbox)
 */

import { beforeAll, afterAll, it, describe, expect } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { ContractArtifact, loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { AztecNode } from "@aztec/aztec.js/node"
import { readFileSync } from "fs"
import { resolve } from "path"

import {
  DEFAULT_ACCOUNT_INDEX,
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  setupAdditionalPXE,
  setupTest,
  restoreFetch,
  GOOGLE_CLIENT_ID,
  APPLE_AUD,
} from "../../utils"
import { patchAndCompilePaylinkEmailZk } from "../../utils/patchPaylinkEmailZk"
import { ContractService, DEFAULT_CONTRACTS, TokenService, TokenBridgeService } from "../../../src"
import { PaylinkService } from "../../../src/services/PaylinkService"
import { EmailRegistryService } from "../../../src/services/EmailRegistryService"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { EmailRegistryServer } from "../../../../backend/email-registry/src/services/EmailRegistryServer"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { PublicKeyRegistry } from "../../../src/email"

const __dirname = resolve(import.meta.url.replace("file://", ""), "..")

const FIXTURE_PATH = resolve(__dirname, "../../fixtures/zkjwt/fixture.json")

interface ZkJwtFixture {
  proof: string[]
  public_inputs: string[]
  vk_base64: string
}

function loadZkJwtFixture(): ZkJwtFixture {
  return JSON.parse(readFileSync(FIXTURE_PATH, "utf-8"))
}

function vkBase64ToFields(base64: string): Fr[] {
  const buf = Buffer.from(base64, "base64")
  const fields: Fr[] = []
  for (let i = 0; i < 115; i++) {
    fields.push(Fr.fromBuffer(Buffer.from(buf.subarray(i * 32, (i + 1) * 32))))
  }
  return fields
}

function vkeyHash(vkey: Fr[]): bigint {
  const vkeyBigints = vkey.map((f) => f.toBigInt())
  return poseidon2Hash(vkeyBigints)
}

describe("PaylinkEmailZk: deposit → claim_zk", () => {
  let wallet: ObsidionWalletTest
  let deployerAccount: BaseAccount
  let senderAccount: BaseAccount
  let recipientAccount: BaseAccount
  let contractService: ContractService
  let token: AztecAddress
  let tokenService: TokenService
  let node: AztecNode
  let paylinkService: PaylinkService
  let emailRegistryAddress: AztecAddress
  let receiverWallet: ObsidionWalletTest
  let receiverTokenService: TokenService
  let receiverPaylinkService: PaylinkService
  let tokenInstance: ContractInstanceWithAddress
  let tokenArtifact: ContractArtifact
  let emailRegistryInstance: ContractInstanceWithAddress
  let emailRegistryArtifact: ContractArtifact
  let restorePatch: (() => void) | undefined
  let fixture: ZkJwtFixture
  let emailRegistryService: EmailRegistryService

  beforeAll(async () => {
    fixture = loadZkJwtFixture()
    console.log(
      `[zkJWT test] fixture loaded: proof=${fixture.proof.length}, public_inputs=${fixture.public_inputs.length}`,
    )

    const {
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
    } = await setupTest()

    wallet = _wallet
    deployerAccount = _accounts[DEFAULT_ACCOUNT_INDEX]
    senderAccount = _accounts[RECEIVER_ACCOUNT_INDEX]
    recipientAccount = _accounts[SENDER_ACCOUNT_INDEX]
    contractService = _contractService
    node = _wallet.node

    console.log(
      `[zkJWT test] recipientAccount address: ${recipientAccount.getAddress().toString()}`,
    )
    console.log(`[zkJWT test] fixture caller:           ${fixture.public_inputs[0]}`)
    const callerMatch =
      recipientAccount.getAddress().toString().toLowerCase() ===
      fixture.public_inputs[0]!.toLowerCase()
    console.log(`[zkJWT test] caller match: ${callerMatch}`)
    if (!callerMatch) {
      console.warn(
        `[zkJWT test] WARNING: fixture caller does not match recipientAccount.\n` +
          `  Update Prover.toml caller to "${recipientAccount.getAddress()}" and regenerate fixture on mobile.`,
      )
    }

    tokenService = await TokenService.create(wallet, senderAccount, "USDC")
    const bridgeService = await TokenBridgeService.create(wallet, senderAccount, tokenService)

    const bridge = await bridgeService.deployBridge(
      senderAccount.getAddress(),
      EthAddress.ZERO,
      0n,
      { deployerAccount: senderAccount },
    )

    const tokenContract = await tokenService.deployToken("USDC", "USDC", 9, {
      minter: bridge.address,
      deployerAccount: senderAccount,
    })
    token = tokenContract.address
    tokenArtifact = await contractService.getArtifactForContract("USDC")
    tokenInstance = (await node.getContract(token)!) as ContractInstanceWithAddress

    await bridgeService.setToken(tokenContract.address, { userAccount: senderAccount })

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
    emailRegistryArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.emailRegistry,
    )
    emailRegistryInstance = (await node.getContract(
      emailRegistryAddress,
    )!) as ContractInstanceWithAddress
    await emailRegistryServer.addAudToContract(APPLE_AUD)
    const pkr = new PublicKeyRegistry()
    const publicKeys = await pkr.getPublicKeys()
    for (const key of publicKeys) {
      await emailRegistryServer.addJWK(BigInt(key.jwk_id!))
    }

    // Register the fixture's jwk_id so is_valid_jwk_id passes on-chain.
    // The fixture proof was generated from a test JWT signed with a specific
    // RSA key whose poseidon2 hash is public_inputs[5].
    const fixtureJwkId = BigInt(fixture.public_inputs[5]!)
    await emailRegistryServer.addJWK(fixtureJwkId)

    // Also register the fixture's aud_hash directly via add_aud (bypassing
    // processAud since we already have the poseidon hash from the proof).
    const fixtureAudHash = BigInt(fixture.public_inputs[3]!)
    const emailRegistry = await contractService.getContractWithArtifactAndAddress(
      emailRegistryAddress,
      wallet,
      emailRegistryArtifact,
    )
    const sendOpts = { from: deployerAccount.getAddress() }
    await emailRegistry.methods.add_aud(fixtureAudHash).send(sendOpts)

    // Verify registry entries persisted using EmailRegistryService
    emailRegistryService = new EmailRegistryService(
      // @ts-ignore — ObsidionWalletTest extends ObsidionWallet
      wallet,
      "",
      "",
      emailRegistryAddress,
    )
    const jwkValid = await emailRegistryService.isValidJwk(
      fixture.public_inputs[5]!,
      deployerAccount,
    )
    const audValid = await emailRegistryService.isAudAllowed(
      fixture.public_inputs[3]!,
      deployerAccount,
    )
    console.log(`[zkJWT test] registry check — jwk_id valid: ${jwkValid}, aud_hash valid: ${audValid}`)
    expect(jwkValid).toBe(true)
    expect(audValid).toBe(true)

    restorePatch = await patchAndCompilePaylinkEmailZk({
      tokenAddress: token.toString(),
      emailRegistryAddress: emailRegistryAddress.toString(),
    })

    const artifactJsonPath = resolve(
      __dirname,
      "../../../../contracts/src/artifacts/target/paylink_email_zk/paylink_email_zk-PaylinkEmailZk.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkEmailZk, freshArtifact)

    await wallet.setAccounts([senderAccount])

    paylinkService = new PaylinkService(
      wallet,
      senderAccount,
      tokenService,
      contractService,
      emailRegistryAddress,
    )

    const receiverSetup = await setupAdditionalPXE(node)
    recipientAccount = receiverSetup.accounts[SENDER_ACCOUNT_INDEX]
    receiverWallet = receiverSetup.wallet
    receiverTokenService = await TokenService.create(receiverWallet, recipientAccount, "USDC")
    await receiverWallet.pxe.registerContract({
      instance: tokenInstance,
      artifact: tokenArtifact,
    })
    await receiverWallet.pxe.registerContract({
      instance: emailRegistryInstance,
      artifact: emailRegistryArtifact,
    })
    await receiverWallet.setAccounts([recipientAccount])

    receiverPaylinkService = new PaylinkService(
      receiverWallet,
      recipientAccount,
      receiverTokenService,
      contractService,
      emailRegistryAddress,
    )

    const dripTx = await bridgeService.dripToken("1000", { userAccount: senderAccount })
    await dripTx.txPromise
  }, 600_000)

  afterAll(() => {
    restoreFetch()
    if (restorePatch) restorePatch()
  })

  it("deposit → claim_zk (pre-generated zkJWT proof)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.paylinkEmailZk,
      { email: "johnny@obsidion.xyz" },
    )

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: emailRegistryAddress,
        from_claimable: 0n,
        until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
      },
      DEFAULT_CONTRACTS.paylinkEmailZk,
    )

    console.log(`[zkJWT test] deposit tx: ${paylinkParams.txHash}`)

    const balanceBefore = await receiverTokenService.getBalance(recipientAccount)

    const vkeyFields = vkBase64ToFields(fixture.vk_base64)
    const vkeyHashBigint = vkeyHash(vkeyFields)
    console.log(`[zkJWT test] vkey hash: ${vkeyHashBigint}`)
    const proofFields = fixture.proof.map((hex) => Fr.fromHexString(hex))

    // Pre-claim diagnostics: verify all public_inputs and registry state
    const labels = ["caller", "email_hash", "pre_email_hash", "aud_hash", "iat", "jwk_id"]
    for (let i = 0; i < 6; i++) {
      console.log(`[zkJWT test] public_inputs[${i}] (${labels[i]}): ${fixture.public_inputs[i]}`)
    }
    expect(fixture.public_inputs).toHaveLength(6)
    expect(fixture.public_inputs[5]).toBeDefined()

    const preClaimJwkValid = await emailRegistryService.isValidJwk(
      fixture.public_inputs[5]!,
      recipientAccount,
    )
    const preClaimAudValid = await emailRegistryService.isAudAllowed(
      fixture.public_inputs[3]!,
      recipientAccount,
    )
    console.log(`[zkJWT test] pre-claim registry — jwk_id valid: ${preClaimJwkValid}, aud_hash valid: ${preClaimAudValid}`)
    expect(preClaimJwkValid).toBe(true)
    expect(preClaimAudValid).toBe(true)

    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.paylinkEmailZk,
      paylinkParams,
      {
        zkProof: {
          vkey: vkeyFields,
          proof: proofFields,
          public_inputs: fixture.public_inputs,
        },
      },
    )
    await claimResult.txHash
    await claimResult.txPromise

    const balanceAfter = await receiverTokenService.getBalance(recipientAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)
  }, 300_000)
})
