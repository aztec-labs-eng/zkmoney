import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractInstanceWithAddress } from "@aztec-labs/aztec.js/contracts"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"
import { beforeAll, describe, expect, it } from "vitest"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/stdlib/contract"
import {
  type ContractService,
  DEFAULT_CONTRACTS,
  TokenService,
  deriveDeterministicPaylinkKeys,
  derivePaylinkKeys,
  type PaylinkKeyMaterial,
} from "../../../src/index.js"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import { PaylinkService } from "../../../src/services/paylink/PaylinkService.js"
import {
  decodePaylinkInline,
  encodePaylinkInline,
} from "../../../src/services/paylink/link/paylinkInlineCodec.js"
import {
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  getChainTimestamp,
  setupAdditionalPXE,
  waitForPaylinkDepositMined,
} from "../../utils/index.js"
import { setupOxideTokenSandbox } from "../../utils/oxide/oxideTokenSandbox.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../../../src/oxide/index.js"

describe("PaylinkDirect: custom tagging-secret derivation", () => {
  let wallet: ObsidionWalletTest
  let senderAccount: BaseAccount
  let recipientAccount: BaseAccount
  let contractService: ContractService
  let token: AztecAddress
  let tokenService: TokenService
  let node: AztecNode
  let paylinkService: PaylinkService
  let receiverWallet: ObsidionWalletTest
  let receiverTokenService: TokenService
  let receiverPaylinkService: PaylinkService
  let tokenInstance: ContractInstanceWithAddress
  let tokenArtifact: ContractArtifact
  let resolveSpendMetadata: SpendMetadataResolver
  let resolveDepositSpendMetadata: DepositSpendMetadataResolver

  beforeAll(async () => {
    const sandbox = await setupOxideTokenSandbox({
      relayerAccountIndex: SENDER_ACCOUNT_INDEX,
      holderAccountIndex: SENDER_ACCOUNT_INDEX,
      initialFundHuman: "1000",
    })
    wallet = sandbox.wallet
    contractService = sandbox.contractService
    tokenService = sandbox.tokenService
    resolveSpendMetadata = sandbox.resolveSpendMetadata
    resolveDepositSpendMetadata = sandbox.resolveDepositSpendMetadata
    node = sandbox.node
    const tokenContract = sandbox.tokenContract
    token = tokenContract.address
    tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.oxideToken)
    tokenInstance = (await node.getContract(token)) as ContractInstanceWithAddress

    senderAccount = sandbox.accounts[SENDER_ACCOUNT_INDEX]!

    const artifactJsonPath = resolve(
      __dirname,
      "../../../../contracts/src/artifacts/target/paylink_direct/paylink_direct-PaylinkDirect.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkDirect, freshArtifact)

    await wallet.setAccounts([senderAccount])

    paylinkService = new PaylinkService(
      wallet,
      senderAccount,
      tokenService,
      contractService,
      sandbox.teeSigner,
    )

    const receiverSetup = await setupAdditionalPXE(wallet)
    recipientAccount = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]!
    receiverWallet = receiverSetup.wallet
    receiverTokenService = await TokenService.create(
      receiverWallet,
      recipientAccount,
      token,
      sandbox.teeSigner,
    )
    await receiverWallet.pxe.registerContractClass(tokenArtifact)
    await receiverWallet.pxe.registerContract(tokenInstance)
    await receiverWallet.setAccounts([recipientAccount])

    receiverPaylinkService = new PaylinkService(
      receiverWallet,
      recipientAccount,
      receiverTokenService,
      contractService,
      sandbox.teeSigner,
    )
  }, 600_000)

  it("deposit -> claim from the secret and the fallback key hash, without the fallback secret", async () => {
    const creatorPaylinkKeys = await derivePaylinkKeys({
      secretKey: Fr.random(),
      fallbackSecret: Fr.random(),
    })
    const defaultDerivedKeys = await deriveKeys(creatorPaylinkKeys.secretKey)
    expect(creatorPaylinkKeys.fallbackKeyHash.equals(defaultDerivedKeys.publicKeys.fbpkMHash)).toBe(
      false,
    )

    // The recipient receives `secret` + the fallback key hash over the wire and rebuilds the key
    // set from them — it must match what the creator deployed with.
    const recipientPaylinkKeys: PaylinkKeyMaterial = await derivePaylinkKeys({
      secretKey: creatorPaylinkKeys.secretKey,
      fallbackKeyHash: creatorPaylinkKeys.fallbackKeyHash,
    })
    expect(recipientPaylinkKeys.publicKeys.equals(creatorPaylinkKeys.publicKeys)).toBe(true)
    expect(recipientPaylinkKeys.fallbackSecret).toBeUndefined()

    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect)
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token,
        window: {
          fromClaimable: 0n,
          untilClaimable: BigInt((await getChainTimestamp(node)) + 86400),
          refundableUntil: 0n,
        },
        paylinkKeys: creatorPaylinkKeys,
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      { resolveSpendMetadata, resolveDepositSpendMetadata },
    )

    expect(paylinkParams.fallbackSecret.equals(creatorPaylinkKeys.fallbackSecret!)).toBe(true)

    const parsedPaylinkParams = decodePaylinkInline(encodePaylinkInline(paylinkParams))
    expect(parsedPaylinkParams.secret.equals(creatorPaylinkKeys.secretKey)).toBe(true)
    expect(parsedPaylinkParams.fallbackKeyHash.equals(creatorPaylinkKeys.fallbackKeyHash)).toBe(
      true,
    )
    expect("fallbackSecret" in parsedPaylinkParams).toBe(false)

    await waitForPaylinkDepositMined(node, paylinkParams)

    const isClaimed = await receiverPaylinkService.isPaylinkClaimed(parsedPaylinkParams)
    expect(isClaimed).toBe(false)

    const balanceBefore = await receiverTokenService.getBalance(recipientAccount)
    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.paylinkDirect,
      parsedPaylinkParams,
      {},
    )
    await claimResult.txHash
    await claimResult.txPromise

    const balanceAfter = await receiverTokenService.getBalance(recipientAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)

    const isClaimedAfter = await receiverPaylinkService.isPaylinkClaimed(parsedPaylinkParams)
    expect(isClaimedAfter).toBe(true)
  }, 600_000)

  it("deposit -> refund (in window) from the link alone", async () => {
    const creatorPaylinkKeys = await derivePaylinkKeys({
      secretKey: Fr.random(),
      fallbackSecret: Fr.random(),
    })

    // Claim window starts in the future; the refund window is open now.
    const now = await getChainTimestamp(node)
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect),
        token,
        window: {
          fromClaimable: BigInt(now + 86400),
          untilClaimable: BigInt(now + 86500),
          refundableUntil: BigInt(now + 86500),
        },
        paylinkKeys: creatorPaylinkKeys,
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      { resolveSpendMetadata, resolveDepositSpendMetadata },
    )

    expect(paylinkParams.secret.equals(creatorPaylinkKeys.secretKey)).toBe(true)

    await waitForPaylinkDepositMined(node, paylinkParams)

    // The deposit was awaited on the node, so the wallet's PXE may not hold its block yet.
    const { value: balanceBefore } = await wallet.atAnchor(
      () => tokenService.getBalance(senderAccount),
      { fresh: true },
    )
    const refundResult = await paylinkService.refundPaylink(paylinkParams)
    await refundResult.txHash
    await refundResult.txPromise

    const balanceAfter = await tokenService.getBalance(senderAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)
  }, 600_000)

  // The recovery scan rests on initializerless paylinks having initHash zero, so only the keys move
  // the address.
  it("uses a zero initHash so only the keys move the address", async () => {
    const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.paylinkDirect)
    const opts = { salt: new Fr(0n) }

    const withDefaults = await getContractInstanceFromInstantiationParams(artifact, opts)
    const withDerived = await getContractInstanceFromInstantiationParams(artifact, {
      ...opts,
      publicKeys: (
        await deriveDeterministicPaylinkKeys(Fr.random(), 20671, 0, DEFAULT_CONTRACTS.paylinkDirect)
      ).publicKeys,
    })

    expect(withDefaults.initializationHash.equals(Fr.ZERO)).toBe(true)
    expect(withDerived.initializationHash.equals(Fr.ZERO)).toBe(true)
    expect(withDerived.address.equals(withDefaults.address)).toBe(false)
  })
})
