/**
 * A relay request as a ClaimFPC batch carries it: the FPC's `relay_<n>_fields` call, which checks
 * the request against the rail's policy and caps and then asks the ledger to relay it.
 */
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  type ContractArtifact,
  type FunctionAbi,
  FunctionCall,
  FunctionSelector,
  FunctionType,
  encodeArguments,
  getFunctionReturnType,
} from "@aztec-labs/stdlib/abi"
import { toRequestRelayCall, type RelayRequestParams } from "@aztec-relay/relay-lib"
import type { Address } from "viem"

import { identifyRelayRequest, type IdentifiedRelayRequest } from "../../relay/relayRequest.js"
import {
  KIND_RELAY,
  type ClaimFpcPolicy,
  type ClaimFpcPolicyMerkleProof,
  type ClaimFpcRailTerms,
} from "./claimSponsoredCall.js"

/** What a relay request is checked against: a rail's policy and its caps. */
export interface ClaimFpcRelayRail extends ClaimFpcRailTerms {
  railId: number
  policy: ClaimFpcPolicy
}

/** Why the FPC would refuse a relay request. The wallet waits, or asks for less. */
export type ClaimFpcRelayRefusal =
  | "notWhitelisted"
  | "gasLimit"
  | "gasPrice"
  | "priorityGasPrice"
  | "relayTip"
  | "latencyTip"
  | "latencyDeadline"

export class ClaimFpcRelayRefusedError extends Error {
  constructor(readonly reason: ClaimFpcRelayRefusal, message: string) {
    super(message)
    this.name = "ClaimFpcRelayRefusedError"
  }
}

export interface ClaimFpcRelayCall extends IdentifiedRelayRequest {
  /** The FPC's `relay_<n>_fields` call, for the batch's `innerCalls`. */
  call: FunctionCall
  /** What the call costs the batch, for the batch's `charge`: the request's max cost. */
  charge: bigint
}

/** The `RELAY` leaf of the function `selector` of the L1 contract `target`, if the policy has one. */
export function claimFpcRelayLeaf(
  policy: ClaimFpcPolicy,
  target: Address,
  selector: number,
): ClaimFpcPolicyMerkleProof | undefined {
  const targetField = EthAddress.fromString(target).toField()
  const selectorField = new Fr(BigInt(selector))
  return policy.witnesses.find(
    ({ entry }) =>
      entry.kind === KIND_RELAY &&
      entry.target.equals(targetField) &&
      entry.selector.equals(selectorField),
  )
}

/** Throws the refusal the FPC's `relay_max_cost` would make, before anything is proven. */
function assertWithinRail(
  rail: ClaimFpcRelayRail,
  leaf: ClaimFpcPolicyMerkleProof | undefined,
  params: RelayRequestParams,
): asserts leaf is ClaimFpcPolicyMerkleProof {
  const refuse = (reason: ClaimFpcRelayRefusal, what: string): never => {
    throw new ClaimFpcRelayRefusedError(reason, `rail ${rail.railId} refuses the relay: ${what}`)
  }
  if (!leaf) {
    return refuse(
      "notWhitelisted",
      `no entry for ${params.target}:0x${params.selector.toString(16).padStart(8, "0")}`,
    )
  }
  if (params.gasLimit > leaf.entry.max_gas_limit) {
    refuse("gasLimit", `gas limit ${params.gasLimit} above the cap ${leaf.entry.max_gas_limit}`)
  }
  if (params.maxAztecPerGas > rail.maxAztecPerGas) {
    refuse("gasPrice", `${params.maxAztecPerGas} per gas above the cap ${rail.maxAztecPerGas}`)
  }
  if (params.maxPriorityAztecPerGas > rail.maxPriorityAztecPerGas) {
    refuse(
      "priorityGasPrice",
      `priority ${params.maxPriorityAztecPerGas} per gas above the cap ` +
        `${rail.maxPriorityAztecPerGas}`,
    )
  }
  if (params.relayTip > rail.maxRelayTip) {
    refuse("relayTip", `relay tip ${params.relayTip} above the cap ${rail.maxRelayTip}`)
  }
  if (params.latencyTip > rail.maxLatencyTip) {
    refuse("latencyTip", `latency tip ${params.latencyTip} above the cap ${rail.maxLatencyTip}`)
  }
  if (params.latencyTip > 0n && params.latencyDeadline > params.deadline) {
    refuse("latencyDeadline", "the latency deadline is after the deadline")
  }
}

/** A request `rail` accepts: the FPC function that carries it, with the request's id and cost. */
export interface ClaimFpcRelayRequest extends IdentifiedRelayRequest {
  /** The FPC's `relay_<n>_fields`. */
  abi: FunctionAbi
  /** Its arguments, as the ABI encodes them. */
  args: unknown[]
}

interface ClaimFpcRelayOpts {
  fpcAddress: AztecAddress
  fpcArtifact: ContractArtifact
  rail: ClaimFpcRelayRail
  params: RelayRequestParams
}

/**
 * The FPC function that requests the relay of `params` on `rail`. Throws a
 * `ClaimFpcRelayRefusedError` for a request the rail's policy or caps refuse.
 */
export function claimFpcRelayRequest(opts: ClaimFpcRelayOpts): ClaimFpcRelayRequest {
  const { fpcAddress, fpcArtifact, rail, params } = opts
  const leaf = claimFpcRelayLeaf(rail.policy, params.target, params.selector)
  assertWithinRail(rail, leaf, params)

  const ledgerCall = toRequestRelayCall(params)
  const name = ledgerCall.method.replace("request_relay_", "relay_")
  const abi = fpcArtifact.functions.find((f) => f.name === name)
  if (!abi) throw new Error(`ClaimFPC artifact has no "${name}" function`)
  return {
    ...identifyRelayRequest(fpcAddress, params),
    abi,
    args: [rail.railId, leaf, ...ledgerCall.args],
  }
}

/** `claimFpcRelayRequest` as a call for a batch's `innerCalls`, and its charge. */
export async function buildClaimFpcRelayCall(opts: ClaimFpcRelayOpts): Promise<ClaimFpcRelayCall> {
  const { abi, args, ...identified } = claimFpcRelayRequest(opts)
  const call = FunctionCall.from({
    name: abi.name,
    to: opts.fpcAddress,
    selector: await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters),
    type: FunctionType.PRIVATE,
    isStatic: false,
    hideMsgSender: false,
    args: encodeArguments(abi, args),
    returnType: getFunctionReturnType(abi),
  })
  return { ...identified, call, charge: identified.maxCost }
}
