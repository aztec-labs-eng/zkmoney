import {
  BaseError,
  ContractFunctionRevertedError,
  zeroAddress,
  type Address,
  type PublicClient,
} from "viem"
import { normalize } from "viem/ens"
import type { QueryEntry, QueryFactory } from "../../engine/runtime/query"

export type EnsClient = Pick<PublicClient, "getEnsName" | "getEnsAddress">
export type GetEnsClient = () => EnsClient | null

function isNormalized(name: string): boolean {
  try {
    return normalize(name) === name
  } catch {
    return false
  }
}

export type EnsNames = (address: Address) => QueryEntry<string | null>

export function ensNames(query: QueryFactory, getClient: GetEnsClient): EnsNames {
  return query<[Address], string | null>("ensName", {
    load: async (address) => {
      const primary = (await getClient()?.getEnsName({ address })) ?? null
      return primary && isNormalized(primary) ? primary : null
    },
  })
}

export function ensAddresses(query: QueryFactory, getClient: GetEnsClient) {
  return query<[name: string], Address | null>("ensAddress", {
    load: (name) => lookupEnsAddress(getClient, name),
    stale: 0,
  })
}

export function looksLikeEnsName(text: string): boolean {
  return text.includes(".") && !text.split(".").includes("")
}

export function ensNameOf(text: string): string | undefined {
  if (!looksLikeEnsName(text)) return undefined
  try {
    return normalize(text)
  } catch {
    return undefined
  }
}

const NO_ADDRESS: ReadonlySet<string> = new Set([
  "ResolverNotFound",
  "ResolverNotContract",
  "UnsupportedResolverProfile",
])

export async function lookupEnsAddress(
  getClient: GetEnsClient,
  name: string,
): Promise<Address | null> {
  const client = getClient()
  if (!client) return null
  try {
    const address = await client.getEnsAddress({ name, strict: true })
    return address && address !== zeroAddress ? address : null
  } catch (err) {
    const revert =
      err instanceof BaseError && err.walk((e) => e instanceof ContractFunctionRevertedError)
    if (
      revert instanceof ContractFunctionRevertedError &&
      NO_ADDRESS.has(revert.data?.errorName ?? "")
    )
      return null
    throw err
  }
}
