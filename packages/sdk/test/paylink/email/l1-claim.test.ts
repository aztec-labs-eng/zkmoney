/**
 * PaylinkEmail.claim_to_l1: email-locked claim straight to an Ethereum address.
 *
 * The zkJWT proof's `caller` public input is the L1 recipient, so the login nonce commits to the
 * destination. Proofs here are generated with `persist: false` so this suite never clobbers the
 * shared `test/fixtures/zkjwt/fixture.json` the other email suites are bound to.
 *
 * Prerequisites: aztec start --local-network + Anvil on L1_RPC_URL.LOCAL
 */

import { beforeAll, afterAll, it, describe, expect } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecNode } from "@aztec/aztec.js/node"
import { ContractArtifact, loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { TxHash } from "@aztec/stdlib/tx"
import { readFileSync } from "fs"
import { resolve } from "path"
import { poseidon2Hash } from "@zkpassport/poseidon2"

import {
  DEFAULT_ACCOUNT_INDEX,
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  setupAdditionalPXE,
  restoreFetch,
  GOOGLE_CLIENT_ID,
  APPLE_AUD,
  getChainTimestamp,
  waitForPaylinkDepositMined,
} from "../../utils"
import { setupOxideTokenSandbox, type OxideTokenSandbox } from "../../utils/oxideTokenSandbox"
import {
  fixtureVkeyHash,
  registerFixtureRegistryEntries,
  vkBase64ToFields,
  type ZkJwtFixture,
} from "../../utils/zkJwtFixtureHelpers"
import { generateZkJwtFixtureForCaller } from "../../utils/generateZkJwtFixture"
import {
  escrowBalance,
  readPublishedL1Claim,
  reconstructEscrowForClaim,
  submitEscrowOuterCall,
  waitForBalance,
  ZERO_TIPS,
  type L1ClaimTips,
} from "../../utils/paylinkL1Claim"
import { ContractService, DEFAULT_CONTRACTS, TokenService } from "../../../src"
import { PaylinkService, type PaylinkParams } from "../../../src/services/PaylinkService"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { OidcKeyRegistryServer } from "../../../../backend/oidc-jwk-cron/src/services/OidcKeyRegistryServer"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../../../src/oxide/index.js"

const __dirname = resolve(import.meta.url.replace("file://", ""), "..")

const L1_RECIPIENT = EthAddress.fromString("0x2222222222222222222222222222222222222222")
const EMAIL = "johnny@obsidion.xyz"
const AMOUNT = 1_000_000n
// Older than PaylinkEmail's iat freshness window (14 days).
const STALE_IAT_SECONDS = Math.floor(Date.now() / 1000) - 20 * 24 * 60 * 60

describe("PaylinkEmail: claim_to_l1", () => {
  let sandbox: OxideTokenSandbox
  let wallet: ObsidionWalletTest
  let deployerAccount: BaseAccount
  let senderAccount: BaseAccount
  let recipientAccount: BaseAccount
  let contractService: ContractService
  let token: AztecAddress
  let tokenService: TokenService
  let node: AztecNode
  let paylinkService: PaylinkService
  let oidcKeyRegistryAddress: AztecAddress
  let receiverWallet: ObsidionWalletTest
  let receiverTokenService: TokenService
  let receiverPaylinkService: PaylinkService
  let fixture: ZkJwtFixture
  let staleFixture: ZkJwtFixture
  let resolveSpendMetadata: SpendMetadataResolver
  let resolveDepositSpendMetadata: DepositSpendMetadataResolver

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({
      relayerAccountIndex: RECEIVER_ACCOUNT_INDEX,
      holderAccountIndex: RECEIVER_ACCOUNT_INDEX,
      initialFundHuman: "1000",
    })
    wallet = sandbox.wallet
    contractService = sandbox.contractService
    tokenService = sandbox.tokenService
    resolveSpendMetadata = sandbox.resolveSpendMetadata
    resolveDepositSpendMetadata = sandbox.resolveDepositSpendMetadata
    node = sandbox.node
    deployerAccount = sandbox.accounts[DEFAULT_ACCOUNT_INDEX]!
    senderAccount = sandbox.accounts[RECEIVER_ACCOUNT_INDEX]!

    // One-off proofs bound to the L1 recipient. Never persisted: the shared fixture stays bound
    // to the L2 account the other email suites claim from.
    fixture = await generateZkJwtFixtureForCaller(L1_RECIPIENT.toString(), { persist: false })
    staleFixture = await generateZkJwtFixtureForCaller(L1_RECIPIENT.toString(), {
      iatSeconds: STALE_IAT_SECONDS,
      persist: false,
    })

    token = sandbox.tokenContract.address
    const tokenArtifact: ContractArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.oxideToken,
    )
    const tokenInstance = (await node.getContract(token)) as ContractInstanceWithAddress

    const networkID = poseidon2Hash([BigInt(await wallet.node.getBlockNumber())])
    const registryServer = new OidcKeyRegistryServer(
      // @ts-ignore
      wallet,
      deployerAccount,
      networkID.toString(),
      contractService,
    )
    const registryContract = await registryServer.deployOidcKeyRegistryAndInitialize(
      GOOGLE_CLIENT_ID,
    )
    oidcKeyRegistryAddress = registryContract.address
    const registryArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.oidcKeyRegistry,
    )
    const registryInstance = (await node.getContract(
      oidcKeyRegistryAddress,
    )!) as ContractInstanceWithAddress
    await registryServer.addAudToContract(APPLE_AUD)
    await registerFixtureRegistryEntries({
      registryServer,
      contractService,
      wallet,
      oidcKeyRegistryAddress,
      registryArtifact,
      deployerAccount,
      fixture,
    })

    const artifactJsonPath = resolve(
      __dirname,
      "../../../../contracts/src/artifacts/target/paylink_email/paylink_email-PaylinkEmail.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkEmail, freshArtifact)

    await wallet.setAccounts([senderAccount])
    paylinkService = new PaylinkService(
      wallet,
      senderAccount,
      tokenService,
      contractService,
      oidcKeyRegistryAddress,
      sandbox.teeSigner,
    )

    // Enforce recursive zkJWT verification, including the destination-binding negative case.
    const receiverSetup = await setupAdditionalPXE(node, undefined, { proverEnabled: true })
    recipientAccount = receiverSetup.accounts[SENDER_ACCOUNT_INDEX]!
    receiverWallet = receiverSetup.wallet
    receiverTokenService = await TokenService.create(
      receiverWallet,
      recipientAccount,
      token,
      sandbox.teeSigner,
    )
    await receiverWallet.pxe.registerContractClass(tokenArtifact)
    await receiverWallet.pxe.registerContract(tokenInstance)
    await receiverWallet.pxe.registerContractClass(registryArtifact)
    await receiverWallet.pxe.registerContract(registryInstance)
    await receiverWallet.setAccounts([recipientAccount])
    receiverPaylinkService = new PaylinkService(
      receiverWallet,
      recipientAccount,
      receiverTokenService,
      contractService,
      oidcKeyRegistryAddress,
      sandbox.teeSigner,
    )
  }, 900_000)

  afterAll(() => {
    restoreFetch()
  })

  async function createEmailPaylink(email: string = EMAIL) {
    const balanceBefore = await tokenService.getBalance(senderAccount)
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email,
    })
    const params = await paylinkService.createPaylinkContract(
      {
        amount: AMOUNT,
        hash: commitment,
        token,
        registry_address: oidcKeyRegistryAddress,
        vkey_hash: fixtureVkeyHash(fixture),
        window: {
          fromClaimable: 0n,
          untilClaimable: BigInt((await getChainTimestamp(node)) + 86400),
          refundableUntil: 0n,
        },
        masterSecret: Fr.random(),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { resolveSpendMetadata, resolveDepositSpendMetadata },
    )
    await waitForPaylinkDepositMined(node, params)
    await waitForBalance(tokenService, senderAccount, balanceBefore - AMOUNT)
    return params
  }

  async function claimToL1(
    params: PaylinkParams,
    proof: ZkJwtFixture,
    l1Recipient: EthAddress,
    tips: L1ClaimTips = ZERO_TIPS,
  ): Promise<{ txHash: TxHash; instance: ContractInstanceWithAddress }> {
    const {
      escrow,
      instance,
      resolveSpendMetadata: resolveEscrowSpend,
    } = await reconstructEscrowForClaim(
      receiverPaylinkService,
      DEFAULT_CONTRACTS.paylinkEmail,
      params,
    )
    const [, emailHash, preEmailHash, audHash, iat, jwkId, hIss] = proof.public_inputs.map((hex) =>
      Fr.fromHexString(hex),
    )
    const txHash = await submitEscrowOuterCall({
      sandbox,
      claimerWallet: receiverWallet,
      claimerTokenService: receiverTokenService,
      claimer: recipientAccount.getAddress(),
      instance,
      interaction: escrow.methods.claim_to_l1!(
        vkBase64ToFields(proof.vk_base64),
        proof.proof.map((hex) => Fr.fromHexString(hex)),
        emailHash,
        preEmailHash,
        audHash,
        iat,
        jwkId,
        hIss,
        l1Recipient,
        tips.processorTip,
        tips.proverTip,
      ),
      resolveSpendMetadata: resolveEscrowSpend,
    })
    return { txHash, instance }
  }

  async function isClaimed(params: PaylinkParams) {
    return receiverPaylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkEmail,
      params.initHash,
      params.secret,
      params.taggingPublicKey,
    )
  }

  it("burns the escrow to the L1 address bound in the proof", async () => {
    expect(Fr.fromHexString(fixture.public_inputs[0]!).toBigInt()).toBe(
      L1_RECIPIENT.toField().toBigInt(),
    )
    const params = await createEmailPaylink()
    expect(await isClaimed(params)).toBe(false)

    const { txHash, instance } = await claimToL1(params, fixture, L1_RECIPIENT)

    expect(await isClaimed(params)).toBe(true)
    const published = await readPublishedL1Claim(node, txHash, token, sandbox.teeSigner)
    expect(published).toHaveLength(1)
    const w = published[0]!
    expect(w.l1Recipient.toString().toLowerCase()).toBe(L1_RECIPIENT.toString().toLowerCase())
    expect(w.amount).toBe(AMOUNT)
    expect(w.signedByEnclave).toBe(true)

    expect(
      await escrowBalance(receiverTokenService, instance.address, recipientAccount.getAddress()),
    ).toBe(0n)

    await expect(claimToL1(params, fixture, L1_RECIPIENT)).rejects.toThrow()
  }, 600_000)

  it("rejects a genuine proof for A when the contract is asked to burn to B", async () => {
    const params = await createEmailPaylink()
    // Deliberately bypass the SDK guard: the real recursive verifier must enforce this.
    await expect(
      claimToL1(
        params,
        fixture,
        EthAddress.fromString("0x3333333333333333333333333333333333333333"),
      ),
    ).rejects.toThrow()
    expect(await isClaimed(params)).toBe(false)
    await claimToL1(params, fixture, L1_RECIPIENT)
    expect(await isClaimed(params)).toBe(true)
  }, 900_000)

  it("rejects a proof for an email other than the committed one", async () => {
    const params = await createEmailPaylink("someone-else@obsidion.xyz")
    await expect(claimToL1(params, fixture, L1_RECIPIENT)).rejects.toThrow()
    expect(await isClaimed(params)).toBe(false)
  }, 300_000)

  it("rejects a zero L1 recipient without consuming the note", async () => {
    const params = await createEmailPaylink()
    await expect(claimToL1(params, fixture, EthAddress.ZERO)).rejects.toThrow(
      /l1 recipient required/,
    )
    expect(await isClaimed(params)).toBe(false)
  }, 300_000)

  it("rejects a stale login token", async () => {
    const params = await createEmailPaylink()
    await expect(claimToL1(params, staleFixture, L1_RECIPIENT)).rejects.toThrow()
    expect(await isClaimed(params)).toBe(false)
  }, 300_000)
})
