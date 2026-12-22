import type { BenchmarkFlow, BenchmarkSample, SimFunctionTiming } from "@obsidion/core/types"

export interface TeeLegContribution {
  flow: BenchmarkFlow
  enclave: number
  notesUsed?: number
}

export interface ProveLegContribution {
  flow: BenchmarkFlow
  sync: number
  simulation: number
  userWitgen: number
  kernelWitgen: number
  proving: number
  unaccounted: number
  incomplete: boolean
  simFunctions?: SimFunctionTiming[]
}

export type BenchmarkSampleSink = (sample: BenchmarkSample) => void

interface PartialEntry {
  tee?: TeeLegContribution
  prove?: ProveLegContribution
  createdAt: number
}

const MAX_PARTIALS = 32
const PARTIAL_TTL_MS = 5 * 60 * 1000

function finalize(tee: TeeLegContribution, prove: ProveLegContribution): BenchmarkSample {
  const total =
    prove.sync +
    prove.simulation +
    tee.enclave +
    prove.userWitgen +
    prove.kernelWitgen +
    prove.proving
  const sample: BenchmarkSample = {
    flow: prove.flow,
    phases: {
      sync: prove.sync,
      simulation: prove.simulation,
      enclave: tee.enclave,
      userWitgen: prove.userWitgen,
      kernelWitgen: prove.kernelWitgen,
      proving: prove.proving,
    },
    total,
    unaccounted: prove.unaccounted,
    cold: false,
    status: prove.incomplete ? "incomplete" : "ok",
  }
  if (prove.simFunctions !== undefined) sample.simFunctions = prove.simFunctions
  if (tee.notesUsed !== undefined) sample.notesUsed = tee.notesUsed
  return sample
}

function finalizeOrphan(entry: PartialEntry): BenchmarkSample {
  const { tee, prove } = entry
  const sample: BenchmarkSample = {
    flow: prove?.flow ?? tee?.flow ?? "send",
    phases: {
      sync: prove?.sync ?? 0,
      simulation: prove?.simulation ?? 0,
      enclave: tee?.enclave ?? 0,
      userWitgen: prove?.userWitgen ?? 0,
      kernelWitgen: prove?.kernelWitgen ?? 0,
      proving: prove?.proving ?? 0,
    },
    total: 0,
    unaccounted: 0,
    cold: false,
    status: "incomplete",
    note: `orphan: missing ${tee ? "prove" : "tee"} leg`,
  }
  if (prove?.simFunctions !== undefined) sample.simFunctions = prove.simFunctions
  if (tee?.notesUsed !== undefined) sample.notesUsed = tee.notesUsed
  return sample
}

class BenchmarkRegistry {
  private readonly partials = new Map<string, PartialEntry>()
  private sink: BenchmarkSampleSink | undefined

  setSampleSink(sink: BenchmarkSampleSink | undefined): void {
    this.sink = sink
  }

  contributeTee(operationId: string, data: TeeLegContribution): void {
    this.merge(operationId, (e) => {
      e.tee = data
    })
  }

  contributeProve(operationId: string, data: ProveLegContribution): void {
    this.merge(operationId, (e) => {
      e.prove = data
    })
  }

  private merge(operationId: string, apply: (e: PartialEntry) => void): void {
    try {
      this.evictStale()
      const entry = this.partials.get(operationId) ?? { createdAt: Date.now() }
      apply(entry)
      this.partials.set(operationId, entry)
      if (entry.tee && entry.prove) {
        this.partials.delete(operationId)
        this.emit(finalize(entry.tee, entry.prove))
      } else {
        this.enforceCap()
      }
    } catch {}
  }

  abandon(operationId: string): void {
    try {
      const entry = this.partials.get(operationId)
      if (!entry) return
      this.partials.delete(operationId)
      if (entry.tee || entry.prove) this.emit(finalizeOrphan(entry))
    } catch {}
  }

  private emit(sample: BenchmarkSample): void {
    try {
      this.sink?.(sample)
    } catch {}
  }

  private evictStale(): void {
    const now = Date.now()
    for (const [id, entry] of this.partials) {
      if (now - entry.createdAt > PARTIAL_TTL_MS) {
        this.partials.delete(id)
        this.emit(finalizeOrphan(entry))
      }
    }
  }

  private enforceCap(): void {
    while (this.partials.size > MAX_PARTIALS) {
      const oldest = this.partials.keys().next().value
      if (oldest === undefined) break
      const entry = this.partials.get(oldest)
      this.partials.delete(oldest)
      if (entry) this.emit(finalizeOrphan(entry))
    }
  }
}

export const benchmarkRegistry = new BenchmarkRegistry()
