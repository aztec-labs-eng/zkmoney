export type Profiled<F> = F & { __profiled?: true }

export type Category =
  | "wallet"
  | "pxe"
  | "sim"
  | "oracle"
  | "store"
  | "node"
  | "rpc"
  | "wasm"
  | "tee"

export interface ProfileRecord {
  id: string
  parentId: string | null
  name: string
  category: Category
  start: number
  duration: number
  detail?: string
  error?: boolean
}

export interface ProfileReport {
  name: string
  startedAt: number
  durationMs: number
  records: ProfileRecord[]
  env: ProfileEnv
}

export interface ProfileEnv {
  network: string
  nodeUrl: string
  appVersion: string
  origin: string
  userAgent: string
  zoneTracking: boolean
  proverEnabled: boolean
  hardwareConcurrency: number
}
