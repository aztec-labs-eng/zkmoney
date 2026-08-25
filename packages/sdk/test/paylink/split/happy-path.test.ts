/**
 * PaylinkSplit lifecycle (self-paid rail; the sponsored twin lives in sponsored.test.ts):
 *   - setup -> fund (twice, SAME amount, same member) -> approve x2 -> distribute -> claim x2
 *   - a 5-member roster paying out and claiming all 5 shares
 *   - same-day slot allocation: same PXE and wiped-wallet (fresh PXE) second/third pots
 *   - distribute with amounts that don't sum to the pot reverts
 *
 * Prerequisites: aztec start --local-network + Anvil on L1_RPC_URL.LOCAL
 */

import { beforeAll, it, describe, expect } from "vitest"
import {
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  setupAdditionalPXE,
  waitForPaylinkDepositMined,
  getChainTimestamp,
} from "../../utils"
import { setupAssertedTokenSandbox } from "../../utils/assertedTokenOxideSandbox"
import { BaseAccount } from "@aztec/aztec.js/account"
import { ContractService, DEFAULT_CONTRACTS, TokenService } from "../../../src"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { PaylinkService } from "../../../src/services/PaylinkService"
import { AztecNode } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact } from "@aztec/aztec.js/abi"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../../../src/oxide/index.js"
import type { TeeSigner } from "@oxide/oxide-lib/types.js"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"

