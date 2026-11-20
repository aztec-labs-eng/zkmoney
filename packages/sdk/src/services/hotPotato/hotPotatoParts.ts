/**
 * The plumbing a hot potato client runs on: the game held in this PXE as an account, its token, and the ClaimFPC
 * sponsor batch every send rides. These mirror the doubler client's private helpers in
 * packages/sdk/src/services/doubler/doublerClient.ts, which the crew rules keep unedited, so they are not exported
 * from there. Once that file exports them (or a shared games module takes them), these go.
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
import type { ChainInfo } from "@aztec-labs/entrypoints/interfaces"
import { TRANSFER_META_LEN } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { DEFAULT_CONTRACTS, ensureContractRegisteredInPXE } from "@obsidion/contracts"
import type { SpendMetadataResolver } from "../../oxide/index.js"
import {
  linkChainInfo,
  registerSponsorFpc,
  type ClaimSponsorContext,
} from "../claimFpc/claimSponsor.js"
import { sponsoredAccounts } from "../claimFpc/sponsoredAccounts.js"
import { assertLinkChain } from "../paylink/link/paylinkInlineCodec.js"
import {
  buildSponsoredTeeOperation,
  type SponsoredTeeOperationArgs,
} from "../tee/sponsoredTeeOperation.js"
import { buildTokenOperationCall } from "../tee/tokenOperationCall.js"
import { TokenService } from "../token/TokenService.js"
import type { DoublerDeps, DoublerReadDeps } from "../doubler/doublerClient.js"
import type { HotPotatoLink, HotPotatoSendOptions } from "./types.js"

/** What a hot potato client runs on: the doubler's deps, plus an optional post-send hook for subscription state. */
export type HotPotatoDeps = DoublerDeps & {
  onSponsored?: (sponsor: ClaimSponsorContext) => void
}
/** What reading a game takes: the wallet and its contract service. A visitor has these and no account. */
export type HotPotatoReadDeps = DoublerReadDeps

/**
 * The link's game, refusing a class or rollup the link was not made for. `register` puts it in this PXE as an
 * account, so it syncs the game's notes.
 */
export async function potatoOf(
  deps: HotPotatoReadDeps,
  link: HotPotatoLink,
): Promise<{ instance: ContractInstanceWithAddress; game: Contract; register(): Promise<void> }> {
  const classId = link.classId.toString()
  const artifact = await deps.contractService
    .getArtifactForClass(classId, DEFAULT_CONTRACTS.hotPotato)
    .catch(async (error: unknown) => {
      if (
        (await deps.contractService.getKnownClassIds(DEFAULT_CONTRACTS.hotPotato)).includes(classId)
      ) {
        throw error
      }
      throw new WalletError("hotPotato.unknownClass", classId)
    })
  const instance = await getContractInstanceFromInstantiationParams(artifact, {
    salt: new Fr(0n),
    publicKeys: (await deriveKeys(link.secret)).publicKeys,
  })
  if (!instance.currentContractClassId.equals(link.classId)) {
    throw new WalletError("hotPotato.unknownClass", classId)
  }
  assertLinkChain(link, await linkChainInfo(deps.wallet))
  return {
    instance,
    game: Contract.at(instance.address, artifact, deps.wallet),
    register: async () => {
      await deps.contractService.registerUserAccount(
        instance,
        link.secret,
        DEFAULT_CONTRACTS.hotPotato,
        deps.wallet.pxe,
      )
      // The game tags its own Game and Config notes, so it is its own sender.
      await deps.wallet.registerSender(instance.address)
    },
  }
}

/** The token at `address`, registered in this PXE with its immutables stored. */
export async function tokenAt(deps: HotPotatoReadDeps, address: AztecAddress): Promise<Contract> {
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

/** Builds and sends a TEE-attested batch the main account pays for. */
export async function sendTeeBatch(
  deps: HotPotatoDeps,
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
  options: HotPotatoSendOptions | undefined,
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

export function txHashOf(sent: unknown): string {
  const txHash = (
    sent as { receipt?: { txHash?: { toString(): string } } }
  ).receipt?.txHash?.toString()
  if (!txHash) throw new WalletError("invariant", "a sponsored batch returned no tx hash")
  return txHash
}
