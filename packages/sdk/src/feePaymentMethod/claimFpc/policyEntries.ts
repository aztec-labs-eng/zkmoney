/** The entries a ClaimFPC rail's policy is built from. */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { FunctionSelector, type ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { RELAY_ARGS_SIZES } from "@aztec-relay/relay-lib"
import type { Address } from "viem"

import {
  KIND_BY_ADDRESS,
  KIND_BY_ANY,
  KIND_BY_SELF,
  KIND_RELAY,
  type ClaimFpcWhitelistEntry,
} from "./claimSponsoredCall.js"

/** The FPC's relay forwarders, one per size of the ledger's `args`. */
export const CLAIM_FPC_RELAY_FUNCTIONS = RELAY_ARGS_SIZES.map((size) => `relay_${size}_fields`)

/** The L1 selector of aztec-relay's `OxideWithdrawer.withdraw()`, which the RELAY leaf of a release names. */
export { OXIDE_WITHDRAW_SELECTOR } from "@aztec-relay/oxide/withdraw_args.js"

/** The FPC function that gifts a voucher. */
export const CLAIM_FPC_GIFT_FUNCTION = "gift_voucher"

/** The ledger function that credits an app with a deposit or a pushed remainder. */
export const RELAY_LEDGER_CREDIT_FUNCTION = "credit"

async function privateSelector(artifact: ContractArtifact, name: string): Promise<Fr> {
  const abi = artifact.functions.find((f) => f.name === name)
  if (!abi) throw new Error(`${artifact.name} artifact has no "${name}" function`)
  return (await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)).toField()
}

/** Any call to a contract other than the FPC and its ledger. */
export function byAnyEntry(): ClaimFpcWhitelistEntry {
  return { kind: KIND_BY_ANY, target: Fr.ZERO, selector: Fr.ZERO, max_gas_limit: 0n }
}

/** The private function `name` of the contract at `target`. */
export async function byAddressEntry(
  target: AztecAddress,
  artifact: ContractArtifact,
  name: string,
): Promise<ClaimFpcWhitelistEntry> {
  return {
    kind: KIND_BY_ADDRESS,
    target: target.toField(),
    selector: await privateSelector(artifact, name),
    max_gas_limit: 0n,
  }
}

/** The FPC's own function `name`, which returns a `Charge`. */
export async function bySelfEntry(
  fpcArtifact: ContractArtifact,
  name: string,
): Promise<ClaimFpcWhitelistEntry> {
  return {
    kind: KIND_BY_SELF,
    target: Fr.ZERO,
    selector: await privateSelector(fpcArtifact, name),
    max_gas_limit: 0n,
  }
}

/** Every relay forwarder: what a rail needs before any of its `RELAY` entries can be requested. */
export function relayForwarderEntries(
  fpcArtifact: ContractArtifact,
): Promise<ClaimFpcWhitelistEntry[]> {
  return Promise.all(CLAIM_FPC_RELAY_FUNCTIONS.map((name) => bySelfEntry(fpcArtifact, name)))
}

/** The L1 function `selector` of `target`, relayed with at most `maxGasLimit` gas. */
export function relayEntry(
  target: Address,
  selector: number,
  maxGasLimit: bigint,
): ClaimFpcWhitelistEntry {
  return {
    kind: KIND_RELAY,
    target: EthAddress.fromString(target).toField(),
    selector: new Fr(BigInt(selector)),
    max_gas_limit: maxGasLimit,
  }
}
