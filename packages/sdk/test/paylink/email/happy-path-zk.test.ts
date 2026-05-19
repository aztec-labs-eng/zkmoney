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
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { ContractArtifact, loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { AztecNode } from "@aztec/aztec.js/node"
import { readFileSync } from "fs"
import { resolve } from "path"
import { parseUnits } from "viem"
import { EthAddress as TeeEthAddress } from "@aztec/foundation/eth-address"
import { LocalTeeSigner } from "@oxide/tee/signer.js"
import { buildSpendMetadata } from "@oxide/oxide-client/spend_metadata.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"

import {
  DEFAULT_ACCOUNT_INDEX,
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  setupAdditionalPXE,
  setupTest,
  restoreFetch,
  GOOGLE_CLIENT_ID,
  APPLE_AUD,
  getChainTimestamp,
  waitForPaylinkDepositMined,
} from "../../utils"
import { patchAndCompilePaylinkEmailZk } from "../../utils/patchPaylinkEmailZk"
import {
  registerFixtureRegistryEntries,
  toZkProofClaimInput,
  type ZkJwtFixture,
} from "../../utils/zkJwtFixtureHelpers"
import { ensureZkJwtFixtureForCaller } from "../../utils/generateZkJwtFixture"
import { ContractService, DEFAULT_CONTRACTS, TokenService } from "../../../src"
import { PaylinkService } from "../../../src/services/PaylinkService"
import { EmailRegistryService } from "../../../src/services/EmailRegistryService"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { EmailRegistryServer } from "../../../../backend/email-registry/src/services/EmailRegistryServer"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { PublicKeyRegistry } from "../../../src/email"
import { L1_CHAIN_ID } from "@obsidion/core/constants"
import {
  initializePortalAndRegisterTeeForAssertedToken,
  l1DepositAndClaimPrivateBalance,
  tryDeploySandboxTeePortalStack,
  type SandboxTeePortalStack,
} from "../../utils/assertedTokenOxideSandbox"

const __dirname = resolve(import.meta.url.replace("file://", ""), "..")

describe("PaylinkEmailZk: deposit → claim_zk", () => {
  let wallet: ObsidionWalletTest
  let deployerAccount: BaseAccount
  let senderAccount: BaseAccount
  let recipientAccount: BaseAccount
  let contractService: ContractService
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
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
  let teeSigner: LocalTeeSigner
  let oxideStack: SandboxTeePortalStack | null
  let resolveSpendMetadata: SpendMetadataResolver

  beforeAll(async () => {
    const {
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      sponsoredFeePaymentMethod: _sponsoredFeePaymentMethod,
    } = await setupTest()

    wallet = _wallet
    deployerAccount = _accounts[DEFAULT_ACCOUNT_INDEX]
    senderAccount = _accounts[RECEIVER_ACCOUNT_INDEX]
    recipientAccount = _accounts[SENDER_ACCOUNT_INDEX]
    contractService = _contractService
    sponsoredFeePaymentMethod = _sponsoredFeePaymentMethod
    node = _wallet.node

    // Bind the fixture to this recipient; regenerates via nargo + bb.js if the
    // on-disk fixture is stale (different caller than _accounts[SENDER_ACCOUNT_INDEX]).
    fixture = await ensureZkJwtFixtureForCaller(recipientAccount.getAddress().toString())
    console.log(
      `[zkJWT test] fixture caller=${fixture.public_inputs[0]} proof=${fixture.proof.length} public_inputs=${fixture.public_inputs.length}`,
    )

    // ─── AssertedToken oxide-stack bootstrap (mirrors tokenEvent.test.ts) ───
    // Required: AssertedToken's spend pipeline runs through oxide submit() with
    // TEE-signed capsules. Without portal init + registerTeeSigner the inner
    // `transfer_private_to_private` notes won't validate PXE-side.
    const rollupVersion = BigInt((await wallet.node.getNodeInfo()).rollupVersion)
    teeSigner = await LocalTeeSigner.random({
      l1Portal: TeeEthAddress.ZERO,
      l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
      l2Bridge: AztecAddress.ZERO,
      rollupVersion,
    })

    oxideStack = await tryDeploySandboxTeePortalStack(wallet.node, teeSigner)
    if (!oxideStack) {
      throw new Error(
        "Paylink-email zk test requires Anvil on L1 (same host as `aztec start --local-network`). " +
          "Could not reach L1 RPC — need TEEPortal deploy + registerTeeSigner + L1 deposit → L2 claim funding.",
      )
    }

    // Schnorr-fixture spend resolver — sender side spends its own balance notes.
    // Re-used for `tokenService.sendToken`-style flows and `paylinkService.createPaylinkContract`.
    const accountsData = await getInitialTestAccountsData()
    resolveSpendMetadata = async (nullified) => {
      const accountData = accountsData.find((account) => account.address.equals(nullified.owner))
      if (!accountData) {
        throw new Error(`No test account data for nullified note owner ${nullified.owner}`)
      }
      return buildSpendMetadata({
        secret: accountData.secret,
        salt: accountData.salt,
        signingKey: accountData.signingKey,
        creationTxHash: nullified.creationTxHash,
      })
    }

    // Deploy AssertedToken; deployer = sender so it can hold the minted note
    // post-bridge-claim. Decimals=9 for USDC parity with the legacy test.
    tokenService = await TokenService.create(wallet, senderAccount, "USDC", undefined, teeSigner)
    const portalEth = EthAddress.fromString(oxideStack.l1Deployment.tokenPortal)
    const tokenContract = await tokenService.deployToken(
      portalEth,
      "USD Coin",
      "USDC",
      9,
      senderAccount.getAddress(),
      senderAccount.getAddress(),
      { deployerAccount: senderAccount },
    )
    token = tokenContract.address
    tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.assertedToken)
    tokenInstance = (await node.getContract(token)!) as ContractInstanceWithAddress

    // Bind the TEE signer to the deployed token + portal addresses so
    // signTokenOperation picks up the right L1Portal/L2Bridge tuple.
    teeSigner = teeSigner.withBridgeContext({
      l1Portal: TeeEthAddress.fromString(oxideStack.l1Deployment.tokenPortal),
      l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
      l2Bridge: tokenContract.address,
      rollupVersion,
    })
    tokenService.setTeeSigner(teeSigner)

    await contractService.setContractAddress(DEFAULT_CONTRACTS.assertedToken, tokenContract.address)

    const bridgeArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.assertedToken,
    )
    await initializePortalAndRegisterTeeForAssertedToken({
      teeSigner,
      oxideStack,
      l2BridgeAddress: tokenContract.address,
      wallet,
      relayerAccount: senderAccount,
      feePaymentMethod: sponsoredFeePaymentMethod,
      bridgeArtifact,
    })

    // Fund the sender via L1 deposit → L2 claim. Replaces the legacy
    // `bridgeService.dripToken("1000")` faucet (which now throws on the
    // consolidated AssertedToken bridge).
    const senderBridgeSharedSecret = Fr.random()
    await l1DepositAndClaimPrivateBalance({
      oxideStack,
      wallet,
      feePaymentMethod: sponsoredFeePaymentMethod,
      claimSender: senderAccount,
      recipient: senderAccount.getAddress(),
      amount: parseUnits("1000", 9),
      sharedSecretFr: senderBridgeSharedSecret,
      l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
      teeSigner,
      tokenContract,
    })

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

    await registerFixtureRegistryEntries({
      emailRegistryServer,
      contractService,
      wallet,
      emailRegistryAddress,
      emailRegistryArtifact,
      deployerAccount,
      fixture,
    })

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
    console.log(
      `[zkJWT test] registry check — jwk_id valid: ${jwkValid}, aud_hash valid: ${audValid}`,
    )
    expect(jwkValid).toBe(true)
    expect(audValid).toBe(true)

    restorePatch = await patchAndCompilePaylinkEmailZk({
      tokenAddress: token.toString(),
      emailRegistryAddress: emailRegistryAddress.toString(),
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
      emailRegistryAddress,
    )

    const receiverSetup = await setupAdditionalPXE(node)
    recipientAccount = receiverSetup.accounts[SENDER_ACCOUNT_INDEX]
    receiverWallet = receiverSetup.wallet
    receiverTokenService = await TokenService.create(
      receiverWallet,
      recipientAccount,
      "USDC",
      undefined,
      teeSigner,
    )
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
  }, 600_000)

  afterAll(() => {
    restoreFetch()
    if (restorePatch) restorePatch()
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
        registry_address: emailRegistryAddress,
        from_claimable: 0n,
        until_claimable: BigInt((await getChainTimestamp(node as any)) + 86400),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { resolveSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    console.log(`[zkJWT test] deposit tx: ${paylinkParams.txHash}`)

    const balanceBefore = await receiverTokenService.getBalance(recipientAccount)

    expect(fixture.public_inputs).toHaveLength(6)
    const preClaimJwkValid = await emailRegistryService.isValidJwk(
      fixture.public_inputs[5]!,
      recipientAccount,
    )
    const preClaimAudValid = await emailRegistryService.isAudAllowed(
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
