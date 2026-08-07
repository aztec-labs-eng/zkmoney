/**
 * Which credential-store failures are unavailability and which are not. The distinction is what lets
 * the gate answer 503 for an outage without ever telling a forged credential to try again, so both
 * halves are pinned here: a rejected query carries the type, a query that resolves with no rows does
 * not, and a method off the gate's read path carries nothing.
 */
import { describe, expect, it } from "vitest"
import type { Pool } from "pg"

import { PgAppAttestStore } from "../src/stores/PgAppAttestStore.js"
import { PgXSessionStore } from "../src/stores/PgXSessionStore.js"
import { CredentialStoreUnavailable } from "../src/stores/storeUnavailable.js"

const DOWN = new Error("timeout exceeded when trying to connect")

/** A pool whose every query rejects, standing in for an unreachable database. */
const unreachable = () => ({ query: async () => Promise.reject(DOWN) }) as unknown as Pool

/** A pool that answers, with no rows — an unknown key or an expired session. */
const empty = () => ({ query: async () => ({ rows: [], rowCount: 0 }) }) as unknown as Pool

describe("credential stores — a rejected query is unavailability", () => {
  it("carries the type out of the App-Attest reads the gate performs", async () => {
    const store = new PgAppAttestStore(unreachable())
    await expect(store.getByKeyId("k")).rejects.toBeInstanceOf(CredentialStoreUnavailable)
    await expect(store.advanceCounter("k", 1)).rejects.toBeInstanceOf(CredentialStoreUnavailable)
  })

  it("carries the type out of the X-session reads the gate performs", async () => {
    const store = new PgXSessionStore(unreachable())
    await expect(store.getSession("s")).rejects.toBeInstanceOf(CredentialStoreUnavailable)
    await expect(store.advanceCounter("s", 1)).rejects.toBeInstanceOf(CredentialStoreUnavailable)
  })

  it("keeps the original error, which is what an operator needs to debug the outage", async () => {
    const store = new PgAppAttestStore(unreachable())
    const err = await store.getByKeyId("k").catch((e: unknown) => e)
    expect(err).toBeInstanceOf(CredentialStoreUnavailable)
    expect((err as Error).cause).toBe(DOWN)
    // The message names the operation without embedding the pg text, which belongs in the log.
    expect((err as Error).message).toContain("app-attest key lookup")
  })
})

describe("credential stores — a resolved query is never unavailability", () => {
  it("reports an unknown App-Attest key as absent, and a failed CAS as false", async () => {
    const store = new PgAppAttestStore(empty())
    await expect(store.getByKeyId("k")).resolves.toBeUndefined()
    await expect(store.advanceCounter("k", 1)).resolves.toBe(false)
  })

  it("reports an unknown or expired session as absent, and a failed CAS as false", async () => {
    const store = new PgXSessionStore(empty())
    await expect(store.getSession("s")).resolves.toBeUndefined()
    await expect(store.advanceCounter("s", 1)).resolves.toBe(false)
  })
})

describe("credential stores — methods off the gate's read path", () => {
  it("let a rejection through raw, so the narrowing is deliberate rather than incidental", async () => {
    // register answers enrolment, which has no verification failure to be confused with; the same
    // holds for the handshake and session-mint methods.
    const attest = new PgAppAttestStore(unreachable())
    await expect(attest.register("k", "04ff")).rejects.toBe(DOWN)

    const sessions = new PgXSessionStore(unreachable())
    await expect(sessions.putHandshake("state", "verifier", 1)).rejects.toBe(DOWN)
  })
})
