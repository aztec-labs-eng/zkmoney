/**
 * The parts of a sponsored game batch the red envelope needs: its envelope rebuilt from the link, the token, and the
 * plain and TEE-attested ClaimFPC batches the main account pays for.
 *
 * Copies of doubler/doublerClient.ts's module-private `gameOf`, `tokenAt`, `noTransferMeta`, `intentFor`,
 * `sendTeeBatch`, `resolverByOwner`, `txHashOf`, its in-client plain batch and one bet account's part of its `sweep`,
 * because the doubler service is not this game's to edit. Dedupe them once doublerClient.ts exports them.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { computeAuthWitMessageHash } from "@aztec-labs/aztec.js/authorization"
import { Contract, type ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  type ContractInstanceWithAddress,
  getContractInstanceFromInstantiationParams,
} from "@aztec-labs/stdlib/contract"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import type { ChainInfo } from "@aztec-labs/entrypoints/interfaces"
import { TRANSFER_META_LEN } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { DEFAULT_CONTRACTS, ensureContractRegisteredInPXE } from "@obsidion/contracts"
import type { Operation, SpendMetadataResolver } from "../../oxide/index.js"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
} from "../../feePaymentMethod/index.js"
import {
  contractClassWitness,
  linkChainInfo,
  registerSponsorFpc,
  type ClaimSponsorContext,
} from "../claimFpc/claimSponsor.js"
import { sponsoredAccounts } from "../claimFpc/sponsoredAccounts.js"
import type { DoublerDeps, DoublerReadDeps } from "../doubler/doublerClient.js"
import { BET_SWEEP, type BetAccount } from "../doubler/doublerBets.js"
import { assertLinkChain } from "../paylink/link/paylinkInlineCodec.js"
import {
  buildSponsoredTeeOperation,
  type SponsoredTeeOperationArgs,
} from "../tee/sponsoredTeeOperation.js"
import { buildTokenOperationCall } from "../tee/tokenOperationCall.js"
import { TokenService } from "../token/TokenService.js"
import { buildTransferMetaForSend } from "../token/transferMeta.js"
import type { RedEnvelopeLink, RedEnvelopeSendOptions } from "./types.js"

/**
 * The link's envelope, refusing a class or rollup the link was not made for. `register` puts it in this PXE as an
 * account, so it syncs the envelope's notes.
 */
export async function envelopeOf(
  deps: DoublerReadDeps,
  link: RedEnvelopeLink,
): Promise<{
  instance: ContractInstanceWithAddress
  envelope: Contract
  register(): Promise<void>
}> {
  const classId = link.classId.toString()
  const artifact = await deps.contractService
    .getArtifactForClass(classId, DEFAULT_CONTRACTS.redEnvelope)
    .catch(async (error: unknown) => {
      if (
        (await deps.contractService.getKnownClassIds(DEFAULT_CONTRACTS.redEnvelope)).includes(
          classId,
        )
      ) {
        throw error
      }
      throw new WalletError("redEnvelope.unknownClass", classId)
    })
  const instance = await getContractInstanceFromInstantiationParams(artifact, {
    salt: new Fr(0n),
    publicKeys: (await deriveKeys(link.secret)).publicKeys,
  })
  if (!instance.currentContractClassId.equals(link.classId)) {
    throw new WalletError("redEnvelope.unknownClass", classId)
  }
  assertLinkChain(link, await linkChainInfo(deps.wallet))
  return {
    instance,
    envelope: Contract.at(instance.address, artifact, deps.wallet),
    register: async () => {
      await deps.contractService.registerUserAccount(
        instance,
        link.secret,
        DEFAULT_CONTRACTS.redEnvelope,
        deps.wallet.pxe,
      )
      // The envelope tags its own notes, so it is its own sender.
      await deps.wallet.registerSender(instance.address)
    },
  }
}

/** The token at `address`, registered in this PXE with its immutables stored. */
export async function tokenAt(deps: DoublerReadDeps, address: AztecAddress): Promise<Contract> {
  const { wallet, contractService } = deps
  const artifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.oxideToken,
    address,
  )
  await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, address, () =>
    Promise.resolve(artifact),
  )
  await TokenService.ensureImmutablesStored(wallet, contractService, address)
  return Contract.at(address, artifact, wallet)
}

/** The meta a contract's own transfer carries: none. */
export function noTransferMeta(): Fr[] {
  return new Array<Fr>(TRANSFER_META_LEN).fill(Fr.ZERO)
}

export function intentFor(
  caller: AztecAddress,
  action: ContractFunctionInteraction,
  chainInfo: ChainInfo,
): Promise<Fr> {
  return computeAuthWitMessageHash({ caller, action }, chainInfo)
}

function txHashOf(sent: unknown): string {
  const txHash = (
    sent as { receipt?: { txHash?: { toString(): string } } }
  ).receipt?.txHash?.toString()
  if (!txHash) throw new WalletError("invariant", "a sponsored batch returned no tx hash")
  return txHash
}

/** Each nullified note's metadata from the resolver of its owner. */
export function resolverByOwner(
  owners: [AztecAddress, SpendMetadataResolver][],
): SpendMetadataResolver {
  return async (nullified) => {
    const owned = owners.find(([owner]) => owner.equals(nullified.owner))
    if (!owned) {
      throw new WalletError("invariant", `the batch spends a note of ${nullified.owner.toString()}`)
    }
    return owned[1](nullified)
  }
}

