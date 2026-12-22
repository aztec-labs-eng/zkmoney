import type { SimulationTimings } from "@aztec-labs/stdlib/tx"
import type { SimFunctionTiming } from "@obsidion/core/types"

export const NON_ALLOWLISTED = "<non-allowlisted>"

export const ALLOWLISTED_NAMES: ReadonlySet<string> = new Set([
  "OxideToken:transfer",
  "OxideToken:withdraw",
  "OxideToken:publish_da",
  "OxideToken:claim",
  "OxideToken:recurse_subtract_balance_internal",
  ...["ObsidionAccountAlpha", "ObsidionAccountAlphaSimulated", "ObsidionAccountAlphaTest"].flatMap(
    (c) => [`${c}:entrypoint`, `${c}:entrypoint_with_intent`],
  ),
  "PaylinkDirect:claim",
  "PaylinkDirect:refund",
  "PaylinkDirect:deposit",
  "PaylinkEmail:refund",
  "SponsorFPC:fee_entrypoint_private",
  "SponsorFPC:fee_entrypoint_public",
  "PasswordFPC:fee_entrypoint_private",
])

const ALLOWLISTED_PREFIXES = ["private_kernel_", "hiding_kernel"] as const

export function normalizeFunctionName(functionName: string): string {
  if (ALLOWLISTED_NAMES.has(functionName)) return functionName
  if (ALLOWLISTED_PREFIXES.some((p) => functionName.startsWith(p))) return functionName
  return NON_ALLOWLISTED
}

function sumOracleTimes(oracles: Record<string, { times: number[] }> | undefined): number {
  if (!oracles || typeof oracles !== "object") return 0
  let total = 0
  for (const o of Object.values(oracles)) {
    const times = o?.times
    if (!Array.isArray(times)) continue
    for (const t of times) if (typeof t === "number") total += t
  }
  return total
}

export function extractSimFunctions(
  timings: SimulationTimings | undefined,
): SimFunctionTiming[] | undefined {
  if (!timings) return undefined

  const perFunction = Array.isArray(timings.perFunction) ? timings.perFunction : []
  const byName = new Map<string, SimFunctionTiming>()
  for (const fn of perFunction) {
    if (!fn || typeof fn.functionName !== "string") continue
    const witgenMs = typeof fn.time === "number" ? fn.time : 0
    const name = normalizeFunctionName(fn.functionName)
    const oracleMs = sumOracleTimes(fn.oracles)
    const existing = byName.get(name)
    if (existing) {
      existing.witgenMs += witgenMs
      existing.oracleMs += oracleMs
    } else {
      byName.set(name, { name, witgenMs, oracleMs })
    }
  }
  return Array.from(byName.values())
}
