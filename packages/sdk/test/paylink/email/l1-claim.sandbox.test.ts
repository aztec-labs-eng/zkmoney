/**
 * PaylinkEmail.claim_to_l1: email-locked claim straight to an Ethereum address.
 *
 * The zkJWT proof's `caller` public input is `paylinkL1Caller(payout)` — the executor and the user
 * payload naming the L1 recipient — so the login nonce commits to the destination. Proofs here are generated with `persist: false` so this suite never clobbers the
 * shared `test/fixtures/zkjwt/fixture.json` the other email suites are bound to.
 *
 * Prerequisites: aztec start --local-network + Anvil on L1_RPC_URL.LOCAL
 */

import { beforeAll, afterAll, it, describe, expect } from "vitest"
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import { type AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { type ContractArtifact, loadContractArtifact } from "@aztec-labs/stdlib/abi"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import type { ContractInstanceWithAddress } from "@aztec-labs/aztec.js/contracts"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { readFileSync } from "fs"
import { resolve } from "path"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"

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
} from "../../utils/index.js"
import {
  setupOxideTokenSandbox,
  type OxideTokenSandbox,
} from "../../utils/oxide/oxideTokenSandbox.js"
import {
  fixtureVkeyHash,
  registerFixtureRegistryEntries,
  vkBase64ToFields,
  type ZkJwtFixture,
} from "../../utils/jwt/zkJwtFixtureHelpers.js"
import { generateZkJwtFixtureForCaller } from "../../utils/jwt/generateZkJwtFixture.js"
import {
  escrowBalance,
  escrowInstance,
  readEscrowL1Claim,
  waitForBalance,
  ZERO_TIPS,
  type L1ClaimTips,
} from "../../utils/paylink/paylinkL1Claim.js"
import {
  type ContractService,
  DEFAULT_CONTRACTS,
  TokenService,
  paylinkL1Caller,
  stablecoinUserPayload,
} from "../../../src/index.js"
import { PaylinkService, type PaylinkParams } from "../../../src/services/paylink/PaylinkService.js"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import { OidcKeyRegistryServer } from "../../../src/services/oidc/OidcKeyRegistryServer.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../../../src/oxide/index.js"

const __dirname = resolve(import.meta.url.replace("file://", ""), "..")

const L1_RECIPIENT = EthAddress.fromString("0x2222222222222222222222222222222222222222")
const EMAIL = "johnny@obsidion.xyz"
// Above WITHDRAW_RELAYER_TIP, which the executor pays out of the burn.
const AMOUNT = 10n ** 18n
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
  let caller: Fr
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

    // One-off proofs bound to the L1 payout. Never persisted: the shared fixture stays bound
    // to the L2 account the other email suites claim from.
    const executor = sandbox.withdrawal.tuple?.stablecoinWithdrawalExecutor
    if (!executor)
      throw new Error("The sandbox withdrawal deployment has no stablecoin withdrawal executor")
    caller = await paylinkL1Caller({
      executor: EthAddress.fromString(executor),
      userPayload: stablecoinUserPayload(L1_RECIPIENT),
    })
    fixture = await generateZkJwtFixtureForCaller(caller.toString(), { persist: false })
    staleFixture = await generateZkJwtFixtureForCaller(caller.toString(), {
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
      wallet as never,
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
    const receiverSetup = await setupAdditionalPXE(wallet, undefined, { proverEnabled: true })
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
    const instance = await escrowInstance(receiverPaylinkService, params)
    const result = await receiverPaylinkService.claimPaylinkToL1(params, {
      l1Recipient,
      withdrawal: sandbox.withdrawal,
      ...tips,
      zkProof: {
        vkey: vkBase64ToFields(proof.vk_base64),
        proof: proof.proof,
        public_inputs: proof.public_inputs,
      },
    })
    const { txHash } = await result.txPromise
    return { txHash: TxHash.fromString(txHash), instance }
  }

  async function isClaimed(params: PaylinkParams) {
    return receiverPaylinkService.isPaylinkClaimed(params)
  }

  it("burns the escrow to the L1 address bound in the proof", async () => {
    expect(Fr.fromHexString(fixture.public_inputs[0]!).toBigInt()).toBe(caller.toBigInt())
    const params = await createEmailPaylink()
    expect(await isClaimed(params)).toBe(false)

    const { txHash, instance } = await claimToL1(params, fixture, L1_RECIPIENT)

    expect(await isClaimed(params)).toBe(true)
    const published = await readEscrowL1Claim(sandbox, txHash, params, receiverWallet)
    expect(published).toHaveLength(1)
    const w = published[0]!
    expect(w.recipient.toString().toLowerCase()).toBe(L1_RECIPIENT.toString().toLowerCase())
    expect(w.amount).toBe(AMOUNT)
    expect(w.relayerTip).toBe(WITHDRAW_RELAYER_TIP)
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

  // The SDK refuses a payout the proof is not bound to before anything is built.
  it("rejects a recipient other than the proof's without consuming the note", async () => {
    const params = await createEmailPaylink()
    await expect(
      claimToL1(
        params,
        fixture,
        EthAddress.fromString("0x3333333333333333333333333333333333333333"),
      ),
    ).rejects.toThrow(/not bound to the withdrawal payout/)
    expect(await isClaimed(params)).toBe(false)
  }, 300_000)

  it("rejects a stale login token", async () => {
    const params = await createEmailPaylink()
    await expect(claimToL1(params, staleFixture, L1_RECIPIENT)).rejects.toThrow()
    expect(await isClaimed(params)).toBe(false)
  }, 300_000)
})
