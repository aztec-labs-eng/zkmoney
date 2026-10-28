/**
 * PaylinkSplit lifecycle (self-paid rail; the sponsored twin lives in sponsored.sandbox.test.ts).
 * Every action but `fund` and `push` is a proposal the members sign off-chain with their pot keys.
 *   - fund x2 -> PAY with debits; under-threshold, foreign-key, cross-pot, expired and replayed
 *     approvals revert; a fresh salt runs
 *   - supersede and cancel; an approval never runs at another entrypoint or as another action
 *   - creator-only: only the creator's approval runs
 *   - CLOSE credits shares and pushes them in the same tx; after close fund, PAY and CLOSE revert;
 *     late money leaves through SWEEP
 *   - a REFUND signed before a late fund reverts; proposed again, it returns the late amount too
 *   - refund date: open slots push back to their members past it, never before
 *   - a 10-member close pushes 8 credits inline and the other 2 in one follow-up batch
 *   - a close signed before another payment ran, and a second sweep of the same money, revert
 *   - same-day slot allocation and two creators overlapping
 *   - a replayed approval, a non-member's push, a 2-of-2 close paid inline, PAY outside the roster
 *
 * Prerequisites: aztec start --local-network + Anvil on L1_RPC_URL.LOCAL
 */

import { beforeAll, it, describe, expect } from "vitest"
import {
  DEFAULT_ACCOUNT_INDEX,
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  setupAdditionalPXE,
  getChainTimestamp,
} from "../../utils/index.js"
import { setupOxideTokenSandbox } from "../../utils/oxide/oxideTokenSandbox.js"
import { BaseAccount } from "@aztec-labs/aztec.js/account"
import { ContractService, DEFAULT_CONTRACTS, TokenService } from "../../../src/index.js"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { PaylinkService } from "../../../src/services/paylink/PaylinkService.js"
import { AztecNode } from "@aztec-labs/aztec.js/node"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import { ContractInstanceWithAddress } from "@aztec-labs/aztec.js/contracts"
import { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../../../src/oxide/index.js"
import type { TeeSigner } from "@oxide/oxide-lib/types.js"
import { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { Point } from "@aztec-labs/foundation/curves/grumpkin"
import {
  derivePotSigningPubkey,
  newPotProposal,
  signPotProposal,
  type PotAction,
  type PotMemberSignature,
  type PotProposal,
} from "../../../src/services/paylink/pot/potSigning.js"
import type { PaylinkParams } from "../../../src/services/paylink/PaylinkService.js"
import { computePotProposalHash as computeHash } from "../../../src/services/paylink/pot/potSigning.js"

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

  /** One member's off-chain approval of `proposal` for the pot behind `params`. */
  const signFor = async (
    master: Fr,
    memberIndex: number,
    params: PaylinkParams,
    proposal: PotProposal,
    potAddress?: AztecAddress,
  ): Promise<PotMemberSignature> => {
    const address = potAddress ?? (await senderService.getContractAddress(params))
    const { signature } = await signPotProposal({
      masterSecret: master,
      potAddress: address,
      ...chain,
      proposal,
    })
    return { memberIndex, signature }
  }

  /** A proposal whose deadline follows the chain clock, which runs ahead of the wall clock here. */
  const proposalFor = async (
    action: PotAction,
    params: PaylinkParams,
    partial: Partial<Omit<PotProposal, "action">> = {},
  ) => {
    // Close, refund and sweep run only against the slot sum and action count their signers saw.
    const binds = action === "close" || action === "refund" || action === "sweep"
    const status = binds ? await senderService.getSplitLinkStatus(params) : undefined
    return newPotProposal(action, params.members!.length, {
      validUntil: BigInt((await getChainTimestamp(node)) + 7 * 86400),
      slotsTotal: status?.potTotal ?? 0n,
      approvedActions: status?.approvedActions ?? 0,
      ...partial,
    })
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
      expiresAt,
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

  it("fund x2 -> PAY with debits, with the approval guards", async () => {
    const params = await twoMemberPot(2)
    expect(params.paylinkType).toBe(DEFAULT_CONTRACTS.paylinkSplit)
    expect(params.potExpiresAt).toBe(0n)

    // Two IDENTICAL contributions by the same member accumulate — regression for the
    // consumed-authwit nullifier collision a fixed transfer nonce caused on repeats.
    await fundBy(params, 250000n)
    await fundBy(params, 250000n)

    const funded = await receiverService.getSplitLinkStatus(params)
    expect(funded.ended).toBeNull()
    expect(funded.slots).toEqual([500000n, 0n])
    expect(funded.contributions).toHaveLength(2)
    expect(funded).toMatchObject({ threshold: 2, memberCount: 2, mode: "multisig" })

    const pay = await proposalFor("pay", params, {
      legs: [{ to: receiverAccount.getAddress(), amount: 100000n }],
      debits: [100000n, 0n],
      memo: "dinner",
    })
    const senderSig = await signFor(senderMaster, 0, params, pay)
    const receiverSig = await signFor(receiverMaster, 1, params, pay)

    await expect(senderService.executePotProposal(params, pay, [senderSig])).rejects.toThrow(
      /not enough signatures/,
    )
    const strangerSig = await signFor(Fr.random(), 1, params, pay)
    await expect(
      senderService.executePotProposal(params, pay, [senderSig, strangerSig]),
    ).rejects.toThrow(/invalid signature/)
    const other = await twoMemberPot(2)
    const foreignSig = await signFor(
      receiverMaster,
      1,
      params,
      pay,
      await senderService.getContractAddress(other),
    )
    await expect(
      senderService.executePotProposal(params, pay, [senderSig, foreignSig]),
    ).rejects.toThrow(/invalid signature/)
    const expired = { ...pay, validUntil: BigInt((await getChainTimestamp(node)) - 60) }
    await expect(
      senderService.executePotProposal(params, expired, [
        await signFor(senderMaster, 0, params, expired),
        await signFor(receiverMaster, 1, params, expired),
      ]),
    ).rejects.toThrow()

    const receiverBefore = await receiverTokenService.getBalance(receiverAccount)
    await senderService.executePotProposal(params, pay, [senderSig, receiverSig])
    expect((await receiverTokenService.getBalance(receiverAccount)) - receiverBefore).toBe(100000n)
    const paid = await senderService.getSplitLinkStatus(params)
    expect(paid.slots).toEqual([400000n, 0n])
    expect(paid.approvedActions).toBe(1)
    expect(await senderService.executedPotProposals(params, [computeHash(pay)])).toEqual([true])

    // The same approval runs once; the same payment under a new salt is a new proposal.
    await expect(
      senderService.executePotProposal(params, pay, [senderSig, receiverSig]),
    ).rejects.toThrow()
    const again = { ...pay, salt: Fr.random() }
    await senderService.executePotProposal(params, again, [
      await signFor(senderMaster, 0, params, again),
      await signFor(receiverMaster, 1, params, again),
    ])
    expect((await senderService.getSplitLinkStatus(params)).slots).toEqual([300000n, 0n])
  }, 2_400_000)

  it("supersede and cancel: a replaced or cancelled approval never runs", async () => {
    const params = await twoMemberPot(1, "creator-only")
    await fundBy(params, 100000n)
    const sign = (p: PotProposal) => signFor(senderMaster, 0, params, p)
    const leg = (amount: bigint) => ({ to: receiverAccount.getAddress(), amount })

    const a = await proposalFor("pay", params, { legs: [leg(10000n)], debits: [10000n, 0n] })
    const b = await proposalFor("pay", params, {
      legs: [leg(20000n)],
      debits: [20000n, 0n],
      supersedes: new Fr(BigInt(computeHash(a))),
    })
    await senderService.executePotProposal(params, a, [await sign(a)])
    await expect(senderService.executePotProposal(params, b, [await sign(b)])).rejects.toThrow()

    const c = await proposalFor("pay", params, { legs: [leg(10000n)], debits: [10000n, 0n] })
    const cancel = await proposalFor("cancel", params, {
      supersedes: new Fr(BigInt(computeHash(c))),
    })
    await senderService.executePotProposal(params, cancel, [await sign(cancel)])
    await expect(senderService.executePotProposal(params, c, [await sign(c)])).rejects.toThrow()
    expect(await senderService.executedPotProposals(params, [computeHash(c)])).toEqual([true])
  }, 1_800_000)

  it("an approval never runs at another entrypoint or as another action", async () => {
    const params = await twoMemberPot(1, "creator-only")
    await fundBy(params, 100000n)
    const pay = await proposalFor("pay", params, {
      legs: [{ to: receiverAccount.getAddress(), amount: 1000n }],
      debits: [1000n, 0n],
    })
    const paySig = await signFor(senderMaster, 0, params, pay)
    const asClose = { ...pay, action: "close" as const, debits: [0n, 0n], shares: [99000n, 0n] }
    await expect(senderService.executePotProposal(params, asClose, [paySig])).rejects.toThrow(
      /invalid signature/,
    )
    const asCancel = {
      ...pay,
      action: "cancel" as const,
      legs: [],
      debits: [0n, 0n],
      supersedes: Fr.random(),
    }
    await expect(senderService.executePotProposal(params, asCancel, [paySig])).rejects.toThrow(
      /invalid signature/,
    )

    const refund = await proposalFor("refund", params)
    const refundSig = await signFor(senderMaster, 0, params, refund)
    const refundAsClose = { ...refund, action: "close" as const, shares: [100000n, 0n] }
    await expect(
      senderService.executePotProposal(params, refundAsClose, [refundSig]),
    ).rejects.toThrow(/invalid signature/)
  }, 1_800_000)

  it("creator-only: a member's approval never runs, the creator's does, and close pays out at once", async () => {
    const params = await twoMemberPot(1, "creator-only")
    expect((await senderService.getSplitLinkStatus(params)).mode).toBe("creator-only")
    await fundBy(params, 300000n)

    const close = await proposalFor("close", params, { shares: [0n, 300000n] })
    await expect(
      receiverService.executePotProposal(params, close, [
        await signFor(receiverMaster, 1, params, close),
      ]),
    ).rejects.toThrow(/creator signature required/)

    // Any member may run it once they hold the creator's approval; the share is pushed in the close.
    const receiverBefore = await receiverTokenService.getBalance(receiverAccount)
    const run = await receiverService.executePotProposal(params, close, [
      await signFor(senderMaster, 0, params, close),
    ])
    expect(await run.followUps).toEqual({ txHashes: [] })
    const closed = await receiverService.getSplitLinkStatus(params)
    expect(closed.ended).toBe("closed")
    expect(closed.pendingPayouts).toEqual([])
    expect((await receiverTokenService.getBalance(receiverAccount)) - receiverBefore).toBe(300000n)
  }, 1_800_000)

  it("after close: fund, PAY and CLOSE revert, and late money leaves through SWEEP", async () => {
    const params = await twoMemberPot(1, "creator-only")
    await fundBy(params, 100000n)
    const sign = (p: PotProposal) => signFor(senderMaster, 0, params, p)
    const close = await proposalFor("close", params, { shares: [60000n, 40000n] })
    await senderService.executePotProposal(params, close, [await sign(close)])

    await expect(fundBy(params, 1000n)).rejects.toThrow()
    const pay = await proposalFor("pay", params, {
      legs: [{ to: receiverAccount.getAddress(), amount: 1n }],
      debits: [0n, 0n],
    })
    await expect(senderService.executePotProposal(params, pay, [await sign(pay)])).rejects.toThrow()
    const second = await proposalFor("close", params, { shares: [1n, 0n] })
    await expect(
      senderService.executePotProposal(params, second, [await sign(second)]),
    ).rejects.toThrow()

    // A plain transfer to the escrow, which is what a deposit by address becomes once parked.
    const escrow = await senderService.getContractAddress(params)
    const late = await tokenService.sendToken(escrow, "20000", {
      useRawAmount: true,
      resolveSpendMetadata,
      resolveDepositSpendMetadata,
    })
    await late.txPromise
    expect((await senderService.getSplitLinkStatus(params)).held).toBe(20000n)

    const stranger = await proposalFor("sweep", params, {
      legs: [{ to: await AztecAddress.random(), amount: 20000n }],
    })
    await expect(
      senderService.executePotProposal(params, stranger, [await sign(stranger)]),
    ).rejects.toThrow(/leg outside roster/)
    const sweep = await proposalFor("sweep", params, { shares: [0n, 20000n] })
    await receiverService.getSplitLinkStatus(params)
    const twice = { ...sweep, salt: Fr.random() }
    const receiverBefore = await receiverTokenService.getBalance(receiverAccount)
    await senderService.executePotProposal(params, sweep, [await sign(sweep)])
    expect((await receiverTokenService.getBalance(receiverAccount)) - receiverBefore).toBe(20000n)
    expect((await senderService.getSplitLinkStatus(params)).held).toBe(0n)
    // A second sweep priced on the same state never runs, even with the slots back where they were.
    await expect(
      senderService.executePotProposal(params, twice, [await sign(twice)]),
    ).rejects.toThrow(/pot changed since signing/)
  }, 2_400_000)

  it("a close signed before another approved payment ran reverts", async () => {
    const params = await twoMemberPot(1, "creator-only")
    await fundBy(params, 100000n)
    const sign = (p: PotProposal) => signFor(senderMaster, 0, params, p)
    const close = await proposalFor("close", params, { shares: [100000n, 0n] })
    // Debits nothing, so the slot sum the close names still holds.
    const pay = await proposalFor("pay", params, {
      legs: [{ to: receiverAccount.getAddress(), amount: 1000n }],
    })
    await senderService.executePotProposal(params, pay, [await sign(pay)])
    await expect(
      senderService.executePotProposal(params, close, [await sign(close)]),
    ).rejects.toThrow(/pot changed since signing/)
  }, 1_800_000)

  it("REFUND signed before a late fund reverts; proposed again, it returns each slot in full", async () => {
    const params = await twoMemberPot(1, "creator-only")
    await fundBy(params, 50000n)
    const stale = await proposalFor("refund", params)
    const staleSig = await signFor(senderMaster, 0, params, stale)
    // A refund runs only against the slot sum its signers saw.
    await fundBy(params, 1000n)
    await expect(senderService.executePotProposal(params, stale, [staleSig])).rejects.toThrow(
      /slots changed since signing/,
    )
    const refund = await proposalFor("refund", params)
    const before = await tokenService.getBalance(senderAccount)
    await senderService.executePotProposal(params, refund, [
      await signFor(senderMaster, 0, params, refund),
    ])
    expect((await tokenService.getBalance(senderAccount)) - before).toBe(51000n)
    const status = await senderService.getSplitLinkStatus(params)
    expect(status.ended).toBe("refunded")
    expect(status.potTotal).toBe(0n)
  }, 1_800_000)

  it("refund date: open slots push back to their members past it, never before", async () => {
    const undated = await twoMemberPot(1, "creator-only")
    await fundBy(undated, 10000n)
    await expect(senderService.pushSplitSlots(undated, [0])).rejects.toThrow(/still open/)

    const nowSec = Math.max(await getChainTimestamp(node), Math.floor(Date.now() / 1000))
    const params = await twoMemberPot(1, "creator-only", BigInt(nowSec + 3))
    // The funding proof takes longer than the refund window, so the date has passed by the push.
    await fundBy(params, 120000n)
    const before = await tokenService.getBalance(senderAccount)
    // The receiver pushes the sender's slot: the money still goes to the sender.
    const pushed = await receiverService.pushSplitCredits(params, { afterRefundDate: true })
    expect(pushed).toHaveLength(1)
    expect((await tokenService.getBalance(senderAccount)) - before).toBe(120000n)
    const status = await senderService.getSplitLinkStatus(params)
    expect(status.ended).toBeNull()
    expect(status.potTotal).toBe(0n)
    // Pushing an empty slot is a clean no-op.
    await senderService.pushSplitSlots(params, [0, 1])
  }, 1_800_000)

  it("a 10-member close pushes 8 inline, and one follow-up batch pushes the other 2", async () => {
    // Eight extra roster members: initializerless accounts on the receiver PXE (no deploy, no
    // fee juice). Nobody claims: pushes land on their roster addresses.
    const extras: BaseAccount[] = []
    for (let i = 0; i < 8; i++) {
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
      token,
      masterSecret: Fr.random(),
    })
    await fundBy(params, 550000n)

    const close = await proposalFor("close", params, {
      shares: members.map((_, i) => BigInt(10000 * (i + 1))),
    })
    const run = await senderService.executePotProposal(params, close, [
      await signFor(receiverMaster, 1, params, close),
      await signFor(senderMaster, 0, params, close),
    ])
    const pushes = await run.followUps
    const status = await senderService.getSplitLinkStatus(params)
    expect(status.ended).toBe("closed")
    expect(status.pendingPayouts).toEqual([])
    expect(status.slots.every((s) => s === 0n)).toBe(true)
    expect(run.txHash).toBeTruthy()
    expect(pushes.error).toBeUndefined()
    expect(pushes.txHashes).toHaveLength(1)

    // Another member finding nothing left pushes nothing. Opening the pot also registers its tags.
    expect(await receiverService.pushSplitCredits(params)).toEqual([])
    const extra = extras[0]!
    const extraTokenService = await TokenService.create(receiverWallet, extra, token, teeSigner)
    expect(await extraTokenService.getBalance(extra)).toBe(30000n)
  }, 2_400_000)

  it("second pot same day: the PXE skips used slots, and a wiped wallet still mints a new pot", async () => {
    const members = [senderAccount.getAddress(), receiverAccount.getAddress()]
    const masterSecret = Fr.random()
    const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 86400)
    const mk = (svc: PaylinkService, expiry: bigint | undefined = expiresAt) =>
      svc.mintSplitLink({
        members,
        signerPubkeys: [senderPk, receiverPk],
        threshold: 1,
        expiresAt: expiry,
        token,
        masterSecret,
      })

    const p1 = await mk(senderService)
    // Same PXE, same config: slot 0's keys are registered locally, so pot #2 takes the next slot.
    const p2 = await mk(senderService)
    expect(p2.secret.toBigInt()).not.toBe(p1.secret.toBigInt())
    // Another config: the slot check goes by keys, not by the address the config moves.
    const p2b = await mk(senderService, expiresAt + 1n)
    expect(p2b.secret.toBigInt()).not.toBe(p1.secret.toBigInt())
    expect(p2b.secret.toBigInt()).not.toBe(p2.secret.toBigInt())

    // Wiped wallet: a fresh PXE holds no pot, and a pot leaves nothing on chain that its keys alone
    // name, so the slot can repeat. The address commits to the config, so the pot is a new one.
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
    const p3 = await mk(freshService, expiresAt + 2n)
    const addresses = await Promise.all(
      [p1, p2, p2b, p3].map(async (p) => (await senderService.getContractAddress(p)).toString()),
    )
    expect(new Set(addresses).size).toBe(4)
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
    const receiverPot = await receiverService.mintSplitLink({
      members: [receiverAccount.getAddress(), senderAccount.getAddress()],
      signerPubkeys: [receiverPk, senderPk],
      threshold: 1,
      expiresAt,
      token,
      masterSecret: Fr.random(),
    })

    const escrowOf = async (svc: PaylinkService, p: PaylinkParams) => svc.getContractAddress(p)
    expect((await escrowOf(senderService, senderPot)).toString()).not.toBe(
      (await escrowOf(receiverService, receiverPot)).toString(),
    )

    // Both escrows are live and independent: the second creator's pot reads back its own config
    // and takes the first creator's contribution without touching the first pot.
    const receiverView = await receiverService.getSplitLinkStatus(receiverPot)
    expect(receiverView.memberCount).toBe(2)
    expect(receiverView.ended).toBeNull()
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

  /** An account outside every roster, on its own PXE. */
  let outsiderSetup:
    | {
        wallet: ObsidionWalletTest
        account: BaseAccount
        tokens: TokenService
        service: PaylinkService
      }
    | undefined
  const outsider = async () => {
    if (outsiderSetup) return outsiderSetup
    const setup = await setupAdditionalPXE(node)
    const account = setup.accounts[DEFAULT_ACCOUNT_INDEX]!
    await setup.wallet.pxe.registerContractClass(tokenArtifact)
    await setup.wallet.pxe.registerContract(tokenInstance)
    await setup.wallet.setAccounts([account])
    const tokens = await TokenService.create(setup.wallet, account, token, teeSigner)
    const service = new PaylinkService(
      setup.wallet,
      account,
      tokens,
      contractService,
      undefined,
      teeSigner,
    )
    outsiderSetup = { wallet: setup.wallet, account, tokens, service }
    return outsiderSetup
  }

  it("a replayed approval reverts whichever member runs it", async () => {
    const params = await twoMemberPot(2)
    await fundBy(params, 100000n)
    const pay = await proposalFor("pay", params, {
      legs: [{ to: receiverAccount.getAddress(), amount: 10000n }],
      debits: [10000n, 0n],
    })
    const sigs = [
      await signFor(senderMaster, 0, params, pay),
      await signFor(receiverMaster, 1, params, pay),
    ]
    // Opening the pot first lets the receiver's PXE find the payment.
    await receiverService.getSplitLinkStatus(params)
    const receiverBefore = await receiverTokenService.getBalance(receiverAccount)
    await senderService.executePotProposal(params, pay, sigs)
    const receiverPaid = await receiverTokenService.getBalance(receiverAccount)
    expect(receiverPaid - receiverBefore).toBe(10000n)
    await expect(receiverService.executePotProposal(params, pay, sigs)).rejects.toThrow()
    expect(await receiverTokenService.getBalance(receiverAccount)).toBe(receiverPaid)
    expect((await senderService.getSplitLinkStatus(params)).slots).toEqual([90000n, 0n])
  }, 1_800_000)

  it("a non-member holding the link pushes a member's slot, and the money reaches the member", async () => {
    const out = await outsider()
    const nowSec = Math.max(await getChainTimestamp(node), Math.floor(Date.now() / 1000))
    const params = await twoMemberPot(1, "creator-only", BigInt(nowSec + 3))
    await fundBy(params, 70000n)
    const senderBefore = await tokenService.getBalance(senderAccount)
    const outsiderBefore = await out.tokens.getBalance(out.account)
    const pushed = await out.service.pushSplitCredits(params, { afterRefundDate: true })
    expect(pushed).toHaveLength(1)
    expect((await tokenService.getBalance(senderAccount)) - senderBefore).toBe(70000n)
    expect(await out.tokens.getBalance(out.account)).toBe(outsiderBefore)
    expect((await senderService.getSplitLinkStatus(params)).potTotal).toBe(0n)
  }, 1_800_000)

  it("a 2-of-2 close pays both shares inline, with no follow-up push", async () => {
    const params = await twoMemberPot(2)
    await fundBy(params, 100000n)
    const close = await proposalFor("close", params, { shares: [30000n, 70000n] })
    const sigs = [
      await signFor(senderMaster, 0, params, close),
      await signFor(receiverMaster, 1, params, close),
    ]
    await receiverService.getSplitLinkStatus(params)
    const senderBefore = await tokenService.getBalance(senderAccount)
    const receiverBefore = await receiverTokenService.getBalance(receiverAccount)
    const run = await receiverService.executePotProposal(params, close, sigs)
    expect(await run.followUps).toEqual({ txHashes: [] })
    expect((await tokenService.getBalance(senderAccount)) - senderBefore).toBe(30000n)
    expect((await receiverTokenService.getBalance(receiverAccount)) - receiverBefore).toBe(70000n)
    const status = await senderService.getSplitLinkStatus(params)
    expect(status.ended).toBe("closed")
    expect(status.pendingPayouts).toEqual([])
    expect(status.held).toBe(0n)
  }, 1_800_000)

  it("PAY reaches someone outside the roster", async () => {
    const out = await outsider()
    const params = await twoMemberPot(1, "creator-only")
    await fundBy(params, 50000n)
    const pay = await proposalFor("pay", params, {
      legs: [{ to: out.account.getAddress(), amount: 20000n }],
      debits: [20000n, 0n],
    })
    const before = await out.tokens.getBalance(out.account)
    await senderService.executePotProposal(params, pay, [
      await signFor(senderMaster, 0, params, pay),
    ])
    // A payee outside the roster sees the note once its wallet knows the pot as a sender.
    await out.wallet.registerSender(await senderService.getContractAddress(params))
    expect((await out.tokens.getBalance(out.account)) - before).toBe(20000n)
    expect((await senderService.getSplitLinkStatus(params)).slots).toEqual([30000n, 0n])
  }, 1_800_000)
})
