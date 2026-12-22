import {
  nestedWithdrawal,
  planPayout,
  planWithdrawal,
  type WithdrawalOptions,
} from "../withdrawal/plainWithdrawal.js"
import type { WithdrawOperation } from "../../oxide/withdrawal/plainWithdrawal.js"

import { type Account, NO_FROM } from "@aztec-labs/aztec.js/account"
import { computeAuthWitMessageHash } from "@aztec-labs/aztec.js/authorization"
import type { ObsidionWallet, TxHashCallback } from "../../obsidion/ObsidionWallet.js"
import { ObsidionAccount } from "../../obsidion/alpha/account/ObsidionAccount.js"
import {
  buildSponsoredTeeOperation,
  type SponsoredTeeOperationArgs,
} from "../tee/sponsoredTeeOperation.js"
import { MAX_SPONSORED_CALLS } from "../../feePaymentMethod/claimFpc/sponsoredCall.js"
import { sponsoredAccounts } from "../claimFpc/sponsoredAccounts.js"
import { claimFpcPolicySponsorsAnyCall } from "../../feePaymentMethod/claimFpc/claimSponsoredCall.js"
import {
  type ClaimSponsorContext,
  type PreauthorizedIntents,
  authorizeSponsoredBatch,
  chainInfoFields,
  preauthorizedBatch,
  contractClassWitness,
  registerSponsorFpc,
  giftVoucherInteraction,
  linkChainInfo,
} from "../claimFpc/claimSponsor.js"
import { buildOperationCall } from "./claim/paylinkClaimSubmit.js"
import { buildTokenOperationCall } from "../tee/tokenOperationCall.js"
import type { Operation } from "../../oxide/index.js"
import { paylinkL1ClaimArgs, type PaylinkL1Proof } from "./claim/paylinkL1Claim.js"
import { makePaylinkSpendMetadataResolver } from "./claim/paylinkSpendMetadata.js"
import { getUserPayloadHash } from "@oxide/oxide-lib/content_hash.js"
import { type MethodOptions, ServiceBase } from "../ServiceBase.js"
import { prepareDepositSubmit } from "./create/paylinkDepositSubmit.js"
import type { TokenService } from "../token/TokenService.js"
import type { FieldLike } from "@aztec-labs/aztec.js/abi"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  type ContractService,
  DEFAULT_CONTRACTS,
  type ContractName,
  ensureContractRegisteredInPXE,
} from "@obsidion/contracts"
import { OxideTokenContract, type Transfer as TransferEvent } from "@obsidion/contracts"
import {
  buildTransferMetaForSend,
  decodeTransferMeta,
  fieldLikeToFr,
  type TransferMeta,
} from "../token/transferMeta.js"
import type { ScannedTransferEvent } from "../token/transferEventSource.js"
import {
  type ContractInstanceWithAddress,
  getContractInstanceFromInstantiationParams,
} from "@aztec-labs/stdlib/contract"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { PublicKey } from "@aztec-labs/stdlib/keys"
import type { EthAddress } from "@aztec-labs/aztec.js/addresses"
import type { TxReceipt } from "@aztec-labs/aztec.js/tx"
import {
  Contract,
  type ContractBase,
  type ContractFunctionInteraction,
} from "@aztec-labs/aztec.js/contracts"
import type { TxEffect, TxHash } from "@aztec-labs/stdlib/tx"
import assert from "assert"
import { computeSiloedPrivateInitializationNullifier } from "@aztec-labs/stdlib/hash"
import { epochDay } from "../../utils/helper.js"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import { PaylinkProcessorFactory } from "./create/PaylinkProcessorFactory.js"
import type { DepositArg } from "./create/processors/BasePaylinkProcessor.js"
import type {
  CommitmentInput,
  ClaimInput,
  ClaimService,
  ClaimSubmitContext,
  PaylinkWindow,
} from "./types.js"
import { preparePaylinkClaimSubmit } from "./claim/paylinkClaimSubmit.js"
import {
  assertLinkChain,
  decodePaylinkInline,
  encodePaylinkLocatorPayload,
} from "./link/paylinkInlineCodec.js"
import type { FeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { PaylinkDirectClaimService } from "../index.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../../oxide/index.js"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import {
  computeEscrowTagSecret,
  registerPaylinkContractWithKeys,
  deriveDeterministicPaylinkKeys,
  findPaylinkKeysForDay,
  MAX_PAYLINK_NONCES_PER_DAY,
  type PaylinkKeyMaterial,
} from "./escrow/paylinkKeys.js"
import {
  assertPaylinkTerms,
  buildPaylinkNoteView,
  claimTermsArgs,
  paylinkTerms,
  type PaylinkNoteView,
} from "./escrow/paylinkNoteData.js"
import { instanceUnderClasses } from "../helpers/contractClasses.js"
import {
  escrowInstancesForKnownClasses,
  escrowSpentAt,
  linkEscrow,
  paylinkEscrowInstance,
  paylinkTypeOf,
} from "./escrow/paylinkEscrow.js"
import { escrowDepositTx, registerEscrow, sharedNoteRead } from "./escrow/escrowRegistration.js"
import { LinkKind, linkAnnounceInteraction, shortLinksEnabled } from "./link/linkLocator.js"
import {
  findDepositTxHash,
  PAYLINK_NONCE_EPOCH_DAY,
  scanPaylinkEscrows,
} from "./escrow/paylinkRecovery.js"

export type { PaylinkNoteView } from "./escrow/paylinkNoteData.js"

export function assertPaylinkWindow(window: PaylinkWindow): void {
  const { fromClaimable, untilClaimable, refundableUntil } = window
  assert(typeof fromClaimable === "bigint", "fromClaimable must be a bigint")
  assert(fromClaimable >= 0n, "fromClaimable must be non-negative")
  assert(typeof untilClaimable === "bigint", "untilClaimable must be a bigint")
  assert(untilClaimable >= 0n, "untilClaimable must be non-negative")
  assert(untilClaimable > fromClaimable, "untilClaimable must be greater than fromClaimable")
  assert(typeof refundableUntil === "bigint", "refundableUntil must be a bigint")
  assert(refundableUntil >= 0n, "refundableUntil must be non-negative")
  assert(refundableUntil <= untilClaimable, "refundableUntil must not exceed untilClaimable")
}

export type PaylinkInitParams = {
  amount: bigint
  hash: FieldLike
  token: AztecAddress
  vkey_hash?: FieldLike
  window: PaylinkWindow
  registry_address?: AztecAddress
  paylinkKeys?: PaylinkKeyMaterial
  masterSecret?: Fr
  memo?: string
  senderTag?: string
  email?: string
}

export type PaylinkParams = {
  secret: Fr
  paylinkType: string
  fallbackKeyHash: Fr
  classId: Fr
  chainId: number
  rollupVersion: number
  escrowTagSecret?: PublicKey
  seed?: Uint8Array
  terms?: Fr
}

export type CreatedPaylinkParams = PaylinkParams & {
  fallbackSecret: Fr
  txHash?: string
}

export type SettledPaylinkParams = CreatedPaylinkParams & { txHash: string }

export type RecoveredPaylinkParams = SettledPaylinkParams & {
  paylinkType: ContractName
  amount: bigint
  email?: string
}

export type ResolvedPaylink = {
  note: PaylinkNoteView
  txHash?: string
  email?: string
  commitment: Fr
  memo?: string
  senderTag?: string
  from?: string
}

export type PaylinkSponsorContext = ClaimSponsorContext

export type PaylinkClaimWithdraw = {
  l1Recipient: EthAddress
  amount: bigint
  proverTip: bigint
  withdrawal: WithdrawalOptions
}

export type VoucherClaimOptions = {
  railId: number
  withdraw?: PaylinkClaimWithdraw
}

export class ClaimBatchFullError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ClaimBatchFullError"
  }
}

