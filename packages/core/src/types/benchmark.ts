import type { OriginalFlowKind } from "./proving.js"

export type BenchmarkFlow = OriginalFlowKind

export type BenchmarkSampleStatus = "ok" | "incomplete" | "failed"

export interface PhaseDurations {
  sync: number
  simulation: number
  enclave: number
  userWitgen: number
  kernelWitgen: number
  proving: number
}

export interface SimFunctionTiming {
  name: string
  witgenMs: number
  oracleMs: number
}

export interface BenchmarkSample {
  flow: BenchmarkFlow
  phases: PhaseDurations
  total: number
  unaccounted: number
  cold: boolean
  status: BenchmarkSampleStatus
  note?: string
  simFunctions?: SimFunctionTiming[]
  notesUsed?: number
}
