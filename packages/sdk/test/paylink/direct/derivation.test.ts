import { BaseAccount } from "@aztec/aztec.js/account"
import { ContractArtifact } from "@aztec/aztec.js/abi"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { AztecNode } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { deriveKeys } from "@aztec/stdlib/keys"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { TxHash } from "@aztec/stdlib/tx"
import { readFileSync } from "fs"
import { resolve } from "path"
import { beforeAll, describe, expect, it } from "vitest"
import { getContractInstanceFromInstantiationParams } from "@aztec/stdlib/contract"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  TokenService,
  deriveDeterministicPaylinkKeys,
  derivePaylinkKeys,
  reconstructPaylinkPublicKeys,
  type PaylinkKeyMaterial,
} from "../../../src"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { PaylinkService } from "../../../src/services/PaylinkService"
import { epochDay } from "../../../src/utils/helper.js"
import {
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  getChainTimestamp,
  setupAdditionalPXE,
  waitForPaylinkDepositMined,
} from "../../utils"
import { setupOxideTokenSandbox } from "../../utils/oxideTokenSandbox"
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
      undefined,
      sandbox.teeSigner,
    )

    const receiverSetup = await setupAdditionalPXE(node)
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
      undefined,
      sandbox.teeSigner,
    )
  }, 600_000)

  it("deposit -> claim with tagging-public-key reconstruction and no recipient tagging secret", async () => {
    const creatorPaylinkKeys = await derivePaylinkKeys({ secretKey: Fr.random(), taggingSecret: Fr.random() })
    const defaultDerivedKeys = await deriveKeys(creatorPaylinkKeys.secretKey)
    expect(
      creatorPaylinkKeys.taggingPublicKey.equals(defaultDerivedKeys.masterTaggingPublicKey),
    ).toBe(false)

    // The recipient receives only `secret` + the tagging public key over the wire,
    // and rebuilds the full PublicKeys from `secret` — it must match what the
    // creator deployed with.
    const reconstructedPublicKeys = await reconstructPaylinkPublicKeys(
      creatorPaylinkKeys.secretKey,
      creatorPaylinkKeys.taggingPublicKey,
    )
    expect(reconstructedPublicKeys.equals(creatorPaylinkKeys.publicKeys)).toBe(true)

    const recipientPaylinkKeys: PaylinkKeyMaterial = {
      secretKey: creatorPaylinkKeys.secretKey,
      publicKeys: reconstructedPublicKeys,
    }
    expect("taggingSecret" in recipientPaylinkKeys).toBe(false)

    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect)
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token,
        from_claimable: 0n,
        until_claimable: BigInt((await getChainTimestamp(node)) + 86400),
        refundable_from: 0n,
        refundable_until: 0n,
        paylinkKeys: creatorPaylinkKeys,
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      { resolveSpendMetadata, resolveDepositSpendMetadata },
    )

    expect(paylinkParams.taggingPublicKey?.equals(creatorPaylinkKeys.taggingPublicKey)).toBe(true)
    // The creator's params carry the tagging secret so the depositor can store
    // it and refund later; the recipient's parsed params (line below) never do.
    expect("taggingSecret" in paylinkParams).toBe(true)

    const paylinkUrl = await paylinkService.generatePaymentLink(paylinkParams)
    const parsedPaylinkParams = await PaylinkService.parsePaylinkUrl(paylinkUrl)
    expect(parsedPaylinkParams.taggingPublicKey?.equals(creatorPaylinkKeys.taggingPublicKey)).toBe(
      true,
    )
    expect("taggingSecret" in parsedPaylinkParams).toBe(false)

    await waitForPaylinkDepositMined(node, paylinkParams)

    const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkDirect,
      parsedPaylinkParams.initHash,
      parsedPaylinkParams.secret,
      parsedPaylinkParams.taggingPublicKey,
    )
    expect(isClaimed).toBe(false)

    const balanceBefore = await receiverTokenService.getBalance(recipientAccount)
    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.paylinkDirect,
      parsedPaylinkParams,
      {} as any,
    )
    await claimResult.txHash
    await claimResult.txPromise

    const balanceAfter = await receiverTokenService.getBalance(recipientAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)

    const isClaimedAfter = await receiverPaylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkDirect,
      parsedPaylinkParams.initHash,
      parsedPaylinkParams.secret,
      parsedPaylinkParams.taggingPublicKey,
    )
    expect(isClaimedAfter).toBe(true)
  }, 600_000)

  it("deposit -> refund (in window) with tagging-public-key reconstruction", async () => {
    const creatorPaylinkKeys = await derivePaylinkKeys({ secretKey: Fr.random(), taggingSecret: Fr.random() })
    const defaultDerivedKeys = await deriveKeys(creatorPaylinkKeys.secretKey)
    expect(
      creatorPaylinkKeys.taggingPublicKey.equals(defaultDerivedKeys.masterTaggingPublicKey),
    ).toBe(false)

    // Claim window starts in the future; the refund window is open now.
    const now = await getChainTimestamp(node)
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect),
        token,
        from_claimable: BigInt(now + 86400),
        until_claimable: BigInt(now + 86500),
        refundable_from: 0n,
        refundable_until: BigInt(now + 86500),
        paylinkKeys: creatorPaylinkKeys,
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      { resolveSpendMetadata, resolveDepositSpendMetadata },
    )

    expect(paylinkParams.taggingPublicKey?.equals(creatorPaylinkKeys.taggingPublicKey)).toBe(true)

    await waitForPaylinkDepositMined(node, paylinkParams)

    if (!paylinkParams.taggingSecret) {
      throw new Error("Tagging secret not found")
    }

    const balanceBefore = await tokenService.getBalance(senderAccount)
    const refundResult = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkDirect,
      paylinkParams.secret,
      paylinkParams.initHash,
      paylinkParams.taggingSecret,
      new TxHash(Fr.fromString(paylinkParams.txHash)),
      true,
      undefined,
    )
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
      publicKeys: (await deriveDeterministicPaylinkKeys(Fr.random(), 20671, 0, DEFAULT_CONTRACTS.paylinkDirect))
        .publicKeys,
    })

    expect(withDefaults.initializationHash.equals(Fr.ZERO)).toBe(true)
    expect(withDerived.initializationHash.equals(Fr.ZERO)).toBe(true)
    expect(withDerived.address.equals(withDefaults.address)).toBe(false)
  })

})