export type ClaimToL1Args = {
  withdrawal: WithdrawalOptions
  l1Recipient: EthAddress
  proverTip: bigint
}
export type DepositMeta = TransferMeta & { from: string; meta: Fr[] }

export type RecoveredPaylink = CreatedPaylinkParams & {
  paylinkType: ContractName
  day: number
  n: number
  address: AztecAddress
  txHash: string
  claimed: boolean
}

export class PaylinkService extends ServiceBase {
  private sender: Account
  private tokenService: TokenService
  private contractService: ContractService
  public txEffect?: TxEffect

  constructor(
    wallet: ObsidionWallet,
    sender: Account,
    tokenService: TokenService,
    contractService: ContractService,
    teeSigner?: RegisteredTeeSigner,
  ) {
    super(wallet, teeSigner)
    this.sender = sender
    this.tokenService = tokenService
    this.contractService = contractService
  }

  private buildClaimSubmitContext(args: {
    paylinkInstance: ContractInstanceWithAddress
    paylinkKeys: PaylinkKeyMaterial
    depositTxHash?: TxHash
    feePaymentMethod?: FeePaymentMethod
    transferMeta?: Fr[]
    claimTerms?: Fr[]
  }): ClaimSubmitContext {
    return {
      tokenService: this.tokenService,
      teeSigner: this.getTeeSigner(),
      paylinkInstance: args.paylinkInstance,
      paylinkKeys: args.paylinkKeys,
      depositTxHash: args.depositTxHash,
      feePaymentMethod: args.feePaymentMethod,
      transferMeta: args.transferMeta,
      claimTerms: args.claimTerms,
    }
  }

  public async computeCommitmentHash(
    paylinkType: ContractName,
    input?: CommitmentInput,
  ): Promise<FieldLike> {
    const processor = PaylinkProcessorFactory.create(paylinkType)
    return await processor.computeCommitmentHash(input)
  }

  public getContractNameForType(paylinkType: ContractName): ContractName {
    const processor = PaylinkProcessorFactory.create(paylinkType)
    return processor.getContractName()
  }

  public getConstructorArgs(
    paylinkType: ContractName,
    args: PaylinkInitParams,
    meta: Fr[] = this.depositMeta(paylinkType, args),
  ): DepositArg[] {
    assert(typeof args.amount === "bigint", "amount must be a bigint")
    assert(args.amount > 0n, "amount must be greater than 0")
    assert(args.hash !== undefined && args.hash !== null, "hash must be provided")
    assert(args.token !== undefined && args.token !== null, "token must be provided")
    assertPaylinkWindow(args.window)

    const processor = PaylinkProcessorFactory.create(paylinkType)
    return processor.getConstructorArgs({
      ...args,
      sender: this.sender?.getAddress(),
      meta,
    })
  }

  private async depositTerms(
    paylinkType: ContractName,
    args: PaylinkInitParams,
    meta: Fr[],
  ): Promise<Fr> {
    const note = await PaylinkProcessorFactory.create(paylinkType).depositNote({
      ...args,
      sender: this.sender?.getAddress(),
      meta,
    })
    return paylinkTerms(note)
  }

  public depositMeta(
    paylinkType: ContractName,
    args: Pick<PaylinkInitParams, "memo" | "senderTag" | "email" | "paylinkKeys">,
  ): Fr[] {
    const keys = args.paylinkKeys
    return buildTransferMetaForSend({
      memo: args.memo,
      senderTag: args.senderTag,
      ...(keys?.nonce
        ? {
            paylinkCreated: {
              flavor: paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? "email" : "direct",
              day: keys.nonce.day,
              secret: keys.secretKey,
              fallbackKeyHash: keys.fallbackKeyHash,
              email: args.email,
            },
          }
        : {}),
    })
  }

  public async recoverPaylinkFromTransfer(
    event: ScannedTransferEvent,
    masterSecret: Fr,
  ): Promise<RecoveredPaylinkParams | null> {
    const lane = event.paylinkCreated
    if (!lane) return null
    const paylinkType = paylinkTypeOf(lane.flavor)
    const funded = AztecAddress.fromStringUnsafe(event.to)
    const current = await paylinkEscrowInstance(
      this.contractService,
      lane.flavor,
      lane.secret,
      lane.fallbackKeyHash,
    )
    const instance = current.address.equals(funded)
      ? current
      : (await escrowInstancesForKnownClasses(this.contractService, paylinkType, current)).find(
          (candidate) => candidate.address.equals(funded),
        )
    if (!instance) return null
    const keys = await findPaylinkKeysForDay(masterSecret, lane.day, lane.secret, paylinkType)
    if (!keys?.fallbackKeyHash.equals(lane.fallbackKeyHash)) return null
    return {
      ...(await this.linkParams(paylinkType, instance, keys)),
      paylinkType,
      txHash: event.txHash,
      amount: BigInt(event.amount),
      email: lane.email,
    }
  }

  public async prepareClaimInputs(paylinkType: ContractName, proof: ClaimInput): Promise<unknown> {
    const processor = PaylinkProcessorFactory.create(paylinkType)
    return await processor.prepareClaimInputs(proof)
  }

