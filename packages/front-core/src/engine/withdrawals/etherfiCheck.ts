import type { QueryFactory } from "../runtime/query"
import { bestEffort } from "@obsidion/core/errors"
import { makeBackoff, retry } from "@aztec-labs/foundation/retry"
import { parseAbi, type Address, type PublicClient } from "viem"

export const ETHERFI_FACTORY: Address = "0xF4e147Db314947fC1275a8CbB6Cde48c510cd8CF"

export const ETHERFI_FACTORY_ABI = parseAbi([
  "function isTopUpContract(address topUpContract) view returns (bool)",
  "function isEtherFiSafe(address account) view returns (bool)",
])

export type EtherfiAddressVerdict =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "confirmed" }
  | { kind: "account" }
  | { kind: "rejected" }
  | { kind: "unknown" }

export const isEtherfiCash = (kind: EtherfiAddressVerdict["kind"]) =>
  kind === "confirmed" || kind === "account"

export type EtherfiReader = Pick<PublicClient, "readContract">

export interface EtherfiCheckDeps {
  mainnet: EtherfiReader
  optimism: EtherfiReader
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

export function etherfiVerdicts(query: QueryFactory, deps: () => EtherfiCheckDeps) {
  return query<[Address], EtherfiAddressVerdict>("etherfiVerdict", {
    load: (address) =>
      bestEffort("unknown", checkEtherfiAddress(address, deps())).then(
        (v) => v ?? { kind: "unknown" },
      ),
    stale: 0,
  })
}
