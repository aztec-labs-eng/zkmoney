/**
 * PaylinkDirect.claim_to_l1 through `PaylinkService.claimPaylinkToL1`: bearer claim straight to an
 * Ethereum address.
 *
 * Proves the burn publishes one enclave-signed withdrawal for the escrow amount, consumes the
 * escrow nullifier, and that a rejected claim leaves the creator's refund path open.
 *
 * Prerequisites: aztec start --local-network + Anvil on L1_RPC_URL.LOCAL
 */

import { beforeAll, it, describe, expect } from "vitest"
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import { type AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { PaylinkWindow } from "@obsidion/core/types"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { type ContractArtifact, loadContractArtifact } from "@aztec-labs/stdlib/abi"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import type { ContractInstanceWithAddress } from "@aztec-labs/aztec.js/contracts"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { decodeFinalizationData } from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import { readFileSync } from "fs"
import { resolve } from "path"
import { getAddress, hexToBytes } from "viem"

import {
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  additionalWallet,
  setupAdditionalPXE,
  waitForPaylinkDepositMined,
  getChainTimestamp,
} from "../../utils/index.js"
import {
  setupOxideTokenSandbox,
  type OxideTokenSandbox,
} from "../../utils/oxide/oxideTokenSandbox.js"
import {
  escrowBalance,
  escrowInstance,
  readEscrowL1Claim,
  waitForBalance,
  ZERO_TIPS,
  type L1ClaimTips,
} from "../../utils/paylink/paylinkL1Claim.js"
import { HARNESS_FEE_BENEFICIARY } from "../../utils/tee/oxidePortalHarness.js"
import { type ContractService, DEFAULT_CONTRACTS, TokenService } from "../../../src/index.js"
import { readRetiredExecutor } from "../../../src/oxide/withdrawal/retiredExecutor.js"
import { readPaylinkEscrowNote } from "../../../src/services/paylink/claim/paylinkVoucher.js"
import { registerEscrow } from "../../../src/services/paylink/escrow/escrowRegistration.js"
import { createWithdrawEventSource } from "../../../src/services/withdrawal/withdrawEventSource.js"
import { PaylinkService, type PaylinkParams } from "../../../src/services/paylink/PaylinkService.js"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../../../src/oxide/index.js"

const L1_RECIPIENT = EthAddress.fromString("0x1111111111111111111111111111111111111111")
// Above WITHDRAW_RELAYER_TIP, which the executor pays out of the burn.
const AMOUNT = 10n ** 18n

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
    const instance = await escrowInstance(receiverPaylinkService, params)
    // The claimer reads an escrow the creator's wallet just made.
    await receiverWallet.advance()
    const result = await receiverPaylinkService.claimPaylinkToL1(params, {
      l1Recipient,
      withdrawal: sandbox.withdrawal,
      ...tips,
    })
    const { txHash } = await result.txPromise
    return { txHash: TxHash.fromString(txHash), instance }
  }

  async function isClaimed(params: PaylinkParams) {
    return receiverPaylinkService.isPaylinkClaimed(params)
  }

  async function refund(params: PaylinkParams) {
    const result = await paylinkService.refundPaylink(params)
    await result.txHash
    await result.txPromise
  }

  it("burns the escrow to L1 with an enclave-signed withdrawal", async () => {
    const params = await createDirectPaylink(await openWindow())
    expect(await isClaimed(params)).toBe(false)

    const { txHash, instance } = await claimToL1(params, L1_RECIPIENT)

    expect(await isClaimed(params)).toBe(true)
    const published = await readEscrowL1Claim(sandbox, txHash, params, receiverWallet)
    expect(published).toHaveLength(1)
    const w = published[0]!
    expect(w.recipient.toString().toLowerCase()).toBe(L1_RECIPIENT.toString().toLowerCase())
    expect(w.amount).toBe(AMOUNT)
    expect(w.relayerTip).toBe(WITHDRAW_RELAYER_TIP)
    expect(w.proverTip).toBe(0n)
    expect(w.signedByEnclave).toBe(true)

    expect(
      await escrowBalance(receiverTokenService, instance.address, recipientAccount.getAddress()),
    ).toBe(0n)
  }, 300_000)

  it("gives the burn's recovery data to a wallet that holds only the link", async () => {
    const params = await createDirectPaylink(await openWindow())
    // Neither the link's creator nor its claimer: a fresh PXE with no account, anchored before the burn.
    const holder = await additionalWallet(
      { node, contractService },
      `pxe-link-holder-${Date.now()}`,
    )
    await holder.ensureTokenImmutablesStored(contractService, token)
    await holder.advance()
    const { txHash } = await claimToL1(params, L1_RECIPIENT)

    // The wallet's rescan. The note outlives the claim, and its read moves the anchor to the burn.
    const note = await readPaylinkEscrowNote({ wallet: holder, contractService }, params)
    // Then the scan, with the escrow as the owner, finds the burn and its release's request.
    const { instance } = await registerEscrow({ wallet: holder, contractService }, params)
    const source = createWithdrawEventSource({
      wallet: holder,
      portal: sandbox.portalDomain,
      accountAddress: instance.address.toString(),
      readExecutor: (address) => readRetiredExecutor(sandbox.oxideStack.publicClient, address),
      multiStepExecutor: sandbox.oxideStack.l1Deployment.multiStepExecutor,
      feeJar: HARNESS_FEE_BENEFICIARY,
    })
    const burns = await source.listWithdrawals(1, (await source.headBlock()) + 1)
    // A cash-out burns the whole note, which tells it from a signup's slice.
    expect(burns).toMatchObject([
      {
        txHash: txHash.toString(),
        l1Recipient: getAddress(L1_RECIPIENT.toString()),
        amount: note.amount,
      },
    ])
    const request = decodeFinalizationData(Buffer.from(hexToBytes(burns[0]!.finalizationRequest)))
    expect(request.executor.toString().toLowerCase()).toBe(burns[0]!.executor.toLowerCase())

    const [w] = await readEscrowL1Claim(sandbox, txHash, params, holder)
    expect(w!.recipient.equals(L1_RECIPIENT)).toBe(true)
    expect(w!.amount).toBe(AMOUNT)
    expect(w!.signedByEnclave).toBe(true)
  }, 300_000)

  it("carries a caller-chosen prover tip out of the L1 payout", async () => {
    const params = await createDirectPaylink(await openWindow())
    const { txHash } = await claimToL1(params, L1_RECIPIENT, { proverTip: 1n })
    const [w] = await readEscrowL1Claim(sandbox, txHash, params, receiverWallet)
    expect(w!.amount).toBe(AMOUNT)
    expect(w!.relayerTip).toBe(WITHDRAW_RELAYER_TIP)
    expect(w!.proverTip).toBe(1n)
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
          {},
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
    await expect(claimToL1(params, EthAddress.ZERO)).rejects.toThrow(/must not be zero/)
    expect(await isClaimed(params)).toBe(false)

    const { txHash } = await claimToL1(params, L1_RECIPIENT)
    const [w] = await readEscrowL1Claim(sandbox, txHash, params, receiverWallet)
    expect(w!.signedByEnclave).toBe(true)
  }, 400_000)

  it("rejects a prover tip above the amount without consuming the note", async () => {
    const params = await createDirectPaylink(await openWindow())
    await expect(claimToL1(params, L1_RECIPIENT, { proverTip: AMOUNT + 1n })).rejects.toThrow()
    expect(await isClaimed(params)).toBe(false)

    await claimToL1(params, L1_RECIPIENT)
    expect(await isClaimed(params)).toBe(true)
  }, 400_000)
})
