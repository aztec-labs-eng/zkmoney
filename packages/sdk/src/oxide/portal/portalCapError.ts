import { decodeErrorResult, type Hex } from "viem"
import { OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"

export type PortalCapErrorKind = "global-limit" | "tx-limit" | "frozen"

const KIND_BY_ERROR = new Map<string, PortalCapErrorKind>([
  ["Caps__GlobalLimitSurpassed", "global-limit"],
  ["Caps__TxLimitSurpassed", "tx-limit"],
  ["OxidePortal__FrozenPortal", "frozen"],
])

const NESTED_KEYS = ["cause", "data", "originalError", "raw"] as const

const REVERT_DATA = /^0x[0-9a-fA-F]{8}(?:[0-9a-fA-F]{2})*$/

export function classifyPortalCapError(err: unknown): PortalCapErrorKind | undefined {
  const seen = new Set<object>()
  const visit = (value: unknown): PortalCapErrorKind | undefined => {
    if (typeof value === "string") return kindOf(value)
    if (!value || typeof value !== "object" || seen.has(value)) return undefined
    seen.add(value)
    for (const key of NESTED_KEYS) {
      const kind = visit((value as Record<string, unknown>)[key])
      if (kind) return kind
    }
    return undefined
  }
  return visit(err)
}

function kindOf(data: string): PortalCapErrorKind | undefined {
  if (!REVERT_DATA.test(data)) return undefined
  try {
    const hex = data.toLowerCase() as Hex
    return KIND_BY_ERROR.get(decodeErrorResult({ abi: OxidePortalAbi, data: hex }).errorName)
  } catch {
    return undefined
  }
}
