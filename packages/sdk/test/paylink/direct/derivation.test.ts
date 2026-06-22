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
import {
  ContractService,
  DEFAULT_CONTRACTS,
  TokenService,
  derivePaylinkKeys,
  reconstructPaylinkPublicKeys,
  type PaylinkKeyMaterial,
} from "../../../src"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { PaylinkService } from "../../../src/services/PaylinkService"
import {
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  getChainTimestamp,
  setupAdditionalPXE,
  waitForPaylinkDepositMined,
} from "../../utils"
import { setupAssertedTokenSandbox } from "../../utils/assertedTokenOxideSandbox"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"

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

  beforeAll(async () => {
    const sandbox = await setupAssertedTokenSandbox({
      relayerAccountIndex: SENDER_ACCOUNT_INDEX,
      holderAccountIndex: SENDER_ACCOUNT_INDEX,
      initialFundHuman: "1000",
    })
    wallet = sandbox.wallet
    contractService = sandbox.contractService
    tokenService = sandbox.tokenService
    resolveSpendMetadata = sandbox.resolveSpendMetadata
    node = sandbox.node
    const tokenContract = sandbox.tokenContract
    token = tokenContract.address
    tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.assertedToken)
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
    await receiverWallet.pxe.registerContract({
      instance: tokenInstance,
      artifact: tokenArtifact,
    })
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
    const creatorPaylinkKeys = await derivePaylinkKeys()
    const defaultDerivedKeys = await deriveKeys(creatorPaylinkKeys.secretKey)
    expect(
      creatorPaylinkKeys.publicKeys.masterTaggingPublicKey.equals(
        defaultDerivedKeys.publicKeys.masterTaggingPublicKey,
      ),
    ).toBe(false)

    // The recipient receives only `secret` + the tagging public key over the wire,
    // and rebuilds the full PublicKeys from `secret` — it must match what the
    // creator deployed with.
    const reconstructedPublicKeys = await reconstructPaylinkPublicKeys(
      creatorPaylinkKeys.secretKey,
      creatorPaylinkKeys.publicKeys.masterTaggingPublicKey,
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
        paylinkKeys: creatorPaylinkKeys,
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      { resolveSpendMetadata },
    )

    expect(
      paylinkParams.taggingPublicKey?.equals(creatorPaylinkKeys.publicKeys.masterTaggingPublicKey),
    ).toBe(true)
    expect("taggingSecret" in paylinkParams).toBe(false)

    const paylinkUrl = await paylinkService.generatePaymentLink(paylinkParams)
    const parsedPaylinkParams = await PaylinkService.parsePaylinkUrl(paylinkUrl)
    expect(
      parsedPaylinkParams.taggingPublicKey?.equals(
        recipientPaylinkKeys.publicKeys.masterTaggingPublicKey,
      ),
    ).toBe(true)
    expect("taggingSecret" in parsedPaylinkParams).toBe(false)

    const addressFromPublicKeys = await receiverPaylinkService.getContractAddress(
      DEFAULT_CONTRACTS.paylinkDirect,
      parsedPaylinkParams.initHash,
      parsedPaylinkParams.secret,
      parsedPaylinkParams.taggingPublicKey,
    )
    const addressFromSecretOnly = await receiverPaylinkService.getContractAddress(
      DEFAULT_CONTRACTS.paylinkDirect,
      parsedPaylinkParams.initHash,
      parsedPaylinkParams.secret,
    )
    expect(addressFromPublicKeys.equals(addressFromSecretOnly)).toBe(false)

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

  it("deposit -> refund (grace period) with tagging-public-key reconstruction", async () => {
    const creatorPaylinkKeys = await derivePaylinkKeys()
    const defaultDerivedKeys = await deriveKeys(creatorPaylinkKeys.secretKey)
    expect(
      creatorPaylinkKeys.publicKeys.masterTaggingPublicKey.equals(
        defaultDerivedKeys.publicKeys.masterTaggingPublicKey,
      ),
    ).toBe(false)

    // Window starts in the future so we sit in the pre-claim grace period and
    // refund_pre_claim is valid.
    const now = await getChainTimestamp(node)
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect),
        token,
        from_claimable: BigInt(now + 86400),
        until_claimable: BigInt(now + 86500),
        paylinkKeys: creatorPaylinkKeys,
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      { resolveSpendMetadata },
    )

    expect(
      paylinkParams.taggingPublicKey?.equals(creatorPaylinkKeys.publicKeys.masterTaggingPublicKey),
    ).toBe(true)

    // The deposit note lives at the custom-keys address. A refund that drops the
    // tagging key reconstructs the default-keys address (asserted distinct here),
    // finds no note there, and fails — this is the regression the tagging-key
    // threading prevents.
    const customAddress = await paylinkService.getContractAddress(
      DEFAULT_CONTRACTS.paylinkDirect,
      paylinkParams.initHash,
      paylinkParams.secret,
      paylinkParams.taggingPublicKey,
    )
    const defaultAddress = await paylinkService.getContractAddress(
      DEFAULT_CONTRACTS.paylinkDirect,
      paylinkParams.initHash,
      paylinkParams.secret,
    )
    expect(customAddress.equals(defaultAddress)).toBe(false)

    await waitForPaylinkDepositMined(node, paylinkParams)

    if (!paylinkParams.taggingPublicKey) {
      throw new Error("Tagging public key not found")
    }

    const balanceBefore = await tokenService.getBalance(senderAccount)
    const refundResult = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkDirect,
      paylinkParams.secret,
      paylinkParams.initHash,
      paylinkParams.taggingPublicKey,
      new TxHash(Fr.fromString(paylinkParams.txHash)),
      true,
      undefined,
    )
    await refundResult.txHash
    await refundResult.txPromise

    const balanceAfter = await tokenService.getBalance(senderAccount)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)
  }, 600_000)
})