  private getClaimService(paylinkType: ContractName): ClaimService {
    let service: ClaimService & ServiceBase
    switch (paylinkType) {
      case DEFAULT_CONTRACTS.paylinkDirect:
        service = new PaylinkDirectClaimService(this.wallet, this.sender)
        break

      default:
        throw new Error(`Unsupported paylink type: ${paylinkType}`)
    }
    this._profileDelegate = service
    return service
  }

  public async claimPaylink(
    paylinkType: ContractName,
    claimParams: PaylinkParams,
    proof: ClaimInput,
    options?: MethodOptions,
  ): Promise<{
    txPromise: Promise<{ txHash: string; receipt: TxReceipt }>
    txHash: Promise<string>
  }> {
    const {
      contract: contractInstance,
      instance,
      keys: paylinkKeys,
      depositTxHash,
    } = await this.reconstructPaylinkContract(claimParams)

    const preparedProof = await this.prepareClaimInputs(paylinkType, proof)

    const service = this.getClaimService(paylinkType)

    const submitContext = this.buildClaimSubmitContext({
      paylinkInstance: instance,
      paylinkKeys,
      depositTxHash,
      feePaymentMethod: options?.sendOptions?.fee?.paymentMethod,
      transferMeta: await this.payoutMeta(claimParams),
      claimTerms: await this.claimTerms(contractInstance, claimParams),
    })

    const result = await service.claimPayment(
      contractInstance,
      preparedProof,
      this.sender,
      submitContext,
      options,
    )

    return result
  }

