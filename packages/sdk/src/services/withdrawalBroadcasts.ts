import { AztecAddress } from "@aztec/aztec.js/addresses"
import type { ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import { EthAddress } from "@aztec/foundation/eth-address"
import {
  encodeWithdrawalBroadcast,
  encodeSwapEscrowDeploy,
  predictSwapEscrowAddressLocally,
  type SwapEscrowArgs,
} from "@oxide/l1-contracts"
import {
  broadcastL1Operation,
  broadcastLegacyL1Operation,
  broadcastL1OperationPair,
} from "@oxide/oxide-client/broadcaster_calls.js"
import {
  L1OperationCondition,
  type BroadcastL1Operation,
} from "@oxide/oxide-lib/l1_operation_calldata.js"
import {
  ContractService,
  SIPABroadcasterContract,
  getSipaBroadcasterArtifact,
  ensureContractRegisteredInPXE,
} from "@obsidion/contracts"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { swapL1Operation } from "../oxide/swapOnWithdraw.js"
import type { ObsidionWallet } from "../obsidion/ObsidionWallet.js"

export interface WithdrawalBroadcastOptions {
  tuple?: Pick<
    OxideEnvTuple,
    | "portal"
    | "token"
    | "l2Token"
    | "pool"
    | "withdrawalProtocol"
    | "l2SipaBroadcaster"
    | "withdrawalSubsidyManager"
    | "swapEscrowFactory"
  >
  swap?: SwapEscrowArgs
}

export async function withdrawalBroadcasts(
  wallet: ObsidionWallet,
  service: ContractService,
  token: AztecAddress,
  recipient: EthAddress,
  options?: WithdrawalBroadcastOptions,
  legacyCalls: ContractFunctionInteraction[] = [],
): Promise<ContractFunctionInteraction[]> {
  let tuple = options?.tuple
  if (!tuple) {
    const client = service.getOxideClient()
    if (client) {
      await client.initialize()
      tuple = client.getCurrentTuple() ?? undefined
      if (!tuple) throw new Error("The withdrawal deployment is unavailable")
    }
  }
  if (!tuple) throw new Error("A withdrawal requires its source deployment tuple")
  if (tuple.l2Token.toLowerCase() !== token.toString().toLowerCase()) {
    throw new Error("The withdrawal token differs from its source deployment")
  }
  const protocol = tuple?.withdrawalProtocol ?? "legacy"
  if (protocol !== "legacy" && protocol !== "l1-operation")
    throw new Error("Unknown withdrawal protocol")
  if (protocol === "l1-operation" && legacyCalls.length) {
    throw new Error("Use a structured swap operation for the withdrawal protocol")
  }
  if (protocol === "legacy" && !options?.swap) return legacyCalls
  if (!tuple?.l2SipaBroadcaster || !tuple.withdrawalSubsidyManager || !tuple.token || !tuple.pool) {
    throw new Error("The withdrawal deployment has no complete broadcaster configuration")
  }
  let swap: BroadcastL1Operation | undefined
  if (options?.swap) {
    if (!tuple.swapEscrowFactory) throw new Error("The source deployment has no swap factory")
    const factory = EthAddress.fromString(tuple.swapEscrowFactory)
    const escrow = predictSwapEscrowAddressLocally(factory.toString(), options.swap)
    if (escrow.toLowerCase() !== recipient.toString().toLowerCase()) {
      throw new Error("The swap escrow differs from the withdrawal destination")
    }
    swap = swapL1Operation(
      { escrow, deployCalldata: encodeSwapEscrowDeploy(options.swap) },
      {
        swapEscrowFactory: factory.toString(),
        dai: EthAddress.fromString(tuple.token).toString(),
      },
    )
  }
  const address = AztecAddress.fromStringUnsafe(tuple.l2SipaBroadcaster)
  const artifact = await service.getArtifactForInstance(address, getSipaBroadcasterArtifact)
  await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, address, () =>
    Promise.resolve(artifact),
  )
  const broadcaster = SIPABroadcasterContract.at(address, artifact, wallet)
  if (protocol === "legacy") return [...legacyCalls, broadcastLegacyL1Operation(broadcaster, swap!)]
  const withdrawal: BroadcastL1Operation = {
    target: EthAddress.fromString(tuple.pool!),
    payoutToken: EthAddress.fromString(tuple.token),
    calldata: Buffer.from(
      encodeWithdrawalBroadcast(
        EthAddress.fromString(tuple.portal),
        EthAddress.fromString(tuple.withdrawalSubsidyManager),
      ).slice(2),
      "hex",
    ),
    condition: L1OperationCondition.messageInOutbox(),
  }
  return [
    swap
      ? broadcastL1OperationPair(broadcaster, [withdrawal, swap])
      : broadcastL1Operation(broadcaster, withdrawal),
  ]
}
