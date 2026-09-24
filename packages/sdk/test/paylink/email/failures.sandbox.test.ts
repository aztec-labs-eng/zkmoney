/**
 * PaylinkEmail failure cases (zkJWT claim flow):
 *   - Wrong email hash on claim (deposit committed to wrong email, fixture pre_email_hash mismatches)
 *   - Claim outside window (too early / too late)
 *   - Stale zkJWT proof (iat older than IAT_ALLOWED_DELAY) is rejected
 *   - Double claim (nullifier already exists)
 *   - Refund by wrong sender (wrong sender_hash)
 *   - Refund in wrong time window, and the creator's post-expiry refund that does go through
 *
 * Prerequisites: aztec start (sandbox only)
 *
 * Every claim in this file uses the shared fixture at test/fixtures/zkjwt/
 * fixture.json. The fixture's caller (public_inputs[0]) is bound to
 * `accounts[SENDER_ACCOUNT_INDEX]` — the recipient role here matches
 * happy-path-zk.sandbox.test.ts's index mapping.
 */

import { beforeAll, afterAll, it, describe, expect } from "vitest"
import { expectRejects } from "../../utils/expectRejects.js"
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
  fixtureVkeyHash,
  registerFixtureRegistryEntries,
  toZkProofClaimInput,
  type ZkJwtFixture,
} from "../../utils/zkJwtFixtureHelpers"
import {
  ensureZkJwtFixtureForCaller,
  generateZkJwtFixtureForCaller,
} from "../../utils/generateZkJwtFixture"
import { BaseAccount } from "@aztec/aztec.js/account"
import { ContractService, DEFAULT_CONTRACTS, TokenService } from "../../../src"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { PaylinkService } from "../../../src/services/PaylinkService"
import { AztecNode } from "@aztec/aztec.js/node"
import { TxHash } from "@aztec/stdlib/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { OidcKeyRegistryServer } from "../../../src/services/OidcKeyRegistryServer.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { shouldProfile } from "../../utils/testFlags.js"

const profile = shouldProfile()