  public async claimPaylinkToL1(
    claimParams: PaylinkParams,
    args: ClaimToL1Args,
    options?: MethodOptions,
  ): Promise<{
    txPromise: Promise<{ txHash: string; receipt: TxReceipt }>
    txHash: Promise<string>
  }> {
    const paylinkType = claimParams.paylinkType as ContractName
    const {
      contract: escrow,
      instance,
      keys,
      depositTxHash,
    } = await this.reconstructPaylinkContract(claimParams)

    const { amount } = await this.readEscrowNote(escrow, claimParams)
    const token = (await this.tokenService.getTokenContract()).address
    const payout = await planPayout(
      this.wallet,
      this.contractService,
      token,
      { from: escrow.address, recipient: args.l1Recipient, amount, proverTip: args.proverTip },
      args.withdrawal,
    )
    const interaction = escrow.methods.claim_to_l1!(
      ...(await paylinkL1ClaimArgs(
        paylinkType,
        { executor: payout.executor, userPayload: payout.userPayload },
        args.proverTip,
      )),
      ...(await this.claimTerms(escrow, claimParams)),
    )
    const submitContext = this.buildClaimSubmitContext({
      paylinkInstance: instance,
      paylinkKeys: keys,
      depositTxHash,
      feePaymentMethod: options?.sendOptions?.fee?.paymentMethod,
    })
    const { initFn, buildResult, sendOptions } = await preparePaylinkClaimSubmit({
      wallet: this.wallet,
      node: this.wallet.node,
      interaction,
      batchSender: this.sender.getAddress(),
      submitContext,
      options,
      withdrawal: {
        declared: nestedWithdrawal(payout, {
          from: escrow.address,
          amount,
          proverTip: args.proverTip,
        }),
        plainWithdrawal: payout.plainWithdrawal,
      },
    })
    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
      operationId: options?.operationId,
      kind: options?.kind,
    })
  }

  public async reconstructPaylinkContract(params: PaylinkParams): Promise<{
    contract: ContractBase
    instance: ContractInstanceWithAddress
    keys: PaylinkKeyMaterial
    depositTxHash?: TxHash
  }> {
    const { artifact, keys, instance } = await registerEscrow(
      { wallet: this.wallet, contractService: this.contractService },
      params,
    )
    const contract = Contract.at(instance.address, artifact, this.wallet)
    const deposit = await escrowDepositTx(this.wallet, instance)
    return { contract, instance, keys, depositTxHash: deposit?.txHash }
  }

  private async linkParams(
    paylinkType: ContractName,
    instance: ContractInstanceWithAddress,
    keys: PaylinkKeyMaterial,
    created?: { terms?: Fr; announced?: boolean },
  ): Promise<CreatedPaylinkParams> {
    assert(keys.fallbackSecret, "paylink key material lacks the creator's fallback secret")
    return {
      secret: keys.secretKey,
      paylinkType,
      fallbackKeyHash: keys.fallbackKeyHash,
      classId: instance.currentContractClassId,
      ...(await linkChainInfo(this.wallet)),
      ...(created
        ? {}
        : {
            escrowTagSecret: await computeEscrowTagSecret({
              instance,
              keyMaterial: keys,
              creator: this.sender.getAddress(),
            }),
          }),
      fallbackSecret: keys.fallbackSecret,
      ...(created?.announced && keys.link ? { seed: keys.link.seed } : {}),
      ...(created?.terms ? { terms: created.terms } : {}),
    }
  }

  public async refundPaylink(params: PaylinkParams, options?: MethodOptions<{ memo?: string }>) {
    const {
      contract: contractInstance,
      instance,
      keys: paylinkKeys,
      depositTxHash,
    } = await this.reconstructPaylinkContract(params)

    const meta = buildTransferMetaForSend({ memo: options?.memo })
    const interaction = contractInstance.methods.refund!(this.sender.getAddress(), 0, meta)

    const submitContext = this.buildClaimSubmitContext({
      paylinkInstance: instance,
      paylinkKeys,
      depositTxHash,
      feePaymentMethod: options?.sendOptions?.fee?.paymentMethod,
      transferMeta: meta,
    })

    const { initFn, buildResult, sendOptions } = await preparePaylinkClaimSubmit({
      wallet: this.wallet,
      node: this.wallet.node,
      interaction,
      batchSender: this.sender.getAddress(),
      submitContext,
      options,
    })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
      operationId: options?.operationId,
      kind: options?.kind,
    })
  }

  public async createPaylinkContract(
    args: PaylinkInitParams,
    paylinkType: ContractName,
    options?: MethodOptions<{
      resolveSpendMetadata?: SpendMetadataResolver
      resolveDepositSpendMetadata?: DepositSpendMetadataResolver
    }>,
  ) {
    assert(
      args.token.equals(this.tokenService.tokenAddress),
      `paylink token ${args.token.toString()} does not match the wallet's token ${this.tokenService.tokenAddress.toString()}`,
    )

    assert(args.paylinkKeys || args.masterSecret, "masterSecret or paylinkKeys is required")
    const paylinkKeys =
      args.paylinkKeys ?? (await this.deriveDepositKeys(paylinkType, args.masterSecret!))

    const { instance, artifact } = await this.getContractInstance(
      paylinkType,
      [],
      undefined,
      paylinkKeys,
    )

    const meta = this.depositMeta(paylinkType, { ...args, paylinkKeys })
    const depositArgs = this.getConstructorArgs(paylinkType, args, meta)

    await registerPaylinkContractWithKeys({
      wallet: this.wallet,
      instance,
      artifact,
      keyMaterial: paylinkKeys,
    })

    const authwit = await this.tokenService.constructTransferCallAuthwit(
      args.amount,
      this.sender.getAddress(),
      instance.address,
      meta,
    )

    const contract = Contract.at(instance.address, artifact, this.wallet)

    const depositInteraction = contract.methods.deposit!(...depositArgs)
    const prepared = await this.linkParams(paylinkType, instance, paylinkKeys, {
      terms: await this.depositTerms(paylinkType, args, meta),
      announced: !!paylinkKeys.link && (await shortLinksEnabled(this.contractService)),
    })
    const announce =
      prepared.seed && paylinkKeys.link
        ? await linkAnnounceInteraction(
            this.wallet,
            this.contractService,
            LinkKind.Paylink,
            paylinkKeys.link,
            encodePaylinkLocatorPayload(prepared),
          )
        : undefined
    const { batchCall, sendOpts } = await prepareDepositSubmit({
      wallet: this.wallet,
      node: this.wallet.node,
      sender: this.sender.getAddress(),
      teeSigner: this.getTeeSigner(),
      tokenContract: await this.tokenService.getTokenContract(),
      depositInteraction,
      paylinkInstance: instance,
      authwit,
      teeUnsignedInteractions: announce ? [announce] : [],
      options: {
        ...options,
        kind: "paylink-create",
        resolveDepositSpendMetadata:
          options?.resolveDepositSpendMetadata ??
          (this.sender instanceof ObsidionAccount
            ? await this.sender.makeDepositSpendMetadataResolver()
            : undefined),
      },
    })

    const result = this.sendAndWait(
      async () => ({ interaction: batchCall, sendOpts }),
      ({ txHash, receipt }) => ({ txHash, receipt }),
      {
        sendOptions: {
          from: this.sender.getAddress(),
          additionalScopes: [instance.address],
        },
        operationId: options?.operationId,
        kind: "paylink-create",
        silent: true,
        confirmGate: options?.confirmGate,
      },
    )

    result.txPromise.catch(() => {})

    const sent = await result.sentTx

    const paylinkParams: SettledPaylinkParams = { ...prepared, txHash: sent.txHash }
    return paylinkParams
  }

  private async deriveDepositKeys(
    paylinkType: ContractName,
    masterSecret: Fr,
  ): Promise<PaylinkKeyMaterial> {
    const artifact = await this.contractService.getArtifactForContract(paylinkType)
    const classIds = await this.contractService.getKnownClassIds(paylinkType)
    const day = epochDay(Math.floor(Date.now() / 1000))
    for (let n = 0; n < MAX_PAYLINK_NONCES_PER_DAY; n++) {
      const keys = await deriveDeterministicPaylinkKeys(masterSecret, day, n, paylinkType)
      const instance = await getContractInstanceFromInstantiationParams(artifact, {
        salt: new Fr(0n),
        publicKeys: keys.publicKeys,
      })
      if (await this.escrowSlotTaken(await instanceUnderClasses(instance, classIds))) continue
      return keys
    }
    throw new Error(`no free paylink nonce for day ${day} — daily creation cap reached`)
  }

  private async escrowSlotTaken(escrows: ContractInstanceWithAddress[]): Promise<boolean> {
    for (const escrow of escrows) {
      if (await this.wallet.pxe.getContractInstance(escrow.address)) return true
    }
    const initNullifiers = await Promise.all(
      escrows.map((escrow) =>
        computeSiloedPrivateInitializationNullifier(escrow.address, escrow.initializationHash),
      ),
    )
    const leaves = await this.wallet.node.findLeavesIndexes(
      "latest",
      MerkleTreeId.NULLIFIER_TREE,
      initNullifiers,
    )
    return leaves.some((leaf) => leaf?.data !== undefined)
  }

  public async getContractInstance(
    escrowtype: ContractName,
    constructorArgs: unknown[],
    initializerName: string | undefined,
    paylinkKeys: PaylinkKeyMaterial,
  ) {
    assert(constructorArgs.length === 0, "paylink instances do not accept constructor arguments")
    assert(
      initializerName === undefined || initializerName === "deposit",
      `unsupported legacy paylink initializer: ${initializerName}`,
    )
    const secret = paylinkKeys.secretKey

    const artifact = await this.contractService.getArtifactForContract(escrowtype)

    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      salt: new Fr(0n),
      publicKeys: paylinkKeys.publicKeys,
    })

    this.assertEscrowClass(escrowtype, instance)

    return { instance, secret, artifact }
  }

  private assertEscrowClass(escrowtype: ContractName, instance: { currentContractClassId: Fr }) {
    const servedClassId = this.contractService.getConfiguredClassId(escrowtype)
    if (!servedClassId) return
    const actualClassId = instance.currentContractClassId.toString()
    assert(
      actualClassId.toLowerCase() === servedClassId.toLowerCase(),
      `Unexpected class ID for ${escrowtype}: got ${actualClassId}, expected ${servedClassId}`,
    )
  }

  public async getContractAddress(params: PaylinkParams): Promise<AztecAddress> {
    return (await linkEscrow(this.contractService, params)).instance.address
  }

  public async isPaylinkClaimed(params: PaylinkParams): Promise<boolean> {
    return (await this.paylinkClaimBlock(params)) !== undefined
  }

  public async paylinkClaimBlock(params: PaylinkParams): Promise<number | undefined> {
    assertLinkChain(params, await linkChainInfo(this.wallet))
    return escrowSpentAt(this.wallet.node, await this.getContractAddress(params))
  }

  public async recoverPaylinks(
    masterSecret: Fr,
    opts?: {
      fromDay?: number
      toDay?: number
      paylinkTypes?: ContractName[]
      claimed?: boolean
    },
  ): Promise<RecoveredPaylink[]> {
    const fromDay = opts?.fromDay ?? PAYLINK_NONCE_EPOCH_DAY
    const toDay = opts?.toDay ?? epochDay(Math.floor(Date.now() / 1000)) + 1
    const paylinkTypes = opts?.paylinkTypes ?? [
      DEFAULT_CONTRACTS.paylinkDirect,
      DEFAULT_CONTRACTS.paylinkEmail,
    ]

    const recovered: RecoveredPaylink[] = []
    for (const paylinkType of paylinkTypes) {
      const artifact = await this.contractService.getArtifactForContract(paylinkType)
      const hits = await scanPaylinkEscrows({
        node: this.wallet.node,
        artifact,
        classIds: await this.contractService.getKnownClassIds(paylinkType),
        flavor: paylinkType,
        masterSecret,
        fromDay,
        toDay,
      })
      for (const hit of hits) {
        const params = await this.linkParams(paylinkType, hit.instance, hit.keys)
        const claimed = await this.isPaylinkClaimed(params)
        if (opts?.claimed !== undefined && claimed !== opts.claimed) continue
        recovered.push({
          ...params,
          paylinkType,
          day: hit.day,
          n: hit.n,
          address: hit.address,
          txHash: (await findDepositTxHash(this.wallet.node, hit)).toString(),
          claimed,
        })
      }
    }
    return recovered
  }

  public async sync_note(
    params: PaylinkParams,
    account: Account = this.sender,
  ): Promise<PaylinkNoteView> {
    const { contract } = await this.reconstructPaylinkContract(params)
    const { value } = await this.wallet.atAnchor(
      () => this.readEscrowNote(contract, params, account),
      { fresh: true },
    )
    return value
  }

  private async readEscrowNote(
    contract: ContractBase,
    link: Pick<PaylinkParams, "terms">,
    account: Account = this.sender,
  ): Promise<PaylinkNoteView> {
    if (!contract.methods.sync_note) {
      throw new Error(`Contract ${contract.address.toString()} does not expose sync_note()`)
    }
    const from = account.getAddress()
    const note = await sharedNoteRead(this.wallet, contract.address, async () => {
      const sim = await contract.methods.sync_note!().simulate({
        from: from.equals(AztecAddress.ZERO) ? NO_FROM : from,
        additionalScopes: [contract.address],
      })
      return buildPaylinkNoteView(sim.result)
    })
    await assertPaylinkTerms(link, note)
    return note
  }

  private claimTerms(
    escrow: ContractBase,
    link: PaylinkParams,
    account: Account = this.sender,
  ): Promise<Fr[]> {
    return claimTermsArgs(escrow.artifact, link, () => this.readEscrowNote(escrow, link, account))
  }

  public async resolveLink(
    params: PaylinkParams,
    account: Account = this.sender,
  ): Promise<ResolvedPaylink> {
    const { contract, instance, depositTxHash } = await this.reconstructPaylinkContract(params)
    const { value: note } = await this.wallet.atAnchor(
      () => this.readEscrowNote(contract, params, account),
      { fresh: true },
    )
    const deposit = await this.readDepositMetaOf(instance, depositTxHash, note.tokenAddress).catch(
      () => undefined,
    )
    return {
      note,
      txHash: depositTxHash?.toString(),
      email: deposit?.paylinkCreated?.email,
      commitment: note.hash,
      memo: deposit?.memo,
      senderTag: deposit?.senderTag,
      from: deposit?.from,
    }
  }

  public async readDepositMeta(params: PaylinkParams): Promise<DepositMeta | undefined> {
    const { instance, depositTxHash } = await this.reconstructPaylinkContract(params)
    return this.readDepositMetaOf(instance, depositTxHash)
  }

  private async registerToken(token: AztecAddress): Promise<void> {
    const artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.oxideToken,
      token,
    )
    await ensureContractRegisteredInPXE(this.wallet.pxe, this.wallet.node, token, () =>
      Promise.resolve(artifact),
    )
    await this.wallet.ensureTokenImmutablesStored(this.contractService, token)
  }

  private async readDepositMetaOf(
    instance: ContractInstanceWithAddress,
    txHash: TxHash | undefined,
    token: AztecAddress = this.tokenService.tokenAddress,
  ): Promise<DepositMeta | undefined> {
    await this.registerToken(token)
    const events = await this.wallet.getPrivateEvents<TransferEvent>(
      OxideTokenContract.events.Transfer,
      {
        ...(txHash ? { txHash } : {}),
        contractAddress: token,
        scopes: [instance.address],
      },
    )
    const hit = events.find(({ event }) => event.to.toString() === instance.address.toString())
    if (!hit) return undefined
    const meta = hit.event.meta.map(fieldLikeToFr)
    return { from: hit.event.from.toString(), meta, ...decodeTransferMeta(meta) }
  }

  private async payoutMeta(params: PaylinkParams): Promise<Fr[]> {
    let read: TransferMeta | undefined
    try {
      read = await this.readDepositMeta(params)
    } catch {
      read = undefined
    }
    return buildTransferMetaForSend({
      memo: read?.memo,
      senderTag: read?.senderTag,
      paylinkPayout: {
        flavor: params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? "email" : "direct",
        secret: params.secret,
        fallbackKeyHash: params.fallbackKeyHash,
      },
    })
  }

  public static async parsePaylinkUrl(url: string): Promise<PaylinkParams> {
    const fragment = new URL(url).hash.substring(1)
    if (!fragment) throw new Error("Invalid paylink URL format")
    return decodePaylinkInline(fragment)
  }

  private asObsidionAccount(): ObsidionAccount {
    if (!(this.sender instanceof ObsidionAccount)) {
      throw new Error("sponsored paylinks require an ObsidionAccount sender")
    }
    return this.sender
  }

  public async createSponsoredPaylink(
    args: {
      amount: bigint
      token: AztecAddress
      window: PaylinkWindow
      email?: { address: string; registryAddress: AztecAddress; vkeyHash: FieldLike }
      masterSecret: Fr
      memo?: string
      senderTag?: string
      voucher?: { railId: number }
    },
    sponsor: PaylinkSponsorContext,
    options?: {
      operationId?: string
      onPrepared?: (params: CreatedPaylinkParams) => void | Promise<void>
      onTxHash?: TxHashCallback
    },
  ): Promise<SettledPaylinkParams> {
    assert(
      args.token.equals(this.tokenService.tokenAddress),
      `paylink token ${args.token.toString()} does not match the wallet's token ${this.tokenService.tokenAddress.toString()}`,
    )
    const account = this.asObsidionAccount()
    const user = account.getAddress()
    const { chainId, version } = await chainInfoFields(this.wallet)

    const paylinkType = args.email
      ? DEFAULT_CONTRACTS.paylinkEmail
      : DEFAULT_CONTRACTS.paylinkDirect
    const commitment = args.email
      ? await this.computeCommitmentHash(paylinkType, args.email.address)
      : undefined

    const artifact = await this.contractService.getArtifactForContract(paylinkType)
    const paylinkKeys = await this.deriveDepositKeys(paylinkType, args.masterSecret)
    const meta = this.depositMeta(paylinkType, {
      memo: args.memo,
      senderTag: args.senderTag,
      email: args.email?.address,
      paylinkKeys,
    })
    const initArgs: PaylinkInitParams = {
      amount: args.amount,
      hash: commitment ?? 0n,
      token: args.token,
      window: args.window,
      memo: args.memo,
      ...(args.email
        ? { registry_address: args.email.registryAddress, vkey_hash: args.email.vkeyHash }
        : {}),
    }
    const depositArgs = this.getConstructorArgs(paylinkType, initArgs, meta)
    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      salt: new Fr(0n),
      publicKeys: paylinkKeys.publicKeys,
    })
    this.assertEscrowClass(paylinkType, instance)
    await registerPaylinkContractWithKeys({
      wallet: this.wallet,
      instance,
      artifact,
      keyMaterial: paylinkKeys,
    })
    await this.wallet.registerSender(instance.address)
    const escrow = Contract.at(instance.address, artifact, this.wallet)

    const token = await this.tokenService.getTokenContract()
    const fpcArtifact = await registerSponsorFpc(this.wallet, sponsor)

    const prepared = await this.linkParams(paylinkType, instance, paylinkKeys, {
      terms: await this.depositTerms(paylinkType, initArgs, meta),
      announced: !!paylinkKeys.link && (await shortLinksEnabled(this.contractService)),
    })
    await options?.onPrepared?.(prepared)
    const announce =
      prepared.seed && paylinkKeys.link
        ? await linkAnnounceInteraction(
            this.wallet,
            this.contractService,
            LinkKind.Paylink,
            paylinkKeys.link,
            encodePaylinkLocatorPayload(prepared),
          )
        : undefined

    const pull = token.methods.transfer!(user, instance.address, args.amount, meta, 0)
    const intentHash = await computeAuthWitMessageHash(
      { caller: instance.address, action: pull },
      { chainId, version },
    )
    const authorized = await authorizeSponsoredBatch(
      this.wallet,
      this.contractService,
      sponsor,
      user,
      account.getAuthProvider(),
      [intentHash],
      { chainId, version },
    )
    const paying = sponsoredAccounts(sponsor, user)
    const op = await buildSponsoredTeeOperation(
      {
        wallet: this.wallet,
        node: this.wallet.node as never,
        operationId: options?.operationId,
        benchmarkFlow: "paylink-create",
      },
      {
        fpcAddress: sponsor.fpcAddress,
        fpcArtifact,
        railId: sponsor.railId,
        policy: sponsor.policy,
        ...paying.args,
        tokenContract: token,
        signer: this.getTeeSigner(),
        operations: [
          {
            kind: "outerCall",
            interaction: escrow.methods.deposit!(...depositArgs),
            additionalScopes: [instance.address],
          },
        ],
        buildOperationCall,
        resolveSpendMetadata: await account.makeSpendMetadataResolver(),
        resolveDepositSpendMetadata: await account.makeDepositSpendMetadataResolver(),
        operationClassWitnesses: [await contractClassWitness(instance)],
        ...authorized,
        teeUnsignedInteractions: [
          ...(announce ? [announce] : []),
          ...(args.voucher
            ? [
                giftVoucherInteraction(
                  this.wallet,
                  sponsor,
                  paying.args.user,
                  instance.address,
                  args.voucher.railId,
                ),
              ]
            : []),
        ],
        gate: sponsor.subscribe?.gate,
      },
    )

    const sent = await this.wallet.sendTx(op.payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [...paying.scopes, ...op.sendOpts.additionalScopes],
      finalize: op.sendOpts.finalize,
      fee: op.sendOpts.fee,
      operationId: options?.operationId,
      kind: "paylink-create",
      onTxHash: options?.onTxHash,
    })
    const txHash = (
      sent as { receipt?: { txHash?: { toString(): string } } }
    ).receipt?.txHash?.toString()
    if (!txHash) throw new Error("sponsored paylink create returned no tx hash")

    return { ...prepared, txHash }
  }

  public async claimSponsoredPaylink(
    claimParams: PaylinkParams,
    sponsor: PaylinkSponsorContext,
    options?: {
      operationId?: string
      voucher?: VoucherClaimOptions
      withdraw?: PaylinkClaimWithdraw
      broadcasts?: ContractFunctionInteraction[]
      onTxHash?: TxHashCallback
    },
  ): Promise<string> {
    assert(
      claimParams.paylinkType === DEFAULT_CONTRACTS.paylinkDirect,
      `sponsored claim supports direct paylinks, got ${claimParams.paylinkType}`,
    )
    if (options?.voucher && options.voucher.railId !== sponsor.railId) {
      throw new Error(
        `a voucher claim rides the rail its voucher was gifted on (rail ${options.voucher.railId}), ` +
          `not the sponsor's rail ${sponsor.railId}`,
      )
    }
    const prepared = await this.prepareSponsoredEscrow(claimParams, sponsor)
    const { escrow, user, meta, terms } = prepared
    const voucherBurn = options?.voucher?.withdraw
    const broadcasts = options?.broadcasts ?? []
    if (voucherBurn && "claim_with_withdrawal" in escrow.methods) {
      return (await this.claimWithWithdrawal(prepared, voucherBurn, sponsor, options, broadcasts))
        .txHash
    }
    if (broadcasts.length > 0) {
      throw new ClaimBatchFullError(
        "only a voucher claim that burns through claim_with_withdrawal has room for extra calls",
      )
    }

    const claimInteraction = escrow.methods.claim!(user, Fr.random(), meta, ...terms)
    const sent = await this.sendSponsoredEscrowCall(prepared, claimInteraction, sponsor, options)
    return sent.txHash
  }

  public async claimSponsoredPaylinkToL1(
    claimParams: PaylinkParams,
    l1Recipient: EthAddress,
    args: Omit<ClaimToL1Args, "l1Recipient">,
    sponsor: PaylinkSponsorContext,
    options?: { operationId?: string; zkProof?: PaylinkL1Proof; onTxHash?: TxHashCallback },
  ): Promise<{ txHash: string; blockNumber: number }> {
    const prepared = await this.prepareSponsoredEscrow(claimParams, sponsor)
    const { amount } = await this.readEscrowNote(prepared.escrow, claimParams, prepared.account)
    const payout = await planPayout(
      this.wallet,
      this.contractService,
      (
        await this.tokenService.getTokenContract()
      ).address,
      { from: prepared.escrow.address, recipient: l1Recipient, amount, proverTip: args.proverTip },
      args.withdrawal,
    )
    const claimArgs = await paylinkL1ClaimArgs(
      claimParams.paylinkType,
      { executor: payout.executor, userPayload: payout.userPayload },
      args.proverTip,
      options?.zkProof,
    )
    const interaction = prepared.escrow.methods.claim_to_l1!(...claimArgs, ...prepared.terms)
    return this.sendSponsoredEscrowCall(prepared, interaction, sponsor, options, {
      plainWithdrawal: payout.plainWithdrawal,
      withdrawals: [
        nestedWithdrawal(payout, {
          from: prepared.escrow.address,
          amount,
          proverTip: args.proverTip,
        }),
      ],
      expectedWithdrawalAmount: amount,
    })
  }

  private async claimWithWithdrawal(
    prepared: Awaited<ReturnType<PaylinkService["prepareSponsoredEscrow"]>>,
    withdraw: PaylinkClaimWithdraw,
    sponsor: PaylinkSponsorContext,
    options: { operationId?: string; onTxHash?: TxHashCallback } | undefined,
    broadcasts: ContractFunctionInteraction[] = [],
  ): Promise<{ txHash: string; blockNumber: number }> {
    const { escrow, user, meta, terms } = prepared
    const payout = await planPayout(
      this.wallet,
      this.contractService,
      (
        await this.tokenService.getTokenContract()
      ).address,
      {
        from: escrow.address,
        recipient: withdraw.l1Recipient,
        amount: withdraw.amount,
        proverTip: withdraw.proverTip,
      },
      withdraw.withdrawal,
    )
    const calls = 3 + broadcasts.length
    if (calls > MAX_SPONSORED_CALLS) {
      throw new ClaimBatchFullError(
        `the claim batch would need ${calls} calls; the FPC dispatches at most ${MAX_SPONSORED_CALLS}`,
      )
    }
    if (broadcasts.length > 0 && !claimFpcPolicySponsorsAnyCall(sponsor.policy)) {
      throw new ClaimBatchFullError(
        "a per-call policy cannot sponsor a claim with a withdrawal and a broadcast in one batch",
      )
    }
    const interaction = escrow.methods.claim_with_withdrawal!(
      user,
      withdraw.amount,
      payout.executor,
      getUserPayloadHash(payout.userPayload),
      withdraw.proverTip,
      meta,
      ...terms,
    )
    return this.sendSponsoredEscrowCall(
      prepared,
      interaction,
      sponsor,
      {
        operationId: options?.operationId,
        onTxHash: options?.onTxHash,
        voucher: { railId: sponsor.railId },
      },
      {
        accountFree: true,
        teeUnsignedInteractions: broadcasts,
        plainWithdrawal: payout.plainWithdrawal,
        withdrawals: [
          nestedWithdrawal(payout, {
            from: escrow.address,
            amount: withdraw.amount,
            proverTip: withdraw.proverTip,
          }),
        ],
        expectedWithdrawalAmount: withdraw.amount,
      },
    )
  }

  private async prepareSponsoredEscrow(claimParams: PaylinkParams, sponsor: PaylinkSponsorContext) {
    const account = this.asObsidionAccount()
    const user = account.getAddress()
    const paylinkType = claimParams.paylinkType as ContractName
    const { instance, keys, depositTxHash } = await this.reconstructPaylinkContract(claimParams)
    const artifact = await this.contractService.getArtifactForContract(
      paylinkType,
      instance.address,
    )
    const escrow = Contract.at(instance.address, artifact, this.wallet)
    const fpcArtifact = await registerSponsorFpc(this.wallet, sponsor)
    const meta = await this.payoutMeta(claimParams)
    const terms = await this.claimTerms(escrow, claimParams, account)
    return {
      account,
      user,
      instance,
      keys,
      depositTxHash,
      escrow,
      fpcArtifact,
      claimParams,
      meta,
      terms,
    }
  }

  private async sendSponsoredEscrowCall(
    prepared: Awaited<ReturnType<PaylinkService["prepareSponsoredEscrow"]>>,
    interaction: ContractFunctionInteraction,
    sponsor: PaylinkSponsorContext,
    options?: {
      operationId?: string
      voucher?: VoucherClaimOptions
      withdraw?: PaylinkClaimWithdraw
      onTxHash?: TxHashCallback
    },
    extra?: Pick<
      SponsoredTeeOperationArgs,
      "teeUnsignedInteractions" | "expectedWithdrawalAmount" | "plainWithdrawal"
    > & {
      withdrawals?: WithdrawOperation[]
      accountFree?: boolean
    },
  ): Promise<{ txHash: string; blockNumber: number }> {
    const { account, user, instance, keys, depositTxHash, fpcArtifact } = prepared
    const { chainId, version } = await chainInfoFields(this.wallet)
    const token = await this.tokenService.getTokenContract()
    const intentHash = await computeAuthWitMessageHash(
      { caller: sponsor.fpcAddress, action: interaction },
      { chainId, version },
    )
    const withdraw = options?.withdraw ?? options?.voucher?.withdraw
    const planned =
      withdraw &&
      (await planWithdrawal(
        this.wallet,
        this.contractService,
        token.address,
        {
          from: user,
          recipient: withdraw.l1Recipient,
          amount: withdraw.amount,
          proverTip: withdraw.proverTip,
          authwitNonce: Fr.random(),
        },
        withdraw.withdrawal,
      ))
    const withdrawOp: Operation | undefined = planned?.operation
    const intentHashes = [intentHash]
    if (withdrawOp) {
      intentHashes.push(
        await computeAuthWitMessageHash(
          { caller: sponsor.fpcAddress, action: buildTokenOperationCall(token, withdrawOp, []) },
          { chainId, version },
        ),
      )
    }
    const authorized = extra?.accountFree
      ? undefined
      : await authorizeSponsoredBatch(
          this.wallet,
          this.contractService,
          sponsor,
          user,
          account.getAuthProvider(),
          intentHashes,
          { chainId, version },
        )
    const paying = sponsoredAccounts(sponsor, user)
    const payer = options?.voucher ? instance.address : paying.args.user
    const op = await buildSponsoredTeeOperation(
      {
        wallet: this.wallet,
        node: this.wallet.node as never,
        operationId: options?.operationId,
        benchmarkFlow: "paylink-claim",
      },
      {
        fpcAddress: sponsor.fpcAddress,
        fpcArtifact,
        railId: sponsor.railId,
        policy: sponsor.policy,
        user: payer,
        ...(authorized && { intentsAccount: user, ...authorized }),
        tokenContract: token,
        signer: this.getTeeSigner(),
        operations: [
          {
            kind: "outerCall",
            interaction,
            additionalScopes: [instance.address],
            withdrawals: extra?.withdrawals,
          },
          ...(withdrawOp ? [withdrawOp] : []),
        ],
        buildOperationCall: (op, capsules) =>
          op.kind === "outerCall"
            ? buildOperationCall(op, capsules)
            : buildTokenOperationCall(token, op, capsules),
        resolveSpendMetadata: makePaylinkSpendMetadataResolver(instance, depositTxHash, keys),
        operationClassWitnesses: [
          await contractClassWitness(instance),
          ...(withdrawOp ? [undefined] : []),
        ],
        gate: sponsor.subscribe?.gate,
        teeUnsignedInteractions: extra?.teeUnsignedInteractions,
        plainWithdrawal: extra?.plainWithdrawal ?? planned?.plainWithdrawal,
        expectedWithdrawalAmount: extra?.expectedWithdrawalAmount,
      },
    )

    const sent = await this.wallet.sendTx(op.payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [
        ...(options?.voucher ? [user] : paying.scopes),
        ...op.sendOpts.additionalScopes,
      ],
      finalize: op.sendOpts.finalize,
      fee: op.sendOpts.fee,
      operationId: options?.operationId,
      kind: "paylink-claim",
      onTxHash: options?.onTxHash,
    })
    const receipt = (sent as { receipt?: TxReceipt }).receipt
    const txHash = receipt?.txHash?.toString()
    if (!txHash) throw new Error("sponsored paylink claim returned no tx hash")
    return { txHash, blockNumber: Number(receipt!.blockNumber) }
  }

  private async escrowOf(
    claimParams: PaylinkParams,
    instance: { address: AztecAddress },
  ): Promise<Contract> {
    const artifact = await this.contractService.getArtifactForContract(
      claimParams.paylinkType as ContractName,
      instance.address,
    )
    return Contract.at(instance.address, artifact, this.wallet)
  }

  public async sponsoredRefundIntent(
    claimParams: PaylinkParams,
    sponsor: Pick<PaylinkSponsorContext, "fpcAddress">,
    authwitNonce: Fr,
  ): Promise<Fr> {
    const user = this.asObsidionAccount().getAddress()
    const { instance } = await this.reconstructPaylinkContract(claimParams)
    const escrow = await this.escrowOf(claimParams, instance)
    return computeAuthWitMessageHash(
      {
        caller: sponsor.fpcAddress,
        action: escrow.methods.refund!(user, authwitNonce, buildTransferMetaForSend({})),
      },
      await chainInfoFields(this.wallet),
    )
  }

  public async refundSponsoredPaylink(
    claimParams: PaylinkParams,
    sponsor: PaylinkSponsorContext,
    options?: {
      operationId?: string
      memo?: string
      onTxHash?: TxHashCallback
      authwitNonce?: Fr
      preauthorized?: PreauthorizedIntents
    },
  ): Promise<string> {
    const account = this.asObsidionAccount()
    const user = account.getAddress()
    const { chainId, version } = await chainInfoFields(this.wallet)

    const { instance, keys, depositTxHash } = await this.reconstructPaylinkContract(claimParams)
    const escrow = await this.escrowOf(claimParams, instance)

    const token = await this.tokenService.getTokenContract()
    const fpcArtifact = await registerSponsorFpc(this.wallet, sponsor)

    const meta = buildTransferMetaForSend({ memo: options?.memo })
    const refundInteraction = escrow.methods.refund!(
      user,
      options?.authwitNonce ?? Fr.random(),
      meta,
    )
    const refundIntentHash = await computeAuthWitMessageHash(
      { caller: sponsor.fpcAddress, action: refundInteraction },
      { chainId, version },
    )
    const authorized = options?.preauthorized
      ? await preauthorizedBatch(
          this.wallet,
          this.contractService,
          user,
          refundIntentHash,
          options.preauthorized,
        )
      : await authorizeSponsoredBatch(
          this.wallet,
          this.contractService,
          sponsor,
          user,
          account.getAuthProvider(),
          [refundIntentHash],
          { chainId, version },
        )
    const paying = sponsoredAccounts(sponsor, user)
    const op = await buildSponsoredTeeOperation(
      {
        wallet: this.wallet,
        node: this.wallet.node as never,
        operationId: options?.operationId,
        benchmarkFlow: "paylink-refund",
      },
      {
        fpcAddress: sponsor.fpcAddress,
        fpcArtifact,
        railId: sponsor.railId,
        policy: sponsor.policy,
        ...paying.args,
        tokenContract: token,
        signer: this.getTeeSigner(),
        operations: [
          {
            kind: "outerCall",
            interaction: refundInteraction,
            additionalScopes: [instance.address],
          },
        ],
        buildOperationCall,
        resolveSpendMetadata: makePaylinkSpendMetadataResolver(instance, depositTxHash, keys),
        operationClassWitnesses: [await contractClassWitness(instance)],
        ...authorized,
        gate: sponsor.subscribe?.gate,
      },
    )

    const sent = await this.wallet.sendTx(op.payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [...paying.scopes, ...op.sendOpts.additionalScopes],
      finalize: op.sendOpts.finalize,
      fee: op.sendOpts.fee,
      operationId: options?.operationId,
      kind: "paylink-refund",
      onTxHash: options?.onTxHash,
    })
    const txHash = (
      sent as { receipt?: { txHash?: { toString(): string } } }
    ).receipt?.txHash?.toString()
    if (!txHash) throw new Error("sponsored paylink refund returned no tx hash")
    return txHash
  }
}
