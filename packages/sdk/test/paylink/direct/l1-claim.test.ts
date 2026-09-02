/**
 * PaylinkDirect.claim_to_l1 through `PaylinkService.claimPaylinkToL1`: bearer claim straight to an
 * Ethereum address, or to a planned swap escrow with the deploy broadcast riding the same tx.
 *
 * Proves the burn publishes one enclave-signed withdrawal for the escrow amount, consumes the
 * escrow nullifier, and that a rejected claim leaves the creator's refund path open.
 *
 * Prerequisites: aztec start --local-network + Anvil on L1_RPC_URL.LOCAL
 */

import { beforeAll, it, describe, expect } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecNode } from "@aztec/aztec.js/node"
import { ContractArtifact, loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import {
  ContractInstanceWithAddress,
  type ContractFunctionInteraction,
} from "@aztec/aztec.js/contracts"
import { TxHash } from "@aztec/stdlib/tx"
import { readFileSync } from "fs"
import { resolve } from "path"
import type { Address } from "viem"
import { deploySwapEscrowFactory, predictSwapEscrowAddress } from "@oxide/l1-contracts"
import { SIPABroadcasterContract } from "@obsidion/contracts"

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
  escrowInstance,
  readPublishedL1Claim,
  waitForBalance,
  ZERO_TIPS,
  type L1ClaimTips,
} from "../../utils/paylinkL1Claim"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  TokenService,
  getSipaBroadcasterArtifact,
  planSwapOnWithdraw,
  readFpcFundingCut,
  swapBroadcastCall,
} from "../../../src"
import { PaylinkService, type PaylinkParams } from "../../../src/services/PaylinkService"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../../../src/oxide/index.js"

