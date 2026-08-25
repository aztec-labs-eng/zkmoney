/**
 * PaylinkGroup lifecycle (self-paid rail; the sponsored twin lives in sponsored.test.ts). A group
 * is a long-running shared balance: no pot note, no expiry, repeated partial payouts straight out
 * of the escrow, and a close that bars contributions but never payouts.
 *   - setup -> contribute x2 (SAME amount, same member) -> a second member contributes ->
 *     multisig payout executed cross-PXE -> UNDER-draining close -> the residual paid out after it
 *   - security: under-threshold set, non-roster key, a re-submitted proposal, a second close, and
 *     a contribution after close all revert
 *   - creator-only mode: a non-creator signature does not pay out, the creator's alone does
 *   - two groups created back-to-back by one creator take distinct slots
 *
 * Prerequisites: aztec start --local-network + Anvil on L1_RPC_URL.LOCAL
 */

import { beforeAll, describe, expect, it } from "vitest"
import {
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  setupAdditionalPXE,
  waitForPaylinkDepositMined,
} from "../../utils"
import { setupAssertedTokenSandbox } from "../../utils/assertedTokenOxideSandbox"
import { BaseAccount } from "@aztec/aztec.js/account"
import { ContractService, DEFAULT_CONTRACTS, TokenService } from "../../../src"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { PaylinkService } from "../../../src/services/PaylinkService"
import { AztecNode } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { Contract, ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact } from "@aztec/aztec.js/abi"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { readFileSync } from "fs"
import { resolve } from "path"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../../../src/oxide/index.js"
import type { TeeSigner } from "@oxide/oxide-lib/types.js"
import { Point } from "@aztec/foundation/curves/grumpkin"
import {
  buildDistributeSignatures,
  derivePotSigningPubkey,
  padSplitSignerPubkeys,
  signGroupProposal,
} from "../../../src/services/paylink/potSigning"
import { padSplitMembers } from "../../../src/services/paylink/processors/SplitPaylinkProcessor"
import {
  padGroupPayoutLegs,
  parseGroupSalt,
} from "../../../src/services/paylink/processors/GroupPaylinkProcessor"
import type { PaylinkParams } from "../../../src/services/PaylinkService"
import type { GroupPayout, GroupSignature } from "@obsidion/core/types"

/** A salt in the range front-core mints: 0x-prefixed, 64 nibbles, below 2^253. */
const randomSalt = () =>
  `0x${(Fr.random().toBigInt() % (1n << 253n)).toString(16).padStart(64, "0")}`

