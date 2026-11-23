/**
 * Whether a pasted address is an ether.fi Cash deposit address. ether.fi uses one factory address
 * on every chain: on Optimism, where Cash accounts live, it creates each account's safe; on
 * Ethereum mainnet it deploys the account's top-up contract at the same address. Either factory
 * knowing the address confirms it, so an account whose mainnet top-up contract is not deployed yet
 * still passes. A refusal from both blocks the sheet: funds sent elsewhere never reach the Cash
 * balance.
 */
import type { QueryFactory } from "@obsidion/front-core"
import { bestEffort } from "@obsidion/core/errors"
import { makeBackoff, retry } from "@aztec-labs/foundation/retry"
import { parseAbi, type Address, type PublicClient } from "viem"

/** ether.fi's factory: TopUpSourceFactory on Ethereum mainnet, EtherFiSafeFactory on Optimism. */
export const ETHERFI_FACTORY: Address = "0xF4e147Db314947fC1275a8CbB6Cde48c510cd8CF"

export const ETHERFI_FACTORY_ABI = parseAbi([
  "function isTopUpContract(address topUpContract) view returns (bool)",
  "function isEtherFiSafe(address account) view returns (bool)",
])

export type EtherfiAddressVerdict =
  | { kind: "idle" } // no parseable address
  | { kind: "checking" }
  | { kind: "confirmed" } // the mainnet factory deployed its top-up contract
  | { kind: "account" } // the Optimism factory created its safe; no mainnet deposit yet
  | { kind: "rejected" } // neither factory knows it
  | { kind: "unknown" } // a read did not answer, and none confirmed it

/** Whether either factory knows the address as an ether.fi Cash account. */
export const isEtherfiCash = (kind: EtherfiAddressVerdict["kind"]) =>
  kind === "confirmed" || kind === "account"

export type EtherfiReader = Pick<PublicClient, "readContract">

export interface EtherfiCheckDeps {
  mainnet: EtherfiReader
  optimism: EtherfiReader
  /** Seconds between attempts at a failed read. */
  retryDelaysS?: readonly number[]
}

const RETRY_DELAYS_S = [0.5, 1]

export async function checkEtherfiAddress(
  address: Address,
  deps: EtherfiCheckDeps,
): Promise<EtherfiAddressVerdict> {
  const ask = (client: EtherfiReader, functionName: "isTopUpContract" | "isEtherFiSafe") =>
    retry(
      () =>
        client.readContract({
          address: ETHERFI_FACTORY,
          abi: ETHERFI_FACTORY_ABI,
          functionName,
          args: [address],
        }),
      `ether.fi ${functionName}`,
      makeBackoff([...(deps.retryDelaysS ?? RETRY_DELAYS_S)]),
      undefined,
      true,
    )
  const [topUp, safe] = await Promise.allSettled([
    ask(deps.mainnet, "isTopUpContract"),
    ask(deps.optimism, "isEtherFiSafe"),
  ])
  if (topUp.status === "fulfilled" && topUp.value) return { kind: "confirmed" }
  if (safe.status === "fulfilled" && safe.value) return { kind: "account" }
  if (topUp.status === "rejected" || safe.status === "rejected") return { kind: "unknown" }
  return { kind: "rejected" }
}

/** Each address's verdict, read again on every read; a read that throws is `unknown`. */
export function etherfiVerdicts(query: QueryFactory, deps: () => EtherfiCheckDeps) {
  return query<[Address], EtherfiAddressVerdict>("etherfiVerdict", {
    load: (address) =>
      bestEffort("unknown", checkEtherfiAddress(address, deps())).then(
        (v) => v ?? { kind: "unknown" },
      ),
    stale: 0,
  })
}