const L1_RECIPIENT = EthAddress.fromString("0x1111111111111111111111111111111111111111")
const AMOUNT = 1_000_000n
/** Large enough to clear the swap's processor + relayer tips with input to spare. */
const SWAP_AMOUNT = 10n ** 18n
const SWAP_TIPS: L1ClaimTips = { processorTip: 10n ** 17n, proverTip: 0n }
const SWAP_RELAYER_TIP = 10n ** 16n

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

  async function createDirectPaylink(window: { from: bigint; until: bigint }, amount = AMOUNT) {
    const balanceBefore = await tokenService.getBalance(senderAccount)
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect)
    const params = await paylinkService.createPaylinkContract(
      {
        amount,
        hash: commitment,
        token,
        from_claimable: window.from,
        until_claimable: window.until,
        masterSecret: Fr.random(),
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      { resolveSpendMetadata, resolveDepositSpendMetadata },
    )
    await waitForPaylinkDepositMined(node, params)
    await waitForBalance(tokenService, senderAccount, balanceBefore - amount)
    return params
  }

  async function openWindow() {
    return { from: 0n, until: BigInt((await getChainTimestamp(node)) + 86400) }
  }

  async function claimToL1(
    params: PaylinkParams,
    l1Recipient: EthAddress,
    tips: L1ClaimTips = ZERO_TIPS,
    teeUnsignedInteractions?: ContractFunctionInteraction[],
  ): Promise<{ txHash: TxHash; instance: ContractInstanceWithAddress }> {
    const instance = await escrowInstance(
      receiverPaylinkService,
      DEFAULT_CONTRACTS.paylinkDirect,
      params,
    )
    const result = await receiverPaylinkService.claimPaylinkToL1(params, {
      l1Recipient,
      ...tips,
      teeUnsignedInteractions,
    })
    const { txHash } = await result.txPromise
    return { txHash: TxHash.fromString(txHash), instance }
  }

  async function isClaimed(params: PaylinkParams) {
    return receiverPaylinkService.isPaylinkClaimed(
      DEFAULT_CONTRACTS.paylinkDirect,
      params.initHash,
      params.secret,
      params.taggingPublicKey,
    )
  }

  async function refund(params: PaylinkParams, preClaim: boolean) {
    const result = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.paylinkDirect,
      params.secret,
      params.initHash,
      params.taggingSecret!,
      new TxHash(Fr.fromString(params.txHash)),
      preClaim,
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

  it("rejects a claim after the window closes and leaves the post-claim refund open", async () => {
    const params = await createDirectPaylink({ from: 0n, until: 1n })
    await expect(claimToL1(params, L1_RECIPIENT)).rejects.toThrow()
    expect(await isClaimed(params)).toBe(false)

    const before = await tokenService.getBalance(senderAccount)
    await refund(params, false)
    expect(await tokenService.getBalance(senderAccount)).toBeGreaterThan(before)
  }, 300_000)

  it("rejects a claim before the window opens and leaves the pre-claim refund open", async () => {
    const now = BigInt(await getChainTimestamp(node))
    const params = await createDirectPaylink({ from: now + 86400n, until: now + 86500n })
    await expect(claimToL1(params, L1_RECIPIENT)).rejects.toThrow()
    expect(await isClaimed(params)).toBe(false)

    const before = await tokenService.getBalance(senderAccount)
    await refund(params, true)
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

  it("burns to a planned swap escrow with the deploy broadcast riding the same tx", async () => {
    const { publicClient, relayerWallet, l1Deployment } = sandbox.oxideStack
    const dai = l1Deployment.testToken as Address
    // Only the factory's CREATE2 commitment is under test, so the swap legs are marker addresses.
    const marker = (byte: string) => `0x${byte.repeat(20)}` as Address
    const swapEscrowFactory = await deploySwapEscrowFactory(
      relayerWallet as never,
      publicClient as never,
      { dai, usdc: marker("aa"), usdt: marker("bb"), weth: marker("ee"), router: marker("cc") },
    )
    const broadcasterArtifact = await getSipaBroadcasterArtifact()
    const deployed = await SIPABroadcasterContract.deploy(wallet, broadcasterArtifact).send({
      from: senderAccount.getAddress(),
      fee: { paymentMethod: sandbox.sponsoredFeePaymentMethod },
    })
    const broadcasterAddress = deployed.contract.address
    await receiverWallet.registerContract(
      (await node.getContract(broadcasterAddress))!,
      broadcasterArtifact,
    )
    const broadcaster = SIPABroadcasterContract.at(
      broadcasterAddress,
      broadcasterArtifact,
      receiverWallet as never,
    )

    const params = await createDirectPaylink(await openWindow(), SWAP_AMOUNT)
    const plan = planSwapOnWithdraw({
      swapEscrowFactory,
      output: "ETH",
      l1Recipient: L1_RECIPIENT.toString() as Address,
      amount: SWAP_AMOUNT,
      ...SWAP_TIPS,
      fpcFundingCut: await readFpcFundingCut(publicClient, l1Deployment.tokenPortal),
      relayerTip: SWAP_RELAYER_TIP,
    })
    const broadcast = swapBroadcastCall(broadcaster, plan, { swapEscrowFactory, dai })

    const { txHash, instance } = await claimToL1(
      params,
      EthAddress.fromString(plan.escrow),
      SWAP_TIPS,
      [broadcast],
    )

    // The burn pays the escrow, not the final recipient, and the enclave signed exactly that.
    const published = await readPublishedL1Claim(node, txHash, token, sandbox.teeSigner)
    expect(published).toHaveLength(1)
    const w = published[0]!
    expect(w.l1Recipient.toString().toLowerCase()).toBe(plan.escrow.toLowerCase())
    expect(w.amount).toBe(SWAP_AMOUNT)
    expect(w.processorTip).toBe(SWAP_TIPS.processorTip)
    expect(w.signedByEnclave).toBe(true)
    // The deployed factory agrees the burn recipient is the escrow these args deploy to.
    expect(
      (
        await predictSwapEscrowAddress(publicClient as never, swapEscrowFactory, plan.escrowArgs)
      ).toLowerCase(),
    ).toBe(plan.escrow.toLowerCase())
    // The broadcaster's discovery event landed in the burn tx.
    const effect = await node.getTxEffect(txHash)
    expect(
      effect!.data.publicLogs.some((log) => log.contractAddress.equals(broadcasterAddress)),
    ).toBe(true)

    expect(await isClaimed(params)).toBe(true)
    expect(
      await escrowBalance(receiverTokenService, instance.address, recipientAccount.getAddress()),
    ).toBe(0n)
  }, 600_000)
})