describe("PaylinkSplit: shared-pot lifecycle", () => {
  let wallet: ObsidionWalletTest
  let senderAccount: BaseAccount
  let receiverAccount: BaseAccount
  let contractService: ContractService
  let token: AztecAddress
  let tokenService: TokenService
  let node: AztecNode
  let senderService: PaylinkService
  let receiverWallet: ObsidionWalletTest
  let receiverTokenService: TokenService
  let receiverService: PaylinkService
  let tokenInstance: ContractInstanceWithAddress
  let tokenArtifact: ContractArtifact
  let resolveSpendMetadata: SpendMetadataResolver
  let resolveDepositSpendMetadata: DepositSpendMetadataResolver
  let teeSigner: TeeSigner
  let receiverSponsoredFee: SponsoredFeePaymentMethod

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
    resolveDepositSpendMetadata = sandbox.resolveDepositSpendMetadata
    node = sandbox.node
    token = sandbox.tokenContract.address
    tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.assertedToken)
    tokenInstance = (await node.getContract(token)) as ContractInstanceWithAddress

    senderAccount = sandbox.accounts[SENDER_ACCOUNT_INDEX]!
    teeSigner = sandbox.teeSigner

    // Load fresh artifact from disk (bypasses vitest's cached static import)
    const artifactJsonPath = resolve(
      __dirname,
      "../../../../contracts/src/artifacts/target/paylink_split/paylink_split-PaylinkSplit.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkSplit, freshArtifact)

    await wallet.setAccounts([senderAccount])

    senderService = new PaylinkService(
      wallet,
      senderAccount,
      tokenService,
      contractService,
      undefined,
      sandbox.teeSigner,
    )

    const receiverSetup = await setupAdditionalPXE(node)
    receiverSponsoredFee = receiverSetup.sponsoredFeePaymentMethod
    receiverAccount = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]!
    receiverWallet = receiverSetup.wallet
    receiverTokenService = await TokenService.create(
      receiverWallet,
      receiverAccount,
      token,
      sandbox.teeSigner,
    )
    await receiverWallet.pxe.registerContractClass(tokenArtifact)
    await receiverWallet.pxe.registerContract(tokenInstance)
    await receiverWallet.setAccounts([receiverAccount])

    receiverService = new PaylinkService(
      receiverWallet,
      receiverAccount,
      receiverTokenService,
      contractService,
      undefined,
      sandbox.teeSigner,
    )
  }, 600_000)

  it("setup -> fund x2 -> approve x2 -> distribute -> claim_payout x2", async () => {
    const members = [senderAccount.getAddress(), receiverAccount.getAddress()]
    const params = await senderService.createSplitLink({
      members,
      threshold: 2,
      expiresAt: BigInt((await getChainTimestamp(node)) + 86400),
      token,
      masterSecret: Fr.random(),
    })
    expect(params.paylinkType).toBe(DEFAULT_CONTRACTS.paylinkSplit)
    expect(params.members).toHaveLength(2)
    await waitForPaylinkDepositMined(node, params)

    // Two IDENTICAL contributions by the same member accumulate — regression for the
    // consumed-authwit nullifier collision a fixed transfer nonce caused on repeats.
    for (const amount of [250000n, 250000n]) {
      const fund = await senderService.fundSplitLink(params, amount, {
        resolveSpendMetadata,
        resolveDepositSpendMetadata,
      })
      await fund.txPromise
    }

    const statusFunded = await receiverService.getSplitLinkStatus(params)
    expect(statusFunded.settled).toBe(false)
    expect(statusFunded.potTotal).toBe(500000n)
    expect(statusFunded.contributions).toHaveLength(2)
    expect(statusFunded.threshold).toBe(2)
    expect(statusFunded.memberCount).toBe(2)

    // Payout: 100000 to the sender, 400000 to the receiver. Both must sign the same amounts.
    const amounts = [100000n, 400000n]
    const receiverApprove = await receiverService.approveSplit(params, amounts)
    await receiverApprove.txPromise
    const senderApprove = await senderService.approveSplit(params, amounts)
    await senderApprove.txPromise

    const statusSigned = await senderService.getSplitLinkStatus(params)
    expect(statusSigned.approvals).toHaveLength(2)

    const distribute = await senderService.distributeSplit(params, amounts)
    await distribute.txPromise

    const statusSettled = await senderService.getSplitLinkStatus(params)
    expect(statusSettled.settled).toBe(true)
    expect(statusSettled.potTotal).toBe(0n)
    expect(statusSettled.pendingPayouts).toHaveLength(2)

    // Each member pulls their decided share.
    const receiverBefore = await receiverTokenService.getBalance(receiverAccount)
    const receiverClaim = await receiverService.claimSplitPayout(params)
    await receiverClaim.txPromise
    const receiverAfter = await receiverTokenService.getBalance(receiverAccount)
    expect(receiverAfter - receiverBefore).toBe(400000n)

    const senderClaim = await senderService.claimSplitPayout(params)
    await senderClaim.txPromise

    const statusDrained = await senderService.getSplitLinkStatus(params)
    expect(statusDrained.pendingPayouts).toHaveLength(0)
  }, 1_200_000)

  it("pays out a 5-member roster, every member claiming their share", async () => {
    // Three extra roster members: initializerless accounts on the receiver PXE (no deploy, no
    // fee juice — claims ride the sponsored FPC).
    const extras: BaseAccount[] = []
    for (let i = 0; i < 3; i++) {
      const manager = await receiverWallet.createSchnorrAccount(
        Fr.random(),
        Fr.random(),
        undefined,
        "schnorr_initializerless",
      )
      const completeAddress = await manager.getCompleteAddress()
      extras.push(manager.getAccountContract().getAccount(completeAddress) as BaseAccount)
    }
    const members = [
      senderAccount.getAddress(),
      receiverAccount.getAddress(),
      ...extras.map((a) => a.getAddress()),
    ]

    const params = await senderService.createSplitLink({
      members,
      threshold: 2,
      expiresAt: BigInt((await getChainTimestamp(node)) + 86400),
      token,
      masterSecret: Fr.random(),
    })
    await waitForPaylinkDepositMined(node, params)

    const fund = await senderService.fundSplitLink(params, 500000n, {
      resolveSpendMetadata,
      resolveDepositSpendMetadata,
    })
    await fund.txPromise

    const amounts = [60000n, 90000n, 100000n, 110000n, 140000n]
    const receiverApprove = await receiverService.approveSplit(params, amounts)
    await receiverApprove.txPromise
    const senderApprove = await senderService.approveSplit(params, amounts)
    await senderApprove.txPromise
    const distribute = await senderService.distributeSplit(params, amounts)
    await distribute.txPromise

    const settled = await senderService.getSplitLinkStatus(params)
    expect(settled.settled).toBe(true)
    expect(settled.pendingPayouts).toHaveLength(5)

    const senderClaim = await senderService.claimSplitPayout(params)
    await senderClaim.txPromise
    const receiverClaim = await receiverService.claimSplitPayout(params)
    await receiverClaim.txPromise
    for (const [i, extra] of extras.entries()) {
      const extraTokenService = await TokenService.create(receiverWallet, extra, token, teeSigner)
      const extraService = new PaylinkService(
        receiverWallet,
        extra,
        extraTokenService,
        contractService,
        undefined,
        teeSigner,
      )
      const before = await extraTokenService.getBalance(extra)
      const claim = await extraService.claimSplitPayout(params, {
        sendOptions: { fee: { paymentMethod: receiverSponsoredFee } },
      })
      await claim.txPromise
      expect((await extraTokenService.getBalance(extra)) - before).toBe(amounts[i + 2]!)
    }

    const drained = await senderService.getSplitLinkStatus(params)
    expect(drained.pendingPayouts).toHaveLength(0)
  }, 1_800_000)

  it("second pot same day: PXE fast-path and the on-chain init-nullifier scan both skip used slots", async () => {
    const members = [senderAccount.getAddress(), receiverAccount.getAddress()]
    const masterSecret = Fr.random()
    const mk = (svc: PaylinkService) =>
      svc.createSplitLink({
        members,
        threshold: 1,
        expiresAt: BigInt(Math.floor(Date.now() / 1000) + 86400),
        token,
        masterSecret,
      })

    const p1 = await mk(senderService)
    await waitForPaylinkDepositMined(node, p1)
    // Same PXE: slot 0 is registered locally, so pot #2 takes the next slot.
    const p2 = await mk(senderService)
    expect(p2.secret.toBigInt()).not.toBe(p1.secret.toBigInt())
    await waitForPaylinkDepositMined(node, p2)

    // Wiped wallet: a fresh PXE holds neither instance, so only the on-chain init nullifiers
    // can stop it re-deriving slots 0/1 — pot #3 must mine on slot 2 without a collision.
    const freshSetup = await setupAdditionalPXE(node)
    const freshSender = freshSetup.accounts[SENDER_ACCOUNT_INDEX]!
    const freshWallet = freshSetup.wallet
    await freshWallet.pxe.registerContractClass(tokenArtifact)
    await freshWallet.pxe.registerContract(tokenInstance)
    await freshWallet.setAccounts([freshSender])
    const freshTokenService = await TokenService.create(freshWallet, freshSender, token, teeSigner)
    const freshService = new PaylinkService(
      freshWallet,
      freshSender,
      freshTokenService,
      contractService,
      undefined,
      teeSigner,
    )
    const p3 = await mk(freshService)
    expect(p3.secret.toBigInt()).not.toBe(p1.secret.toBigInt())
    expect(p3.secret.toBigInt()).not.toBe(p2.secret.toBigInt())
    await waitForPaylinkDepositMined(node, p3)
  }, 1_200_000)

  it("distribute reverts when the amounts don't sum to the pot", async () => {
    const members = [senderAccount.getAddress(), receiverAccount.getAddress()]
    const params = await senderService.createSplitLink({
      members,
      threshold: 1,
      expiresAt: BigInt((await getChainTimestamp(node)) + 86400),
      token,
      masterSecret: Fr.random(),
    })
    await waitForPaylinkDepositMined(node, params)

    const fund = await senderService.fundSplitLink(params, 100000n, {
      resolveSpendMetadata,
      resolveDepositSpendMetadata,
    })
    await fund.txPromise

    // Signs 90000 while the pot holds 100000 — the sum-equality assert must reject the payout.
    const short = [90000n, 0n]
    const approve = await senderService.approveSplit(params, short)
    await approve.txPromise

    await expect(async () => {
      const d = await senderService.distributeSplit(params, short)
      await d.txPromise
    }).rejects.toThrow(/amounts must sum to the pot/)
  }, 1_200_000)
})
