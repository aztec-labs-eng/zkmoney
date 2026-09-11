/**
 * PaylinkEmail: deposit → claim_zk (pre-generated zkJWT proof)
 *
 * Uses PaylinkService.createPaylinkContract + claimPaylink to exercise the
 * full service flow (same as happy-path.test.ts for paylink_email).
 *
 * Fixture lives at test/fixtures/zkjwt/fixture.json. `ensureZkJwtFixtureForCaller`
 * checks that `public_inputs[0]` matches the recipient's account address and
 * regenerates it (build JWT → nargo compile/execute → bb.js UltraHonkBackend prove)
 * if not. First run or after a sandbox reset pays the ~30-60s prove cost once;
 * subsequent runs are cache hits.
 *
 * Prerequisites: aztec start (sandbox)
 */

import { beforeAll, afterAll, it, describe, expect } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/aztec.js/addresses"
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
  restoreFetch,
  GOOGLE_CLIENT_ID,
  APPLE_AUD,
  getChainTimestamp,
  waitForPaylinkDepositMined,
} from "../../utils"
import { setupOxideTokenSandbox } from "../../utils/oxideTokenSandbox"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../../../src/oxide/index.js"
import {
  registerFixtureRegistryEntries,
  deployEmailProofRegistry,
  toZkProofClaimInput,
  type ZkJwtFixture,
} from "../../utils/zkJwtFixtureHelpers"
import { ensureZkJwtFixtureForCaller } from "../../utils/generateZkJwtFixture"
import { ContractService, DEFAULT_CONTRACTS, TokenService } from "../../../src"
import { PaylinkService } from "../../../src/services/PaylinkService"
import { OidcKeyRegistryService } from "../../../src/services/OidcKeyRegistryService"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { OidcKeyRegistryServer } from "../../../../backend/oidc-jwk-cron/src/services/OidcKeyRegistryServer"
import { poseidon2Hash } from "@zkpassport/poseidon2"

