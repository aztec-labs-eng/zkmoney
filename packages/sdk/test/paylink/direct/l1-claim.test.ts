/**
 * PaylinkDirect.claim_to_l1: bearer claim straight to an Ethereum address.
 *
 * Proves the burn publishes one enclave-signed withdrawal for the escrow amount, consumes the
 * escrow nullifier, and that a rejected claim leaves the creator's refund path open.
 *
 * Prerequisites: aztec start --local-network + Anvil on L1_RPC_URL.LOCAL
 */

import { beforeAll, it, describe, expect } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import type { PaylinkWindow } from "@obsidion/core/types"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecNode } from "@aztec/aztec.js/node"
import { ContractArtifact, loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { TxHash } from "@aztec/stdlib/tx"
import { readFileSync } from "fs"
import { resolve } from "path"

import {
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  setupAdditionalPXE,
  waitForPaylinkDepositMined,
  getChainTimestamp,
} from "../../utils"
import { setupOxideTokenSandbox, type OxideTokenSandbox } from "../../utils/oxideTokenSandbox"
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
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../../../src/oxide/index.js"

const L1_RECIPIENT = EthAddress.fromString("0x1111111111111111111111111111111111111111")
const AMOUNT = 1_000_000n

describe("PaylinkDirect: claim_to_l1", () => {
  let sandbox: OxideTokenSandbox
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
  let resolveSpendMetadata: SpendMetadataResolver
  let resolveDepositSpendMetadata: DepositSpendMetadataResolver

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({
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
    token = sandbox.tokenContract.address
    const tokenArtifact: ContractArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.oxideToken,
    )
    const tokenInstance = (await node.getContract(token)) as ContractInstanceWithAddress

    senderAccount = sandbox.accounts[SENDER_ACCOUNT_INDEX]!
    recipientAccount = sandbox.accounts[RECEIVER_ACCOUNT_INDEX]!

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

  async function createDirectPaylink(window: PaylinkWindow) {
    const balanceBefore = await tokenService.getBalance(senderAccount)
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect)
    const params = await paylinkService.createPaylinkContract(
      {
        amount: AMOUNT,
        hash: commitment,
        token,
        window,
        masterSecret: Fr.random(),
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      { resolveSpendMetadata, resolveDepositSpendMetadata },
    )
    await waitForPaylinkDepositMined(node, params)
    await waitForBalance(tokenService, senderAccount, balanceBefore - AMOUNT)
    return params
  }

  async function openWindow(): Promise<PaylinkWindow> {
    const until = BigInt((await getChainTimestamp(node)) + 86400)
    return { fromClaimable: 0n, untilClaimable: until, refundableUntil: until }
  }

  async function claimToL1(
    params: PaylinkParams,
    l1Recipient: EthAddress,
    tips: L1ClaimTips = ZERO_TIPS,
  ): Promise<{ txHash: TxHash; instance: ContractInstanceWithAddress }> {
    const {
      escrow,
      instance,
      resolveSpendMetadata: resolveEscrowSpend,
    } = await reconstructEscrowForClaim(
      receiverPaylinkService,
      DEFAULT_CONTRACTS.paylinkDirect,
      params,
    )
    const txHash = await submitEscrowOuterCall({
      sandbox,
      claimerWallet: receiverWallet,
      claimerTokenService: receiverTokenService,
      claimer: recipientAccount.getAddress(),
      instance,
      interaction: escrow.methods.claim_to_l1!(l1Recipient, tips.processorTip, tips.proverTip),
      resolveSpendMetadata: resolveEscrowSpend,
    })
    return { txHash, instance }
  }

  async function isClaimed(params: PaylinkParams) {
    return receiverPaylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkDirect,
      params.initHash,
      params.secret,
      params.taggingPublicKey,
    )
  }

  async function refund(params: PaylinkParams) {
    const result = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkDirect,
      params.secret,
      params.initHash,
      params.taggingSecret!,
      new TxHash(Fr.fromString(params.txHash)),
    )
    await result.txHash
    await result.txPromise
  }

  it("burns the escrow to L1 with an enclave-signed withdrawal", async () => {
    const params = await createDirectPaylink(await openWindow())
    expect(await isClaimed(params)).toBe(false)

    const { txHash, instance } = await claimToL1(params, L1_RECIPIENT)

    expect(await isClaimed(params)).toBe(true)
    const published = await readPublishedL1Claim(node, txHash, token, sandbox.teeSigner)
    expect(published).toHaveLength(1)
    const w = published[0]!
    expect(w.l1Recipient.toString().toLowerCase()).toBe(L1_RECIPIENT.toString().toLowerCase())
    expect(w.amount).toBe(AMOUNT)
    expect(w.processorTip).toBe(0n)
    expect(w.proverTip).toBe(0n)
    expect(w.signedByEnclave).toBe(true)

    expect(
      await escrowBalance(receiverTokenService, instance.address, recipientAccount.getAddress()),
    ).toBe(0n)
  }, 300_000)

  it("carries caller-chosen tips out of the L1 payout", async () => {
    const params = await createDirectPaylink(await openWindow())
    const { txHash } = await claimToL1(params, L1_RECIPIENT, { processorTip: 1n, proverTip: 0n })
    const [w] = await readPublishedL1Claim(node, txHash, token, sandbox.teeSigner)
    expect(w!.amount).toBe(AMOUNT)
    expect(w!.processorTip).toBe(1n)
    expect(w!.proverTip).toBe(0n)
    expect(w!.signedByEnclave).toBe(true)
  }, 300_000)

  it("rejects a second claim of any kind after the L1 claim", async () => {
    const params = await createDirectPaylink(await openWindow())
    await claimToL1(params, L1_RECIPIENT)

    await expect(claimToL1(params, L1_RECIPIENT)).rejects.toThrow()
    await expect(
      (async () => {
        const r = await receiverPaylinkService.claimPaylink(
          DEFAULT_CONTRACTS.paylinkDirect,
          params,
          {} as any,
        )
        await r.txPromise
      })(),
    ).rejects.toThrow()
  }, 400_000)

  it("rejects a claim after the window closes and leaves the expired refund open", async () => {
    const params = await createDirectPaylink({
      fromClaimable: 0n,
      untilClaimable: 1n,
      refundableUntil: 0n,
    })
    await expect(claimToL1(params, L1_RECIPIENT)).rejects.toThrow()
    expect(await isClaimed(params)).toBe(false)

    const before = await tokenService.getBalance(senderAccount)
    await refund(params)
    expect(await tokenService.getBalance(senderAccount)).toBeGreaterThan(before)
  }, 300_000)

  it("rejects a claim before the window opens and leaves the in-window refund open", async () => {
    const now = BigInt(await getChainTimestamp(node))
    const params = await createDirectPaylink({
      fromClaimable: now + 86400n,
      untilClaimable: now + 86500n,
      refundableUntil: now + 86500n,
    })
    await expect(claimToL1(params, L1_RECIPIENT)).rejects.toThrow()
    expect(await isClaimed(params)).toBe(false)

    const before = await tokenService.getBalance(senderAccount)
    await refund(params)
    expect(await tokenService.getBalance(senderAccount)).toBeGreaterThan(before)
  }, 300_000)

  it("rejects a zero L1 recipient without consuming the note", async () => {
    const params = await createDirectPaylink(await openWindow())
    await expect(claimToL1(params, EthAddress.ZERO)).rejects.toThrow(/l1 recipient required/)
    expect(await isClaimed(params)).toBe(false)

    const { txHash } = await claimToL1(params, L1_RECIPIENT)
    const [w] = await readPublishedL1Claim(node, txHash, token, sandbox.teeSigner)
    expect(w!.signedByEnclave).toBe(true)
  }, 400_000)

  it("rejects tips above the amount without consuming the note", async () => {
    const params = await createDirectPaylink(await openWindow())
    await expect(
      claimToL1(params, L1_RECIPIENT, { processorTip: AMOUNT, proverTip: 1n }),
    ).rejects.toThrow()
    expect(await isClaimed(params)).toBe(false)

    await claimToL1(params, L1_RECIPIENT)
    expect(await isClaimed(params)).toBe(true)
  }, 400_000)
})