/**
 * What an envelope send runs on: the doubler's deps, plus a hook a sponsored send calls once it landed, so the wallet
 * knows a subscribe landed before the PXE syncs its note and does not subscribe a second time.
 */
export type RedEnvelopeDeps = DoublerDeps & {
  onSponsored?: (sponsor: ClaimSponsorContext) => void
}

/** Builds and sends a TEE-attested batch the main account pays for. */
export async function sendTeeBatch(
  deps: RedEnvelopeDeps,
  token: Contract,
  args: Pick<
    SponsoredTeeOperationArgs,
    | "operations"
    | "operationClassWitnesses"
    | "resolveSpendMetadata"
    | "resolveDepositSpendMetadata"
    | "accountCall"
    | "intentHashes"
    | "combinedAuthWitness"
    | "teeUnsignedInteractions"
  >,
  scopes: AztecAddress[],
  options: RedEnvelopeSendOptions | undefined,
): Promise<string> {
  const { wallet, sponsor } = deps
  const main = deps.account.getAddress()
  const paying = sponsoredAccounts(sponsor, main)
  const op = await buildSponsoredTeeOperation(
    { wallet, node: wallet.node as never, operationId: options?.operationId },
    {
      fpcAddress: sponsor.fpcAddress,
      fpcArtifact: await registerSponsorFpc(wallet, sponsor),
      railId: sponsor.railId,
      policy: sponsor.policy,
      ...paying.args,
      tokenContract: token,
      signer: deps.teeSigner,
      buildOperationCall: (operation, capsules) =>
        operation.kind === "outerCall"
          ? operation.interaction.with({ capsules })
          : buildTokenOperationCall(token, operation, capsules),
      gate: sponsor.subscribe?.gate,
      ...args,
    },
  )
  const txHash = txHashOf(
    await wallet.sendTx(op.payload, {
      from: NO_FROM,
      sendMessagesAs: main,
      additionalScopes: [...paying.scopes, ...scopes, ...op.sendOpts.additionalScopes],
      finalize: op.sendOpts.finalize,
      fee: op.sendOpts.fee,
      operationId: options?.operationId,
      onTxHash: options?.onTxHash,
    }),
  )
  deps.onSponsored?.(sponsor)
  return txHash
}

/** Sends a batch that moves no tokens, so no TEE signs it: the main account pays, nothing else authorizes. */
export async function sendPlainBatch(
  deps: RedEnvelopeDeps,
  interaction: ContractFunctionInteraction,
  classWitnesses: Awaited<ReturnType<typeof contractClassWitness>>[],
  scopes: AztecAddress[],
  options: RedEnvelopeSendOptions | undefined,
): Promise<string> {
  const { wallet, sponsor, account } = deps
  const main = account.getAddress()
  const paying = sponsoredAccounts(sponsor, main)
  const innerCalls = (await interaction.request()).calls
  const common = {
    fpcAddress: sponsor.fpcAddress,
    fpcArtifact: await registerSponsorFpc(wallet, sponsor),
    railId: sponsor.railId,
    policy: sponsor.policy,
    ...paying.args,
    innerCalls,
    classWitnesses,
  }
  const payload: ExecutionPayload = sponsor.subscribe
    ? await buildClaimSubscribePayload({ ...common, gate: sponsor.subscribe.gate })
    : await buildClaimSponsorPayload(common)
  const txHash = txHashOf(
    await wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: main,
      additionalScopes: [...paying.scopes, ...scopes],
      fee: claimFpcSponsoredFee(sponsor.policy, innerCalls),
      operationId: options?.operationId,
      onTxHash: options?.onTxHash,
    }),
  )
  deps.onSponsored?.(sponsor)
  return txHash
}

/** Moves what the claim address `claim` holds to the main account, through its own SWEEP approval. Returns it. */
export async function sweepClaimAddress(
  deps: RedEnvelopeDeps,
  token: Contract,
  claim: BetAccount,
  options: RedEnvelopeSendOptions | undefined,
): Promise<bigint> {
  await claim.register()
  const { result } = await token.methods.balance_of!(claim.address).simulate({
    from: claim.address,
  })
  const amount = BigInt(result as bigint)
  if (amount === 0n) return 0n
  const transfer = {
    kind: "transfer",
    from: claim.address,
    to: deps.account.getAddress(),
    amount,
    authwitNonce: Fr.random(),
    meta: buildTransferMetaForSend({}),
  } satisfies Operation
  await claim.approve(buildTokenOperationCall(token, transfer, []), {
    kind: BET_SWEEP,
    caller: deps.sponsor.fpcAddress,
    amount,
    meta: transfer.meta,
    nonce: transfer.authwitNonce,
    transferNonce: Fr.ZERO,
  })
  await sendTeeBatch(
    deps,
    token,
    {
      operations: [transfer],
      operationClassWitnesses: [undefined],
      resolveSpendMetadata: resolverByOwner([
        [claim.address, await claim.makeSpendMetadataResolver()],
      ]),
    },
    [claim.address],
    options,
  )
  return amount
}