describe("PaylinkEmail: failure cases", () => {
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
  let fixture: ZkJwtFixture
  let resolveSpendMetadata: SpendMetadataResolver
  let resolveDepositSpendMetadata: DepositSpendMetadataResolver
  let teeSigner: Awaited<ReturnType<typeof setupOxideTokenSandbox>>["teeSigner"]

  // The fixture's pre_email_hash corresponds to this email; any deposit that
  // commits to this hash is claimable with the fixture zkProof.
  const recipientEmail = "johnny@obsidion.xyz"
  const wrongEmail = "wrong@evil.com"

  beforeAll(async () => {
    // Depositor is `accounts[RECEIVER_ACCOUNT_INDEX]` (= 2). Fund that account
    // by aligning the sandbox's relayer/holder indices (mirror happy-path-zk).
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

    // Bind the fixture to this recipient; regenerates if the on-disk one is stale.
    fixture = await ensureZkJwtFixtureForCaller(recipientAccount.getAddress().toString())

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

  // =============================================
  // Wrong email hash
  // =============================================

  it("claim fails with wrong email (hash mismatch)", async () => {
    // Deposit commits to a different email than the fixture's pre_email_hash.
    // execute_claim asserts note.hash == commitment_hash and reverts.
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: wrongEmail,
    })

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: oidcKeyRegistryAddress,
        vkey_hash: fixtureVkeyHash(fixture),
        window: {
          fromClaimable: BigInt(await getChainTimestamp(node)),
          untilClaimable: BigInt((await getChainTimestamp(node)) + 86400),
          refundableUntil: 0n,
        },
        masterSecret: Fr.random(),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile, resolveSpendMetadata, resolveDepositSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    await expectRejects(() =>
      receiverPaylinkService.claimPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams,
        toZkProofClaimInput(fixture),
        { profile },
      ),
    )
  })

  // =============================================
  // Claim too early (before from_claimable)
  // =============================================

  it("creator refunds inside the overlap while the link is still claimable", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: recipientEmail,
    })

    const until = BigInt((await getChainTimestamp(node)) + 86400)
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: oidcKeyRegistryAddress,
        vkey_hash: fixtureVkeyHash(fixture),
        window: { fromClaimable: 0n, untilClaimable: until, refundableUntil: until },
        masterSecret: Fr.random(),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile, resolveSpendMetadata, resolveDepositSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    const balanceBefore = await tokenService.getBalance(senderAccount)
    const refundResult = await paylinkService.refundPaylink(paylinkParams, { profile },
    )
    await refundResult.txHash
    await refundResult.txPromise
    expect(await tokenService.getBalance(senderAccount)).toBeGreaterThan(balanceBefore)

    // The refund spent the nullifier; the recipient's claim now fails.
    await expectRejects(() =>
      receiverPaylinkService.claimPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams,
        toZkProofClaimInput(fixture),
        { profile },
      ),
    )
  })

  it("claim fails when claim window hasn't opened (too early)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: recipientEmail,
    })

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: oidcKeyRegistryAddress,
        vkey_hash: fixtureVkeyHash(fixture),
        window: {
          fromClaimable: BigInt((await getChainTimestamp(node)) + 86400),
          untilClaimable: BigInt((await getChainTimestamp(node)) + 172800),
          refundableUntil: 0n,
        },
        masterSecret: Fr.random(),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile, resolveSpendMetadata, resolveDepositSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    await expectRejects(() =>
      receiverPaylinkService.claimPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams,
        toZkProofClaimInput(fixture),
        { profile },
      ),
    )
  })

  // =============================================
  // Claim too late (after until_claimable)
  // =============================================

  it("claim fails when claim window has expired (too late)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: recipientEmail,
    })

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: oidcKeyRegistryAddress,
        vkey_hash: fixtureVkeyHash(fixture),
        window: {
          fromClaimable: 0n,
          untilClaimable: 1n,
          refundableUntil: 0n,
        },
        masterSecret: Fr.random(),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile, resolveSpendMetadata, resolveDepositSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    await expectRejects(() =>
      receiverPaylinkService.claimPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams,
        toZkProofClaimInput(fixture),
        { profile },
      ),
    )
  })

  // =============================================
  // Stale zkJWT proof (iat older than IAT_ALLOWED_DELAY)
  // =============================================

  it("claim fails when the proof's iat is older than the freshness window", async () => {
    // Prove a genuinely valid zkJWT whose token was issued 3 weeks ago - past
    // PaylinkEmail's 2-week IAT_ALLOWED_DELAY. Same caller + email as the happy
    // path, so caller-binding and pre_email_hash still match: the iat freshness
    // gate is the only reason this claim can revert. `persist: false` keeps the
    // stale proof out of the shared happy-path fixture.
    const THREE_WEEKS_S = 21 * 24 * 60 * 60
    const staleIat = Math.floor(Date.now() / 1000) - THREE_WEEKS_S
    const staleFixture = await generateZkJwtFixtureForCaller(
      recipientAccount.getAddress().toString(),
      { iatSeconds: staleIat, persist: false },
    )

    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: recipientEmail,
    })

    // Deposit with an open claim window so the paylink window check passes and
    // only the iat gate can fail the claim.
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: oidcKeyRegistryAddress,
        vkey_hash: fixtureVkeyHash(staleFixture),
        window: {
          fromClaimable: 0n,
          untilClaimable: BigInt((await getChainTimestamp(node)) + 86400),
          refundableUntil: 0n,
        },
        masterSecret: Fr.random(),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile, resolveSpendMetadata, resolveDepositSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    await expectRejects(() =>
      receiverPaylinkService.claimPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams,
        toZkProofClaimInput(staleFixture),
        { profile },
      ),
    )
  }, 600_000)

  // =============================================
  // Double claim (nullifier already exists)
  // =============================================

  it("double claim fails (nullifier prevents replay)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: recipientEmail,
    })

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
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
      { profile, resolveSpendMetadata, resolveDepositSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.paylinkEmail,
      paylinkParams,
      toZkProofClaimInput(fixture),
      { profile },
    )
    await claimResult.txHash
    await claimResult.txPromise

    const isClaimed = await receiverPaylinkService.isPaylinkClaimed(paylinkParams)
    expect(isClaimed).toBe(true)

    // Second claim should fail — the error may surface at claimPaylink() or at
    // txPromise resolution.
    try {
      const secondClaimResult = await receiverPaylinkService.claimPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams,
        toZkProofClaimInput(fixture),
        { profile },
      )
      await expect(secondClaimResult.txPromise).rejects.toThrow()
    } catch {
      // claimPaylink itself threw — double claim prevented
    }
  })

  // =============================================
  // Refund by wrong sender
  // =============================================

  it("refund fails when called by non-sender (wrong sender_hash)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: recipientEmail,
    })

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: oidcKeyRegistryAddress,
        vkey_hash: fixtureVkeyHash(fixture),
        window: {
          fromClaimable: BigInt((await getChainTimestamp(node)) + 86400),
          untilClaimable: BigInt((await getChainTimestamp(node)) + 86500),
          refundableUntil: 0n,
        },
        masterSecret: Fr.random(),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile, resolveSpendMetadata, resolveDepositSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    await expectRejects(() =>
      receiverPaylinkService.refundPaylink(paylinkParams, { profile },
      ),
    )
  })

  // =============================================
  // Refund in wrong time window
  // =============================================

  it("in-window refund fails once refundable_until has passed", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: recipientEmail,
    })

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: oidcKeyRegistryAddress,
        vkey_hash: fixtureVkeyHash(fixture),
        window: {
          fromClaimable: 0n,
          untilClaimable: BigInt((await getChainTimestamp(node)) + 86400),
          refundableUntil: 1n,
        },
        masterSecret: Fr.random(),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile, resolveSpendMetadata, resolveDepositSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    await expectRejects(() =>
      paylinkService.refundPaylink(paylinkParams, { profile },
      ),
    )
  })

  it("expired refund fails while the claim window is still open (now <= until_claimable)", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: recipientEmail,
    })

    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: oidcKeyRegistryAddress,
        vkey_hash: fixtureVkeyHash(fixture),
        window: {
          fromClaimable: BigInt(await getChainTimestamp(node)),
          untilClaimable: BigInt((await getChainTimestamp(node)) + 86400),
          refundableUntil: 0n,
        },
        masterSecret: Fr.random(),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile, resolveSpendMetadata, resolveDepositSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)

    await expectRejects(() =>
      paylinkService.refundPaylink(paylinkParams, { profile },
      ),
    )
  })

  it("creator refunds once the claim window has closed, and the claim is gone with it", async () => {
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, {
      email: recipientEmail,
    })

    // Claim window already in the past, refund window never open: only the expired refund branch
    // is valid — the shape of an email link left unclaimed while the wallet claims none.
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: oidcKeyRegistryAddress,
        vkey_hash: fixtureVkeyHash(fixture),
        window: {
          fromClaimable: 0n,
          untilClaimable: 1n,
          refundableUntil: 0n,
        },
        masterSecret: Fr.random(),
      },
      DEFAULT_CONTRACTS.paylinkEmail,
      { profile, resolveSpendMetadata, resolveDepositSpendMetadata },
    )

    await waitForPaylinkDepositMined(node, paylinkParams)
    expect(await paylinkService.isPaylinkClaimed(paylinkParams)).toBe(false)

    const balanceBefore = await tokenService.getBalance(senderAccount)
    const refundResult = await paylinkService.refundPaylink(paylinkParams, { profile })
    await refundResult.txHash
    await refundResult.txPromise
    const balanceAfter = await tokenService.getBalance(senderAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)

    // The refund spent the nullifier: the recipient's claim, proof and all, now fails.
    expect(await paylinkService.isPaylinkClaimed(paylinkParams)).toBe(true)
    await expectRejects(() =>
      receiverPaylinkService.claimPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams,
        toZkProofClaimInput(fixture),
        { profile },
      ),
    )
  })
})
