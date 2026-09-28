import { randomUUID } from "node:crypto"
import type { RunConfig } from "./config.js"

export type CoordinatorHealth = {
  runKey: string
  block: number
  timestamp: number
  drift: number
}

export type SuiteFixture = {
  privateKey: string
  recipient: string
}

export class CoordinatorControlClient {
  lastHealth?: CoordinatorHealth

  constructor(private config: RunConfig, private signal: AbortSignal) {}

  private async request<T>(
    operation: string,
    suite = "runner",
    body: Record<string, unknown> = {},
    signal: AbortSignal = AbortSignal.any([
      this.signal,
      AbortSignal.timeout(operation === "health" ? 15_000 : 240_000),
    ]),
  ): Promise<T> {
    const response = await fetch(new URL(operation, this.config.coordinatorUrl), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-e2e-run": this.config.runKey,
        "x-e2e-control": this.config.controlKey,
      },
      body: JSON.stringify({ id: randomUUID(), suite, ...body }),
      signal,
    })
    const result = (await response.json()) as T & { error?: unknown }
    if (!response.ok) throw new Error(`${operation}: ${result.error}`)
    return result
  }

  async health() {
    this.lastHealth = await this.request<CoordinatorHealth>("health")
    return this.lastHealth
  }

  activate(suite: string) {
    return this.request<SuiteFixture>("activate", suite)
  }

  deactivate(suite: string) {
    return this.request<{ ok: true }>("deactivate", suite, {}, AbortSignal.timeout(20_000))
  }
}
