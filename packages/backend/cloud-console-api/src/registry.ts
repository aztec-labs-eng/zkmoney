import pg from "pg"
import { checkServerIdentity } from "node:tls"
import type { PoolConfig } from "pg"
import type { CloudConsoleEnvironment, CloudConsoleSourceDescriptor } from "@obsidion/core/types"
import { ErrorReportsSource, errorReportsDescriptor } from "./sources/errorReports.js"
import { ConsoleError, type SourceAdapter } from "./sources/types.js"

export interface EnvironmentConfig {
  readonly id: string
  readonly label: string
  readonly enabled: boolean
  readonly reportEnvironment: "staging" | "production"
  readonly region: string
  readonly parameter: string
  readonly roleArn?: string
}
export interface DatabaseSecret {
  readonly version: string
  readonly connectionString: string
  readonly ca: string
}
export interface SecretProvider {
  read(config: EnvironmentConfig): Promise<DatabaseSecret>
}
export interface Registry {
  environments(): Promise<CloudConsoleEnvironment[]>
  sources(environment: string): readonly CloudConsoleSourceDescriptor[]
  use<T>(
    environment: string,
    source: string,
    operation: (adapter: SourceAdapter) => Promise<T>,
  ): Promise<T>
}
export type Observation = {
  event: "pool"
  environment: string
  availability: "ready" | "unavailable"
  total: number
  idle: number
  waiting: number
}

export function parseRegistry(value: string): readonly EnvironmentConfig[] {
  const parsed: unknown = JSON.parse(value)
  if (!Array.isArray(parsed) || parsed.length > 20) throw new Error("Invalid console registry")
  const ids = new Set<string>()
  return Object.freeze(
    parsed.map((entry) => {
      if (
        !entry ||
        typeof entry !== "object" ||
        Object.keys(entry).some(
          (key) =>
            ![
              "id",
              "label",
              "enabled",
              "reportEnvironment",
              "region",
              "parameter",
              "roleArn",
            ].includes(key),
        ) ||
        typeof entry.id !== "string" ||
        !/^[a-z][a-z0-9-]{0,47}$/.test(entry.id) ||
        ids.has(entry.id) ||
        typeof entry.label !== "string" ||
        !entry.label ||
        entry.label.length > 80 ||
        typeof entry.enabled !== "boolean" ||
        !["staging", "production"].includes(entry.reportEnvironment) ||
        typeof entry.region !== "string" ||
        !/^[a-z]{2}(?:-gov)?-[a-z]+-\d$/.test(entry.region) ||
        typeof entry.parameter !== "string" ||
        !/^\/[\w/-]+$/.test(entry.parameter) ||
        (entry.roleArn !== undefined &&
          !/^arn:aws:iam::\d{12}:role\/[\w/+=,.@-]+$/.test(entry.roleArn))
      )
        throw new Error("Invalid console registry entry")
      ids.add(entry.id)
      return Object.freeze({ ...entry }) as EnvironmentConfig
    }),
  )
}

export function verifiedPoolConfig(secret: DatabaseSecret): PoolConfig {
  const url = new URL(secret.connectionString)
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !url.hostname ||
    !url.username ||
    !url.password ||
    [...url.searchParams.keys()].length > 0 ||
    !secret.ca.includes("-----BEGIN CERTIFICATE-----")
  )
    throw new Error("Invalid console database credential")
  return {
    connectionString: url.toString(),
    ssl: {
      rejectUnauthorized: true,
      ca: secret.ca,
      checkServerIdentity: (_host, certificate) => checkServerIdentity(url.hostname, certificate),
    },
    max: 3,
    connectionTimeoutMillis: 3000,
    idleTimeoutMillis: 30_000,
    statement_timeout: 3000,
    query_timeout: 4000,
    application_name: "cloud-console",
    options: "-c default_transaction_read_only=on",
  }
}