const __dirname = resolve(import.meta.url.replace("file://", ""), "..")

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
  let oidcKeyRegistryAddress: AztecAddress
  let receiverWallet: ObsidionWalletTest
  let receiverTokenService: TokenService
  let receiverPaylinkService: PaylinkService
  let tokenInstance: ContractInstanceWithAddress
  let tokenArtifact: ContractArtifact
  let registryInstance: ContractInstanceWithAddress
  let registryArtifact: ContractArtifact
  let proofRegistry: Awaited<ReturnType<typeof deployEmailProofRegistry>>
  let fixture: ZkJwtFixture
  let oidcKeyRegistryService: OidcKeyRegistryService
  let resolveSpendMetadata: SpendMetadataResolver
  let resolveDepositSpendMetadata: DepositSpendMetadataResolver
  let teeSigner: Awaited<ReturnType<typeof setupOxideTokenSandbox>>["teeSigner"]

  beforeAll(async () => {
    // Depositor is `accounts[RECEIVER_ACCOUNT_INDEX]` (= 2) per this test's
    // naming. Fund that account by aligning the sandbox's relayer/holder
    // indices.
    const sandbox = await setupOxideTokenSandbox({
      relayerAccountIndex: RECEIVER_ACCOUNT_INDEX,
      holderAccountIndex: RECEIVER_ACCOUNT_INDEX,
      initialFundHuman: "1000",
    })
    wallet = sandbox.wallet
    contractService = sandbox.contractService
    tokenService = sandbox.tokenService
    resolveSpendMetadata = sandbox.resolveSpendMetadata
    resolveDepositSpendMetadata = sandbox.resolveDepositSpendMetadata
    teeSigner = sandbox.teeSigner
    node = sandbox.node
    deployerAccount = sandbox.accounts[DEFAULT_ACCOUNT_INDEX]!
    senderAccount = sandbox.accounts[RECEIVER_ACCOUNT_INDEX]!
    recipientAccount = sandbox.accounts[SENDER_ACCOUNT_INDEX]!

    // Bind the fixture to this recipient; regenerates via nargo + bb.js if the
    // on-disk fixture is stale (different caller than _accounts[SENDER_ACCOUNT_INDEX]).
    fixture = await ensureZkJwtFixtureForCaller(recipientAccount.getAddress().toString())
    console.log(
      `[zkJWT test] fixture caller=${fixture.public_inputs[0]} proof=${fixture.proof.length} public_inputs=${fixture.public_inputs.length}`,
    )

    const tokenContract = sandbox.tokenContract
    token = tokenContract.address
    tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.oxideToken)
    tokenInstance = (await node.getContract(token)) as ContractInstanceWithAddress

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
    registryArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.oidcKeyRegistry,
    )
    registryInstance = (await node.getContract(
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
    proofRegistry = await deployEmailProofRegistry({ contractService, wallet, deployerAccount, fixture })

    oidcKeyRegistryService = new OidcKeyRegistryService(
      // @ts-ignore — ObsidionWalletTest extends ObsidionWallet
      wallet,
      oidcKeyRegistryAddress,
    )
    const jwkValid = await oidcKeyRegistryService.isValidJwk(
      fixture.public_inputs[5]!,
      deployerAccount,
      fixture.public_inputs[6]!,
    )
    const audValid = await oidcKeyRegistryService.isAudAllowed(
      fixture.public_inputs[3]!,
      deployerAccount,
    )
    console.log(
      `[zkJWT test] registry check — jwk_id valid: ${jwkValid}, aud_hash valid: ${audValid}`,
    )
    expect(jwkValid).toBe(true)
    expect(audValid).toBe(true)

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
      teeSigner,
    )

    const receiverSetup = await setupAdditionalPXE(node)
    recipientAccount = receiverSetup.accounts[SENDER_ACCOUNT_INDEX]
    receiverWallet = receiverSetup.wallet
    receiverTokenService = await TokenService.create(
      receiverWallet,
      recipientAccount,
      token,
      teeSigner,
    )
    await receiverWallet.pxe.registerContractClass(tokenArtifact)
    await receiverWallet.pxe.registerContract(tokenInstance)
    await receiverWallet.pxe.registerContractClass(registryArtifact)
    await receiverWallet.pxe.registerContract(registryInstance)
    await receiverWallet.registerContract(proofRegistry.instance, proofRegistry.artifact)
    await receiverWallet.setAccounts([recipientAccount])

    receiverPaylinkService = new PaylinkService(
      receiverWallet,
      recipientAccount,
      receiverTokenService,
      contractService,
      oidcKeyRegistryAddress,
      teeSigner,
    )
  }, 600_000)

  afterAll(() => {
    restoreFetch()
  })

  it("deposit → claim_zk (pre-generated zkJWT proof)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: "johnny@obsidion.xyz",
    })

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: oidcKeyRegistryAddress,
        proof_registry_address: proofRegistry.address,
        from_claimable: 0n,
        until_claimable: BigInt((await getChainTimestamp(node)) + 86400),
        masterSecret: Fr.random(),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { resolveSpendMetadata, resolveDepositSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    console.log(`[zkJWT test] deposit tx: ${paylinkParams.txHash}`)

    const balanceBefore = await receiverTokenService.getBalance(recipientAccount)

    expect(fixture.public_inputs).toHaveLength(7)
    const preClaimJwkValid = await oidcKeyRegistryService.isValidJwk(
      fixture.public_inputs[5]!,
      recipientAccount,
      fixture.public_inputs[6]!,
    )
    const preClaimAudValid = await oidcKeyRegistryService.isAudAllowed(
      fixture.public_inputs[3]!,
      recipientAccount,
    )
    expect(preClaimJwkValid).toBe(true)
    expect(preClaimAudValid).toBe(true)

    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams,
      toZkProofClaimInput(fixture),
    )
    await claimResult.txHash
    await claimResult.txPromise

    const balanceAfter = await receiverTokenService.getBalance(recipientAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)
  }, 300_000)
})
