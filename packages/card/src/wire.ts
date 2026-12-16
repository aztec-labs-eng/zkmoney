// The wire form of an instance and of a Vault's privacy keys, as the Card System reads them
// (`packages/chain/src/wire.ts` of the card repo): the instance as JSON by `jsonStringify`, the keys as hex by name.
import { jsonStringify } from "@aztec-labs/foundation/json-rpc"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"

export type WireInstance = { [k: string]: unknown; address: string }
export type WireKeys = { [name: string]: string }

export const instanceToWire = (instance: ContractInstanceWithAddress): WireInstance =>
  JSON.parse(jsonStringify(instance)) as WireInstance

type HexValue = { toString(): string }

export function keysToWire(keys: {
  masterNullifierHidingSecretKey: HexValue
  masterIncomingViewingSecretKey: HexValue
  masterOutgoingViewingSecretKey: HexValue
  masterTaggingSecretKey: HexValue
  masterMessageSigningPublicKey: HexValue
  masterFallbackPublicKey: HexValue
}): WireKeys {
  return {
    nhk: keys.masterNullifierHidingSecretKey.toString(),
    ivsk: keys.masterIncomingViewingSecretKey.toString(),
    ovsk: keys.masterOutgoingViewingSecretKey.toString(),
    tsk: keys.masterTaggingSecretKey.toString(),
    mspk: keys.masterMessageSigningPublicKey.toString(),
    fbpk: keys.masterFallbackPublicKey.toString(),
  }
}
