import type { ProvingTimings } from "@aztec-labs/stdlib/tx"

export function benchNow(): number {
  try {
    return performance.now()
  } catch {
    return 0
  }
}

export interface ProveTimingScalars {
  sync: number
  userWitgen: number
  kernelWitgen: number
  proving: number
  total: number
  unaccounted: number
}

const KERNEL_PREFIXES = ["private_kernel_", "hiding_kernel"] as const

function isKernelFunction(functionName: string): boolean {
  return KERNEL_PREFIXES.some((prefix) => functionName.startsWith(prefix))
}

function splitWitgen(perFunction: ProvingTimings["perFunction"]): {
  userWitgen: number
  kernelWitgen: number
} {
  let userWitgen = 0
  let kernelWitgen = 0
  for (const fn of perFunction) {
    if (isKernelFunction(fn.functionName)) kernelWitgen += fn.time
    else userWitgen += fn.time
  }
  return { userWitgen, kernelWitgen }
}

export function extractProveTimings(
  timings: ProvingTimings | undefined,
): ProveTimingScalars | null {
  if (!timings || timings.proving === undefined) return null

  const { userWitgen, kernelWitgen } = splitWitgen(timings.perFunction)

  return {
    sync: timings.sync ?? 0,
    userWitgen,
    kernelWitgen,
    proving: timings.proving,
    total: timings.total,
    unaccounted: timings.unaccounted,
  }
}

export function formatProveTxPerfLine(parts: {
  preProveMs: number
  simulationMs: number
  proveTimings: ProvingTimings | undefined
  totalMs: number
}): string {
  const ms = (v: number): string => `${Math.round(v)}ms`
  const fields = [`pre_prove=${ms(parts.preProveMs)}`, `sim=${ms(parts.simulationMs)}`]
  const t = parts.proveTimings
  if (t) {
    const { userWitgen, kernelWitgen } = splitWitgen(t.perFunction)
    fields.push(
      `sync=${ms(t.sync ?? 0)}`,
      `user_witgen=${ms(userWitgen)}`,
      `kernel_witgen=${ms(kernelWitgen)}`,
      `proving=${t.proving === undefined ? "none" : ms(t.proving)}`,
      `pxe_total=${ms(t.total)}`,
    )
  } else {
    fields.push("prove_stats=none")
  }
  fields.push(`total=${ms(parts.totalMs)}`)
  return `[Perf][ProveTx] ${fields.join(" ")}`
}
