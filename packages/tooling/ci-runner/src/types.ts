import type { Store } from "./store.ts"

export type Script = "build" | "test" | "typecheck"
export interface Task {
  package: string
  path?: string
  script: Script
  command: string
}
export interface Plan {
  version: number
  tasks: Record<Script, Task[]>
  capabilities: Record<string, boolean>
  outsideWorkspaceFiles?: string[]
  [key: string]: unknown
}
export interface Project {
  name: string
  path: string
  root?: string
  manifest: {
    name?: string
    scripts?: Record<string, string>
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
    optionalDependencies?: Record<string, string>
    peerDependencies?: Record<string, string>
  }
}
export interface Context {
  runtime: string
  environment: string
  mutableProfile: boolean
}
export interface Evidence {
  commit?: string | null
  run?: string | null
  attempt?: string | null
}
export interface Receipt {
  version: 1
  status: "passed"
  id: string
  key: string
  completedAt: number
  artifact: string | null
  evidence: Evidence
  executionId: string
}
export interface Unit {
  id: string
  package: string
  script: Script | null
  command: string | null
  capability?: string
  outputs: string[] | null
  key: string
  cacheable: boolean
  reason: string | null
  hit?: boolean
  wouldHit?: boolean
  receipt?: Receipt
}
export interface FingerprintOptions {
  root: string
  projects: Project[]
  capabilityOwners: Record<string, string>
  context?: Context
  outputsByPackage?: Record<string, string[]>
  generatedInputs?: string[]
  globalInputs?: string[]
}
export interface Options extends FingerprintOptions {
  store?: Store
  publishStore?: Store
  fresh?: boolean
  observe?: boolean
  now?: number
  evidence?: Evidence
  executionId?: string
  resultsOnly?: boolean
}
export interface Envelope {
  version: 1
  plan: Plan
  executionPlan: Plan
  units: Unit[]
  context: Context | null
  fresh: boolean
  observe: boolean
  executionId: string
}
