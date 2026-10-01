/**
 * PaylinkSplit lifecycle (self-paid rail; the sponsored twin lives in sponsored.test.ts). Payout
 * approval is off-chain: members sign with their pot-signing key and `distribute` carries the
 * signatures.
 *   - setup -> fund (twice, SAME amount, same member) -> sign x2 (off-chain) -> distribute -> claim x2
 *   - replay/security: under-threshold set, cross-pot signature, non-roster key all revert;
 *     signatures over a stale total revert until members re-sign (exact-sum)
 *   - creator-only mode: threshold-many non-creator signatures do not pay out, the creator's does
 *   - refund on an expired creator-only pot (refund is mode-independent)
 *   - a 5-member roster paying out and claiming all 5 shares
 *   - same-day slot allocation: same PXE and wiped-wallet (fresh PXE) second/third pots
 *   - two DIFFERENT creators opening overlapping pots back to back on the same day
 *   - distribute with amounts that don't sum to the pot reverts
 *
 * Prerequisites: aztec start --local-network + Anvil on L1_RPC_URL.LOCAL
 */

import { beforeAll, it, describe, expect } from "vitest"
import {
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  setupAdditionalPXE,
  getChainTimestamp,
} from "../../utils/index.js"
import { setupOxideTokenSandbox } from "../../utils/oxideTokenSandbox.js"
import { BaseAccount } from "@aztec/aztec.js/account"
import { ContractService, DEFAULT_CONTRACTS, TokenService } from "../../../src/index.js"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { PaylinkService } from "../../../src/services/PaylinkService.js"
import { AztecNode } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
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
import { Point } from "@aztec/foundation/curves/grumpkin"
import {
  derivePotSigningPubkey,
  signPotProposal,
  type PotMemberSignature,
} from "../../../src/services/paylink/potSigning.js"
import type { PaylinkParams } from "../../../src/services/PaylinkService.js"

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
  // Pot-signing keys are per account, derived from a master secret; the roster commits pubkeys.
  const senderMaster = Fr.random()
  const receiverMaster = Fr.random()
  let senderPk: Point
  let receiverPk: Point
  let chain: { chainId: Fr; version: Fr }

  /** One member's off-chain signature over `amounts` for the pot behind `params`. */
  const signFor = async (
    master: Fr,
    memberIndex: number,
    params: PaylinkParams,
    amounts: bigint[],
    potAddress?: AztecAddress,
  ): Promise<PotMemberSignature> => {
    const address =
      potAddress ??
      (await senderService.getContractAddress(params))
    const { signature } = await signPotProposal({
      masterSecret: master,
      potAddress: address,
      ...chain,
      amounts,
    })
    return { memberIndex, signature }
  }

  const twoMemberPot = async (
    threshold: number,
    mode: "multisig" | "creator-only" = "multisig",
    expiresAt?: bigint,
  ) => {
    const members = [senderAccount.getAddress(), receiverAccount.getAddress()]
    const params = await senderService.mintSplitLink({
      members,
      signerPubkeys: [senderPk, receiverPk],
      threshold,
      mode,
      expiresAt: expiresAt ?? BigInt((await getChainTimestamp(node)) + 86400),
      token,
      masterSecret: Fr.random(),
    })
    return params
  }

  const fundBy = async (params: PaylinkParams, amount: bigint) => {
    const fund = await senderService.fundSplitLink(params, amount, {
      resolveSpendMetadata,
      resolveDepositSpendMetadata,
    })
    await fund.txPromise
  }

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
    token = sandbox.tokenContract.address
    tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.oxideToken)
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

    senderPk = await derivePotSigningPubkey(senderMaster)
    receiverPk = await derivePotSigningPubkey(receiverMaster)
    const info = await node.getNodeInfo()
    chain = { chainId: new Fr(info.l1ChainId), version: new Fr(info.rollupVersion) }
  }, 600_000)

  it("setup -> fund x2 -> sign x2 off-chain -> distribute -> claim_payout x2, with the replay guards", async () => {
    const params = await twoMemberPot(2)
    expect(params.paylinkType).toBe(DEFAULT_CONTRACTS.paylinkSplit)
    expect(params.members).toHaveLength(2)
    expect(params.signerPubkeys).toHaveLength(2)

    // Two IDENTICAL contributions by the same member accumulate — regression for the
    // consumed-authwit nullifier collision a fixed transfer nonce caused on repeats.
    await fundBy(params, 250000n)
    await fundBy(params, 250000n)

    const statusFunded = await receiverService.getSplitLinkStatus(params)
    expect(statusFunded.settled).toBe(false)
    expect(statusFunded.potTotal).toBe(500000n)
    expect(statusFunded.contributions).toHaveLength(2)
    expect(statusFunded.threshold).toBe(2)
    expect(statusFunded.memberCount).toBe(2)
    expect(statusFunded.mode).toBe("multisig")

    // Payout: 100000 to the sender, 400000 to the receiver. Both sign the same amounts off-chain.
    const amounts = [100000n, 400000n]
    const senderSig = await signFor(senderMaster, 0, params, amounts)
    const receiverSig = await signFor(receiverMaster, 1, params, amounts)

    // Under threshold: the creator's lone signature does not pay out a 2-of-2 pot.
    await expect(async () => {
      const d = await senderService.distributeSplit(params, amounts, [senderSig])
      await d.txPromise
    }).rejects.toThrow(/not enough signatures/)

    // A signature from a key that is not in the roster is rejected even at the right slot.
    const strangerSig = await signFor(Fr.random(), 1, params, amounts)
    await expect(async () => {
      const d = await senderService.distributeSplit(params, amounts, [senderSig, strangerSig])
      await d.txPromise
    }).rejects.toThrow(/invalid signature/)

    // Address-bound: the receiver's signature over the SAME amounts for another pot is rejected.
    const other = await twoMemberPot(2)
    const otherAddress = await senderService.getContractAddress(other)
    const foreignSig = await signFor(receiverMaster, 1, params, amounts, otherAddress)
    await expect(async () => {
      const d = await senderService.distributeSplit(params, amounts, [senderSig, foreignSig])
      await d.txPromise
    }).rejects.toThrow(/invalid signature/)

    // Cover-the-pot: a contribution landing after the signatures invalidates them; members re-sign.
    await fundBy(params, 100000n)
    await expect(async () => {
      const d = await senderService.distributeSplit(params, amounts, [senderSig, receiverSig])
      await d.txPromise
    }).rejects.toThrow(/amounts must cover the pot/)
    const resigned = [150000n, 450000n]
    const distribute = await senderService.distributeSplit(params, resigned, [
      await signFor(senderMaster, 0, params, resigned),
      await signFor(receiverMaster, 1, params, resigned),
    ])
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
    expect(receiverAfter - receiverBefore).toBe(450000n)

    const senderClaim = await senderService.claimSplitPayout(params)
    await senderClaim.txPromise

    const statusDrained = await senderService.getSplitLinkStatus(params)
    expect(statusDrained.pendingPayouts).toHaveLength(0)
  }, 2_400_000)

  it("creator-only: non-creator signatures never pay out, the creator's alone does", async () => {
    const params = await twoMemberPot(1, "creator-only")
    expect((await senderService.getSplitLinkStatus(params)).mode).toBe("creator-only")
    await fundBy(params, 300000n)

    const amounts = [0n, 300000n]
    // The receiver's valid signature is not the creator's — even though threshold is 1.
    await expect(async () => {
      const d = await receiverService.distributeSplit(params, amounts, [
        await signFor(receiverMaster, 1, params, amounts),
      ])
      await d.txPromise
    }).rejects.toThrow(/creator signature required/)

    // Any member may execute once they hold the creator's signature.
    const d = await receiverService.distributeSplit(params, amounts, [
      await signFor(senderMaster, 0, params, amounts),
    ])
    await d.txPromise
    const settled = await receiverService.getSplitLinkStatus(params)
    expect(settled.settled).toBe(true)
    expect(settled.pendingPayouts).toEqual([{ memberIndex: 1, amount: 300000n }])
  }, 1_800_000)

  it("refund works on an expired creator-only pot (refund is mode-independent)", async () => {
    const nowSec = Math.max(await getChainTimestamp(node), Math.floor(Date.now() / 1000))
    const params = await twoMemberPot(1, "creator-only", BigInt(nowSec + 3))
    // The funding proof takes longer than the expiry window, so the pot is expired by the refund.
    await fundBy(params, 120000n)
    const before = await tokenService.getBalance(senderAccount)
    const refund = await senderService.refundSplitLink(params)
    await refund.txPromise
    expect((await tokenService.getBalance(senderAccount)) - before).toBe(120000n)
    const status = await senderService.getSplitLinkStatus(params)
    expect(status.settled).toBe(false)
    expect(status.potTotal).toBe(0n)
  }, 1_800_000)

  it("money that reaches the escrow outside fund pays out with the pot, and after it", async () => {
    const params = await twoMemberPot(1, "creator-only")
    await fundBy(params, 100000n)
    // A plain transfer to the escrow: what a deposit by address becomes once it is parked.
    const escrow = await senderService.getContractAddress(params)
    const stray = await tokenService.sendToken(escrow, "50000", {
      useRawAmount: true,
      resolveSpendMetadata,
      resolveDepositSpendMetadata,
    })
    await stray.txPromise
    const before = await senderService.getSplitLinkStatus(params)
    expect(before.potTotal).toBe(100000n)
    expect(before.held - before.potTotal).toBe(50000n)

    // The signed amounts cover the slot and take the outside money with it.
    const amounts = [0n, 150000n]
    const receiverBefore = await receiverTokenService.getBalance(receiverAccount)
    const payout = await senderService.distributeSplit(params, amounts, [
      await signFor(senderMaster, 0, params, amounts),
    ])
    await payout.txPromise
    expect((await receiverTokenService.getBalance(receiverAccount)) - receiverBefore).toBe(150000n)
    const settled = await senderService.getSplitLinkStatus(params)
    expect(settled.settled).toBe(true)
    expect(settled.held).toBe(0n)

    // Money arriving after the payout is paid out again, slotless: the pot stays settled.
    const late = await tokenService.sendToken(escrow, "20000", {
      useRawAmount: true,
      resolveSpendMetadata,
      resolveDepositSpendMetadata,
    })
    await late.txPromise
    expect((await senderService.getSplitLinkStatus(params)).held).toBe(20000n)
    const again = [20000n, 0n]
    const senderBefore = await tokenService.getBalance(senderAccount)
    const second = await senderService.distributeSplit(
      params,
      again,
      [await signFor(senderMaster, 0, params, again)],
      { slotless: true },
    )
    await second.txPromise
    expect((await tokenService.getBalance(senderAccount)) - senderBefore).toBe(20000n)
    const after = await senderService.getSplitLinkStatus(params)
    expect(after.settled).toBe(true)
    expect(after.held).toBe(0n)
  }, 1_800_000)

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
    const extraPks = await Promise.all(extras.map(() => derivePotSigningPubkey(Fr.random())))

    const params = await senderService.mintSplitLink({
      members,
      signerPubkeys: [senderPk, receiverPk, ...extraPks],
      threshold: 2,
      expiresAt: BigInt((await getChainTimestamp(node)) + 86400),
      token,
      masterSecret: Fr.random(),
    })

    await fundBy(params, 500000n)

    const amounts = [60000n, 90000n, 100000n, 110000n, 140000n]
    const distribute = await senderService.distributeSplit(params, amounts, [
      await signFor(receiverMaster, 1, params, amounts),
      await signFor(senderMaster, 0, params, amounts),
    ])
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
        sendOptions: { from: extra.getAddress(), fee: { paymentMethod: receiverSponsoredFee } },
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
      svc.mintSplitLink({
        members,
        signerPubkeys: [senderPk, receiverPk],
        threshold: 1,
        expiresAt: BigInt(Math.floor(Date.now() / 1000) + 86400),
        token,
        masterSecret,
      })

    const p1 = await mk(senderService)
    // Same PXE: slot 0 is registered locally, so pot #2 takes the next slot.
    const p2 = await mk(senderService)
    expect(p2.secret.toBigInt()).not.toBe(p1.secret.toBigInt())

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
  }, 1_200_000)

  it("two different creators open overlapping pots back to back on the same day", async () => {
    // The self-paid twin of test/paylink/split/two-creators.test.ts: two accounts, two paylink
    // master secrets, mirrored rosters, same day. Nothing either setup emits may collide.
    const expiresAt = BigInt((await getChainTimestamp(node)) + 86400)
    const senderPot = await senderService.mintSplitLink({
      members: [senderAccount.getAddress(), receiverAccount.getAddress()],
      signerPubkeys: [senderPk, receiverPk],
      threshold: 1,
      expiresAt,
      token,
      masterSecret: Fr.random(),
    })
    const receiverPot = await receiverService.mintSplitLink(
      {
        members: [receiverAccount.getAddress(), senderAccount.getAddress()],
        signerPubkeys: [receiverPk, senderPk],
        threshold: 1,
        expiresAt,
        token,
        masterSecret: Fr.random(),
      },
    )

    const escrowOf = async (svc: PaylinkService, p: PaylinkParams) =>
      svc.getContractAddress(p)
    expect((await escrowOf(senderService, senderPot)).toString()).not.toBe(
      (await escrowOf(receiverService, receiverPot)).toString(),
    )

    // Both escrows are live and independent: the second creator's pot reads back its own config
    // and takes the first creator's contribution without touching the first pot.
    const receiverView = await receiverService.getSplitLinkStatus(receiverPot)
    expect(receiverView.memberCount).toBe(2)
    expect(receiverView.settled).toBe(false)
    expect(receiverView.potTotal).toBe(0n)

    await fundBy(senderPot, 100000n)
    const crossFund = await senderService.fundSplitLink(receiverPot, 100000n, {
      resolveSpendMetadata,
      resolveDepositSpendMetadata,
    })
    await crossFund.txPromise
    expect((await senderService.getSplitLinkStatus(senderPot)).potTotal).toBe(100000n)
    expect((await receiverService.getSplitLinkStatus(receiverPot)).potTotal).toBe(100000n)
  }, 1_800_000)

  it("distribute reverts when the amounts don't sum to the pot", async () => {
    const params = await twoMemberPot(1)
    await fundBy(params, 100000n)

    // Signs 90000 while the pot holds 100000 — the sum-equality assert must reject the payout.
    const short = [90000n, 0n]
    await expect(async () => {
      const d = await senderService.distributeSplit(params, short, [
        await signFor(senderMaster, 0, params, short),
      ])
      await d.txPromise
    }).rejects.toThrow(/amounts must sum to the pot/)
  }, 1_200_000)
})