describe("PaylinkGroup: shared-balance lifecycle", () => {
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
  const senderMaster = Fr.random()
  const receiverMaster = Fr.random()
  let senderPk: Point
  let receiverPk: Point
  let chain: { chainId: Fr; version: Fr }

  const groupAddressOf = (params: PaylinkParams) =>
    senderService.getContractAddress(
      DEFAULT_CONTRACTS.paylinkGroup,
      params.initHash,
      params.secret,
      params.taggingPublicKey,
    )

  /** One member's off-chain signature over `payout` for the group behind `params`. */
  const signFor = async (
    master: Fr,
    memberIndex: number,
    params: PaylinkParams,
    payout: GroupPayout,
    groupAddress?: AztecAddress,
  ): Promise<GroupSignature> => {
    const { signature } = await signGroupProposal({
      masterSecret: master,
      groupAddress: groupAddress ?? (await groupAddressOf(params)),
      ...chain,
      payout,
    })
    return { memberIndex, signature }
  }

  const twoMemberGroup = async (
    threshold: number,
    mode: "multisig" | "creator-only" = "multisig",
    masterSecret = Fr.random(),
  ) => {
    const params = await senderService.createGroup({
      members: [senderAccount.getAddress(), receiverAccount.getAddress()],
      signerPubkeys: [senderPk, receiverPk],
      threshold,
      mode,
      token,
      masterSecret,
    })
    await waitForPaylinkDepositMined(node, params)
    return params
  }

  /** The escrow's own view of its terminal nullifier, alongside the SDK's node probe. */
  const isClosedView = async (params: PaylinkParams) => {
    const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.paylinkGroup)
    const contract = await Contract.at(await groupAddressOf(params), artifact, wallet)
    const sim = await contract.methods.is_closed!().simulate({
      from: senderAccount.getAddress(),
      additionalScopes: [contract.address],
    })
    return sim.result as boolean
  }

  /** Drives `payout` straight at the contract, past the SDK's own leg-count guard. */
  const rawPayout = async (
    params: PaylinkParams,
    payout: GroupPayout,
    signatures: GroupSignature[],
  ) => {
    const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.paylinkGroup)
    const address = await groupAddressOf(params)
    const contract = await Contract.at(address, artifact, wallet)
    const { x, y } = padSplitSignerPubkeys(params.signerPubkeys!)
    const legs = padGroupPayoutLegs(payout)
    const interaction = contract.methods.payout!(
      padSplitMembers(params.members!),
      x,
      y,
      senderAccount.getAddress(),
      legs.recipients,
      legs.amounts,
      parseGroupSalt(payout.salt),
      payout.close ?? false,
      buildDistributeSignatures(params.members!.length, signatures),
      0,
    )
    // No legs means no token movement, so a plain send is enough — no escrow-spend pipeline.
    const sent = await interaction.send({
      from: senderAccount.getAddress(),
      additionalScopes: [address],
      sendMessagesAs: address,
    })
    return sent.wait()
  }

  const contributeAs = async (service: PaylinkService, params: PaylinkParams, amount: bigint) => {
    const tx = await service.contributeGroup(params, amount, {
      resolveSpendMetadata,
      resolveDepositSpendMetadata,
    })
    await tx.txPromise
  }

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
      "../../../../contracts/src/artifacts/target/paylink_group/paylink_group-PaylinkGroup.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkGroup, freshArtifact)

    await wallet.setAccounts([senderAccount])

    senderService = new PaylinkService(
      wallet,
      senderAccount,
      tokenService,
      contractService,
      undefined,
      teeSigner,
    )

    const receiverSetup = await setupAdditionalPXE(node)
    receiverAccount = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]!
    receiverWallet = receiverSetup.wallet
    receiverTokenService = await TokenService.create(
      receiverWallet,
      receiverAccount,
      token,
      teeSigner,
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
      teeSigner,
    )

    // The second member needs a private balance of its own to contribute with.
    const seed = await tokenService.sendToken(receiverAccount.getAddress(), "300000", {
      userAccount: senderAccount,
      useRawAmount: true,
      resolveSpendMetadata,
      resolveDepositSpendMetadata,
    })
    await seed.txPromise

    senderPk = await derivePotSigningPubkey(senderMaster)
    receiverPk = await derivePotSigningPubkey(receiverMaster)
    const info = await node.getNodeInfo()
    chain = { chainId: new Fr(info.l1ChainId), version: new Fr(info.rollupVersion) }
  }, 900_000)

  it("setup -> contribute x2 + cross-member -> payout -> replay refused -> close -> contribute refused", async () => {
    const params = await twoMemberGroup(2)
    expect(params.paylinkType).toBe(DEFAULT_CONTRACTS.paylinkGroup)
    expect(params.members).toHaveLength(2)

    const opened = await senderService.getGroupStatus(params)
    expect(opened.closed).toBe(false)
    expect(await isClosedView(params)).toBe(false)
    expect(opened.balance).toBe(0n)
    expect(opened.threshold).toBe(2)
    expect(opened.memberCount).toBe(2)
    expect(opened.mode).toBe("multisig")

    // Two IDENTICAL contributions by the same member accumulate — regression for the
    // consumed-authwit nullifier collision a fixed transfer nonce causes on repeats. Nothing
    // shared is replaced, so neither serializes against the other.
    await contributeAs(senderService, params, 250000n)
    await contributeAs(senderService, params, 250000n)
    // A second member contributes from its own PXE.
    await contributeAs(receiverService, params, 100000n)

    const funded = await senderService.getGroupStatus(params)
    expect(funded.balance).toBe(600000n)
    expect(funded.contributions).toHaveLength(3)
    expect(funded.contributions.filter((c) => c.memberIndex === 1)).toEqual([
      { memberIndex: 1, amount: 100000n },
    ])

    // The RECEIVER executes, spending token notes the SENDER contributed on another PXE, and pays
    // the SENDER — so the executor is neither the contributor nor the recipient. All three halves
    // only work because opening the group registers every roster member's escrow tag secret and
    // the payout tags its notes as the escrow.
    const payout: GroupPayout = { recipients: [0], amounts: [400000n], salt: randomSalt() }

    // Under threshold: the creator's lone signature does not pay out a 2-of-2 group.
    await expect(async () => {
      const tx = await senderService.executeGroupPayout(params, payout, [
        await signFor(senderMaster, 0, params, payout),
      ])
      await tx.txPromise
    }).rejects.toThrow(/not enough signatures/)

    // A signature from a key that is not in the roster is rejected even at the right slot.
    await expect(async () => {
      const tx = await senderService.executeGroupPayout(params, payout, [
        await signFor(senderMaster, 0, params, payout),
        await signFor(Fr.random(), 1, params, payout),
      ])
      await tx.txPromise
    }).rejects.toThrow(/invalid signature/)

    const signatures = [
      await signFor(senderMaster, 0, params, payout),
      await signFor(receiverMaster, 1, params, payout),
    ]
    const senderBeforePayout = await tokenService.getBalance(senderAccount)
    const paid = await receiverService.executeGroupPayout(params, payout, signatures)
    await paid.txPromise
    expect((await tokenService.getBalance(senderAccount)) - senderBeforePayout).toBe(400000n)

    const afterPayout = await senderService.getGroupStatus(params)
    expect(afterPayout.closed).toBe(false)
    expect(afterPayout.balance).toBe(200000n)
    expect(afterPayout.payouts).toHaveLength(1)
    expect(afterPayout.payouts[0]!.memberIndex).toBe(0)
    expect(afterPayout.payouts[0]!.amount).toBe(400000n)

    // The same signed proposal cannot execute twice — the proposal nullifier is already in the tree.
    await expect(async () => {
      const tx = await senderService.executeGroupPayout(params, payout, signatures)
      await tx.txPromise
    }).rejects.toThrow()

    // Close, deliberately UNDER-draining: 150000 of the remaining 200000. Nothing on chain forces a
    // close to empty the escrow, so the 50000 residual is the case that would strand funds if
    // closing barred payouts. The sender executes and the receiver is paid, exercising the
    // escrow-sender tagging in the other direction too.
    const closing: GroupPayout = {
      recipients: [1],
      amounts: [150000n],
      salt: randomSalt(),
      close: true,
    }
    const receiverBefore = await receiverTokenService.getBalance(receiverAccount)
    const closed = await senderService.closeGroup(params, closing, [
      await signFor(senderMaster, 0, params, closing),
      await signFor(receiverMaster, 1, params, closing),
    ])
    await closed.txPromise
    expect((await receiverTokenService.getBalance(receiverAccount)) - receiverBefore).toBe(150000n)

    const afterClose = await senderService.getGroupStatus(params)
    expect(afterClose.closed).toBe(true)
    // The contract's own probe agrees with the SDK's nullifier-tree read.
    expect(await isClosedView(params)).toBe(true)
    // "Closed" means "takes no further contributions", not "finished" — the residual is still here.
    expect(afterClose.balance).toBe(50000n)
    expect(afterClose.payouts).toHaveLength(2)

    // A closed group takes no further money.
    await expect(contributeAs(senderService, params, 10000n)).rejects.toThrow()

    // A second close re-emits the terminal marker and collides with the first.
    const reclose: GroupPayout = {
      recipients: [0],
      amounts: [50000n],
      salt: randomSalt(),
      close: true,
    }
    await expect(async () => {
      const tx = await senderService.closeGroup(params, reclose, [
        await signFor(senderMaster, 0, params, reclose),
        await signFor(receiverMaster, 1, params, reclose),
      ])
      await tx.txPromise
    }).rejects.toThrow()

    // A payout after the close still enforces the mode and threshold.
    const residual: GroupPayout = { recipients: [0], amounts: [50000n], salt: randomSalt() }
    await expect(async () => {
      const tx = await senderService.executeGroupPayout(params, residual, [
        await signFor(senderMaster, 0, params, residual),
      ])
      await tx.txPromise
    }).rejects.toThrow(/not enough signatures/)

    // ...and then drains the residual. This is the payout that used to be impossible.
    const senderBeforeResidual = await tokenService.getBalance(senderAccount)
    const drainResidual = await senderService.executeGroupPayout(params, residual, [
      await signFor(senderMaster, 0, params, residual),
      await signFor(receiverMaster, 1, params, residual),
    ])
    await drainResidual.txPromise
    expect((await tokenService.getBalance(senderAccount)) - senderBeforeResidual).toBe(50000n)

    const drained = await senderService.getGroupStatus(params)
    expect(drained.closed).toBe(true)
    expect(drained.balance).toBe(0n)
    expect(drained.payouts).toHaveLength(3)
  }, 3_600_000)

  it("a group drained to zero can still be closed with a zero-leg close", async () => {
    const params = await twoMemberGroup(1)
    await contributeAs(senderService, params, 90000n)

    // Drain it with an ordinary payout, leaving nothing to distribute.
    const payout: GroupPayout = { recipients: [1], amounts: [90000n], salt: randomSalt() }
    const paid = await senderService.executeGroupPayout(params, payout, [
      await signFor(senderMaster, 0, params, payout),
    ])
    await paid.txPromise
    const emptied = await senderService.getGroupStatus(params)
    expect(emptied.balance).toBe(0n)
    expect(emptied.closed).toBe(false)

    // An ordinary payout with no legs is a no-op and stays rejected — by the SDK, and by the
    // contract's own `legs > 0` assert when the call is driven past it.
    const noLegs: GroupPayout = { recipients: [], amounts: [], salt: randomSalt() }
    await expect(senderService.executeGroupPayout(params, noLegs, [])).rejects.toThrow(
      /at least one leg/,
    )
    await expect(
      rawPayout(params, noLegs, [await signFor(senderMaster, 0, params, noLegs)]),
    ).rejects.toThrow(/no payout legs/)

    // The close itself carries no legs. Without this an emptied group could never stop taking
    // money, because every close is a payout and every payout used to need a leg.
    const closing: GroupPayout = { recipients: [], amounts: [], salt: randomSalt(), close: true }
    const closed = await senderService.closeGroup(params, closing, [
      await signFor(senderMaster, 0, params, closing),
    ])
    await closed.txPromise

    const after = await senderService.getGroupStatus(params)
    expect(after.closed).toBe(true)
    expect(await isClosedView(params)).toBe(true)
    expect(after.balance).toBe(0n)
    // A zero-leg close records no ledger row: the earlier payout is still the only one.
    expect(after.payouts).toHaveLength(1)

    await expect(contributeAs(senderService, params, 10000n)).rejects.toThrow()
  }, 1_800_000)

  it("creator-only: a non-creator signature never pays out, the creator's alone does", async () => {
    const params = await twoMemberGroup(1, "creator-only")
    expect((await senderService.getGroupStatus(params)).mode).toBe("creator-only")
    await contributeAs(senderService, params, 120000n)

    const payout: GroupPayout = { recipients: [1], amounts: [120000n], salt: randomSalt() }

    // The receiver's valid signature is not the creator's — even though threshold is 1.
    await expect(async () => {
      const tx = await receiverService.executeGroupPayout(params, payout, [
        await signFor(receiverMaster, 1, params, payout),
      ])
      await tx.txPromise
    }).rejects.toThrow(/creator signature required/)

    // Any member may execute once they hold the creator's signature.
    const tx = await receiverService.executeGroupPayout(params, payout, [
      await signFor(senderMaster, 0, params, payout),
    ])
    await tx.txPromise
    const settled = await receiverService.getGroupStatus(params)
    expect(settled.balance).toBe(0n)
    expect(settled.payouts).toEqual([
      { memberIndex: 1, amount: 120000n, proposalHash: settled.payouts[0]!.proposalHash },
    ])
    expect(settled.closed).toBe(false)
  }, 2_400_000)

  it("two groups back-to-back from one creator take distinct slots", async () => {
    const masterSecret = Fr.random()
    const g1 = await twoMemberGroup(1, "multisig", masterSecret)
    const g2 = await twoMemberGroup(1, "multisig", masterSecret)
    expect(g2.secret.toBigInt()).not.toBe(g1.secret.toBigInt())
    expect((await senderService.getGroupStatus(g2)).balance).toBe(0n)
  }, 1_200_000)
})
