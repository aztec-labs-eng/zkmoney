/**
 * The config profile this run boots against, re-served on loopback.
 *
 * The profile the config service publishes is what the service's depositor and the payer's wallet
 * both read, and a run takes it as it finds it. One thing about the published sandbox document
 * stops a fresh boot and has nothing to do with the payment: it carries an `expiresAt` a day after
 * publication, so a profile nobody republished refuses every boot after it lapses.
 *
 * `classes` are entries the document does not state and the caller has already held against the
 * chain. Nothing here decides that a class exists — a class id invented here would satisfy
 * `assertEscrowClass` while naming a contract no chain has ever published, which is the one failure
 * this whole path exists to make impossible.
 *
 * Every change is reported, and the run prints them beside its result.
 */

import type { AddressInfo } from "node:net"

import express from "express"

export interface ServedProfile {
  url: string
  /** What was changed, and why. Carried into the run's report verbatim. */
  patches: string[]
  close(): Promise<void>
}

export interface ServeProfileOptions {
  /** The published document, which is read and never written. */
  upstream: string
  /** Class ids the document omits, by profile key, each already confirmed published on chain. */
  classes: Record<string, string>
  /** How long the re-served document is good for. */
  ttlMs?: number
}

export async function serveProfile(options: ServeProfileOptions): Promise<ServedProfile> {
  const response = await fetch(options.upstream, { headers: { accept: "application/json" } })
  if (!response.ok) {
    throw new Error(`profile fetch returned ${response.status} for ${options.upstream}`)
  }
  const profile = (await response.json()) as {
    publishedAt: string
    expiresAt?: string
    current: string
    versions: Record<string, { contracts: Record<string, unknown> }>
  }
  const patches: string[] = []

  const now = Date.now()
  const ttl = options.ttlMs ?? 6 * 60 * 60_000
  if (profile.expiresAt && Date.parse(profile.expiresAt) <= now) {
    const lapsed = profile.expiresAt
    profile.expiresAt = new Date(now + ttl).toISOString()
    patches.push(
      `expiresAt ${lapsed} had lapsed, so the run re-stamped it ${profile.expiresAt}; every other ` +
        "byte is what the config service serves",
    )
  }

  const version = profile.versions[profile.current]
  if (!version) throw new Error(`profile names no version ${profile.current}`)

  for (const [key, classId] of Object.entries(options.classes)) {
    if (version.contracts[key]) continue
    version.contracts[key] = { classId }
    patches.push(`the published profile states no ${key}; the run added its published class ${classId}`)
  }

  const app = express()
  app.get("/profiles/sandbox.json", (_req, res) => res.json(profile))
  const server = app.listen(0)
  await new Promise((r) => server.once("listening", r))
  const port = (server.address() as AddressInfo).port

  return {
    url: `http://127.0.0.1:${port}/profiles/sandbox.json`,
    patches,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}
