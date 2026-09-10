/**
 * A paylink's voucher: the escrow's own single-use subscription on the ClaimFPC voucher rail, gifted
 * by the creator in the create batch and spent by whoever holds the link. These legs take a wallet,
 * the contract service and a TEE signer, never an account: the escrow's keys, derived from the link's
 * secret, are the only identity a sponsored exit needs, so a recipient with no account, passkey or
 * registration can burn the escrow to an Ethereum address.
 */
import { NO_FROM } from "@aztec/aztec.js/account"
import type { EthAddress } from "@aztec/aztec.js/addresses"
import { Contract, type ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import {
  getContractInstanceFromInstantiationParams,
  type ContractInstanceWithAddress,
} from "@aztec/stdlib/contract"
import { TxHash } from "@aztec/stdlib/tx"
import type { TeeSigner } from "@oxide/oxide-lib/types.js"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  ensureContractRegisteredInPXE,
} from "@obsidion/contracts"
import { WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import {
  contractClassWitness,
  registerSponsorFpc,
  type ClaimSponsorContext,
} from "../claimSponsor.js"
import type { PaylinkParams } from "../PaylinkService.js"
import { buildSponsoredTeeOperation } from "../sponsoredTeeOperation.js"
import { buildOperationCall } from "./paylinkClaimSubmit.js"
import { paylinkL1ClaimArgs, type PaylinkL1Proof } from "./paylinkL1Claim.js"
import {
  reconstructPaylinkPublicKeys,
  registerEscrowTagSecret,
  registerPaylinkContractWithKeys,
  type PaylinkKeyMaterial,
} from "./paylinkKeys.js"
import {
  escrowVersionDeps,
  escrowVersionForLink,
  PaylinkOperationUnavailableError,
} from "./paylinkEscrowVersion.js"
import { claimFpcAdapter } from "../adapters/claimFpc.js"
import { paylinkEscrowAdapter, type PaylinkEscrowAdapter } from "../adapters/paylinkEscrow.js"
import { CURRENT_INTERFACE_IDS } from "@obsidion/core/constants"
import { makePaylinkSpendMetadataResolver } from "./paylinkSpendMetadata.js"

export interface PaylinkVoucherDeps {
  wallet: ObsidionWallet
  contractService: ContractService
  /** The voucher rail (`railByName`), where the escrow's note lives. */
  sponsor: ClaimSponsorContext
}

/** Rebuild the escrow from the link and give this PXE its keys, its tag and its sender. Idempotent. */
async function registerEscrow(
  deps: PaylinkVoucherDeps,
  params: PaylinkParams,
): Promise<{
  instance: ContractInstanceWithAddress
  keys: PaylinkKeyMaterial
  artifact: ContractArtifact
  adapter: PaylinkEscrowAdapter
  interfaceId: string
}> {
  const publicKeys = await reconstructPaylinkPublicKeys(params.secret, params.taggingPublicKey)
  const { loadArtifact, interfaceId } = await escrowVersionForLink(
    escrowVersionDeps(deps.wallet, deps.contractService),
    { paylinkType: params.paylinkType, publicKeys, escrowInterfaceId: params.escrowInterfaceId },
  )
  const artifact = await loadArtifact()
  const instance = await getContractInstanceFromInstantiationParams(artifact, {
    salt: new Fr(0n),
    publicKeys,
  })
  if (!instance.initializationHash.equals(params.initHash)) {
    throw new Error("the link's init hash does not match the escrow its secret reconstructs")
  }
  const keys: PaylinkKeyMaterial = { secretKey: params.secret, publicKeys }
  await registerPaylinkContractWithKeys({
    wallet: deps.wallet,
    instance,
    artifact,
    keyMaterial: keys,
  })
  // The escrow tags its own notes, the voucher included, so it is its own sender here.
  await deps.wallet.registerSender(instance.address)
  // The escrow's token note is tagged by the creator; a sponsored create carries the point to it.
  if (params.escrowTagSecret) {
    await registerEscrowTagSecret({
      wallet: deps.wallet,
      escrow: instance.address,
      secret: params.escrowTagSecret,
    })
  }
  return { instance, keys, artifact, adapter: paylinkEscrowAdapter(interfaceId), interfaceId }
}

/** Sponsored txs the link's escrow still holds on the voucher rail: how many exits it can pay for. */
export async function paylinkVoucherUses(
  deps: PaylinkVoucherDeps,
  params: PaylinkParams,
): Promise<number> {
  const { instance } = await registerEscrow(deps, params)
  const fpcArtifact = await registerSponsorFpc(deps.wallet, deps.sponsor)
  const fpc = Contract.at(deps.sponsor.fpcAddress, fpcArtifact, deps.wallet)
  const result = await fpc.methods.get_subscription_uses!(
    ...claimFpcAdapter(deps.sponsor.interfaceId ?? CURRENT_INTERFACE_IDS.claimFpc).subscriptionArgs(
      instance.address,
      deps.sponsor.railId,
    ),
  ).simulate({ from: instance.address, additionalScopes: [instance.address] } as never)
  return Number((result as { result: unknown }).result)
}

export interface PaylinkExitArgs extends PaylinkVoucherDeps {
  params: PaylinkParams
  tokenAddress: AztecAddress
  signer: TeeSigner
  l1Recipient: EthAddress
  /** Defaults to the wallet's flat processor tip; the portal pays `amount - tips` on L1. */
  processorTip?: bigint
  proverTip?: bigint
  /** Non-token calls riding the burn unsigned by the TEE: a swap escrow's deploy broadcast. */
  teeUnsignedInteractions?: ContractFunctionInteraction[]
  operationId?: string
  zkProof?: PaylinkL1Proof
}

/**
 * Burn a vouchered link's escrow to `l1Recipient` through the ClaimFPC voucher rail. The escrow is
 * the batch's `user` and its own note pays, so no account call rides the batch and no account is
 * needed to build it. Email exits carry a zkJWT proof bound to the Ethereum destination.
 */
export async function exitPaylinkWithVoucher(
  args: PaylinkExitArgs,
): Promise<{ txHash: string; blockNumber: number; amount: bigint; l1Recipient: string }> {
  const { params } = args
  const processorTip = args.processorTip ?? WITHDRAW_PROCESSOR_TIP
  const proverTip = args.proverTip ?? 0n
  const claimArgs = await paylinkL1ClaimArgs(
    params.paylinkType,
    args.l1Recipient,
    { processorTip, proverTip },
    args.zkProof,
  )
  if (params.amount <= processorTip + proverTip) {
    throw new Error(
      `the link's ${params.amount} does not cover the ${processorTip + proverTip} in tips`,
    )
  }

  const { instance, keys, artifact, adapter, interfaceId } = await registerEscrow(args, params)
  if (!adapter.claimToL1) throw new PaylinkOperationUnavailableError("claim to L1", interfaceId)
  const fpcArtifact = await registerSponsorFpc(args.wallet, args.sponsor)
  const tokenArtifact = await args.contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.oxideToken,
  )
  await ensureContractRegisteredInPXE(args.wallet.pxe, args.wallet.node, args.tokenAddress, () =>
    Promise.resolve(tokenArtifact),
  )
  const token = Contract.at(args.tokenAddress, tokenArtifact, args.wallet)
  const escrow = Contract.at(instance.address, artifact, args.wallet)

  const op = await buildSponsoredTeeOperation(
    {
      wallet: args.wallet,
      node: args.wallet.node as never,
      operationId: args.operationId,
      benchmarkFlow: "paylink-claim",
    },
    {
      fpcAddress: args.sponsor.fpcAddress,
      fpcArtifact,
      railId: args.sponsor.railId,
      interfaceId: args.sponsor.interfaceId,
      policy: args.sponsor.policy,
      user: instance.address,
      tokenContract: token,
      signer: args.signer,
      operations: [
        {
          kind: "outerCall",
          interaction: adapter.claimToL1(escrow, claimArgs),
          additionalScopes: [instance.address],
        },
      ],
      buildOperationCall,
      resolveSpendMetadata: makePaylinkSpendMetadataResolver(
        instance,
        params.txHash ? TxHash.fromString(params.txHash) : undefined,
        keys,
      ),
      operationClassWitnesses: [await contractClassWitness(instance)],
      teeUnsignedInteractions: args.teeUnsignedInteractions,
      // The link's amount sizes any swap escrow the caller planned; a note holding less would
      // strand the burn in an escrow that never executes.
      expectedWithdrawalAmount: params.amount,
    },
  )

  // The escrow is the only identity in the tx: it is the batch's user, the tag sender and the scope.
  const sent = await args.wallet.sendTx(op.payload, {
    from: NO_FROM,
    sendMessagesAs: instance.address,
    additionalScopes: [instance.address, ...op.sendOpts.additionalScopes],
    finalize: op.sendOpts.finalize,
    fee: op.sendOpts.fee,
    operationId: args.operationId,
    kind: "paylink-claim",
  })
  const receipt = (sent as { receipt?: { txHash?: { toString(): string }; blockNumber?: number } })
    .receipt
  if (!receipt?.txHash) throw new Error("sponsored paylink exit returned no tx hash")
  return {
    txHash: receipt.txHash.toString(),
    blockNumber: receipt.blockNumber ?? 0,
    amount: params.amount,
    l1Recipient: args.l1Recipient.toString(),
  }
}
