/**
 * A relay request as a ClaimFPC batch carries it: the FPC's `relay_<n>_fields` call, which checks
 * the request against the rail and then asks the ledger to relay it.
 */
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
import { isAddressEqual, numberToHex } from "viem"

import { identifyRelayRequest, type IdentifiedRelayRequest } from "../../relay/relayRequest.js"
import type { ClaimFpcRail } from "./claimFpcConfig.js"

/** Why the FPC would refuse a relay request. The wallet waits, or asks for less. */
export type ClaimFpcRelayRefusal =
  | "otherCall"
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

/** Whether `rail` relays the L1 function `selector` of `target`. */
export function claimFpcRelays(
  { relay }: Pick<ClaimFpcRail, "relay">,
  { target, selector }: Pick<RelayRequestParams, "target" | "selector">,
): boolean {
  if (!relay) return true
  return isAddressEqual(relay.target, target) && Number(relay.selector) === selector
}

/** Throws the refusal the FPC's `relay_max_cost` would make, before anything is proven. It leaves the
 *  deadline to the FPC, which counts the rail's lifetime from the tx's anchor block. */
function assertWithinRail(rail: ClaimFpcRail, params: RelayRequestParams): void {
  const refuse = (reason: ClaimFpcRelayRefusal, what: string): never => {
    throw new ClaimFpcRelayRefusedError(reason, `rail "${rail.name}" refuses the relay: ${what}`)
  }
  if (!claimFpcRelays(rail, params)) {
    refuse(
      "otherCall",
      `it relays only ${rail.relay?.target}:${rail.relay?.selector}, not ` +
        `${params.target}:${numberToHex(params.selector, { size: 4 })}`,
    )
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
  rail: ClaimFpcRail
  params: RelayRequestParams
}

/**
 * The FPC function that requests the relay of `params` on `rail`. Throws a
 * `ClaimFpcRelayRefusedError` for a request the rail refuses.
 */
export function claimFpcRelayRequest(opts: ClaimFpcRelayOpts): ClaimFpcRelayRequest {
  const { fpcAddress, fpcArtifact, rail, params } = opts
  assertWithinRail(rail, params)

  const ledgerCall = toRequestRelayCall(params)
  const name = ledgerCall.method.replace("request_relay_", "relay_")
  const abi = fpcArtifact.functions.find((f) => f.name === name)
  if (!abi) throw new Error(`ClaimFPC artifact has no "${name}" function`)
  return {
    ...identifyRelayRequest(fpcAddress, params),
    abi,
    args: [rail.railId, ...ledgerCall.args],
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