type Generation = { pool: pg.Pool; version: string; users: number; retired: boolean }
type State = {
  generation?: Generation
  refreshing?: Promise<Generation>
  checkedAt: number
  available: boolean
}
export class EnvironmentRegistry implements Registry {
  private readonly configs: readonly EnvironmentConfig[]
  private readonly states = new Map<string, State>()
  constructor(
    configs: readonly EnvironmentConfig[],
    private readonly secrets: SecretProvider,
    private readonly cursorKey: Buffer,
    private readonly observe: (event: Observation) => void = () => {},
    private readonly createPool: (config: PoolConfig) => pg.Pool = (config) => new pg.Pool(config),
    private readonly refreshMs = 60_000,
  ) {
    this.configs = parseRegistry(JSON.stringify(configs))
    for (const config of this.configs)
      this.states.set(config.id, { checkedAt: 0, available: false })
  }
  private resolve(id: string): EnvironmentConfig {
    const config = this.configs.find((entry) => entry.id === id)
    if (!config) throw new ConsoleError("not_found", 404)
    if (!config.enabled) throw new ConsoleError("forbidden", 403)
    return config
  }
  sources(id: string): readonly CloudConsoleSourceDescriptor[] {
    this.resolve(id)
    return [structuredClone(errorReportsDescriptor)]
  }
  private retire(generation: Generation) {
    generation.retired = true
    if (generation.users === 0) void generation.pool.end().catch(() => {})
  }
  private async readSecret(config: EnvironmentConfig): Promise<DatabaseSecret> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        this.secrets.read(config),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new ConsoleError("unavailable", 503)), 5000)
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  private async current(config: EnvironmentConfig): Promise<Generation> {
    const state = this.states.get(config.id)!
    if (state.refreshing) return state.refreshing
    if (state.generation && Date.now() - state.checkedAt < this.refreshMs) return state.generation
    state.refreshing = (async () => {
      try {
        const secret = await this.readSecret(config)
        if (state.generation?.version !== secret.version) {
          const pool = this.createPool(verifiedPoolConfig(secret))
          pool.on("error", () => {
            if (state.generation?.pool !== pool) return
            state.available = false
            this.measure(config, state)
          })
          const next = { pool, version: secret.version, users: 0, retired: false }
          if (state.generation) this.retire(state.generation)
          state.generation = next
        }
        state.checkedAt = Date.now()
        return state.generation!
      } catch {
        state.available = false
        if (state.generation) this.retire(state.generation)
        state.generation = undefined
        this.measure(config, state)
        throw new ConsoleError("unavailable", 503)
      }
    })().finally(() => {
      state.refreshing = undefined
    })
    return state.refreshing
  }
  private measure(config: EnvironmentConfig, state: State) {
    const pool = state.generation?.pool
    this.observe({
      event: "pool",
      environment: config.id,
      availability: state.available ? "ready" : "unavailable",
      total: pool?.totalCount ?? 0,
      idle: pool?.idleCount ?? 0,
      waiting: pool?.waitingCount ?? 0,
    })
  }
  async use<T>(
    environment: string,
    source: string,
    operation: (adapter: SourceAdapter) => Promise<T>,
  ): Promise<T> {
    const config = this.resolve(environment)
    if (source !== errorReportsDescriptor.id) throw new ConsoleError("not_found", 404)
    const generation = await this.current(config)
    generation.users++
    const state = this.states.get(config.id)!
    try {
      const result = await operation(
        new ErrorReportsSource(
          config.id,
          generation.pool,
          this.cursorKey,
          config.reportEnvironment,
        ),
      )
      if (state.generation === generation) state.available = true
      return result
    } catch (error) {
      if (error instanceof ConsoleError) throw error
      if (state.generation === generation) state.available = false
      throw new ConsoleError(
        (error as { code?: string }).code === "57014" ? "query_timeout" : "unavailable",
        503,
      )
    } finally {
      generation.users--
      if (generation.retired && generation.users === 0) void generation.pool.end().catch(() => {})
      this.measure(config, state)
    }
  }
  async environments(): Promise<CloudConsoleEnvironment[]> {
    return Promise.all(
      this.configs.map(async (config) => {
        if (!config.enabled)
          return {
            id: config.id,
            label: config.label,
            availability: "disabled" as const,
            sources: [],
          }
        const state = this.states.get(config.id)!
        try {
          const generation = await this.current(config)
          generation.users++
          try {
            await generation.pool.query("SELECT 1")
            state.available = true
          } finally {
            generation.users--
            if (generation.retired && generation.users === 0)
              void generation.pool.end().catch(() => {})
          }
        } catch {
          state.available = false
        }
        this.measure(config, state)
        return {
          id: config.id,
          label: config.label,
          availability: state.available ? ("ready" as const) : ("unavailable" as const),
          sources: [structuredClone(errorReportsDescriptor)],
        }
      }),
    )
  }
  async close(): Promise<void> {
    await Promise.all(
      [...this.states.values()].map(async (state) => {
        await state.refreshing?.catch(() => {})
        if (state.generation) await state.generation.pool.end()
      }),
    )
  }
}
