// @vitest-environment node
/**
 * A relay deployment's sweep runs as soon as it is published, so one of the account's own addresses
 * owes its broadcast when a pass sees funds a sweep can move, not when it is derived.
 */
import { describe, expect, it } from "vitest"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { SipaBroadcast } from "../../../src/engine/deposits/sipaDeposits"
import { FEE, pipelineWorld, salt, TUPLE } from "./world"

const RELAY = { ...TUPLE, relay: {} } as OxideEnvTuple
const SLOT = { day: 20_000, nonce: 7 }
const PAID = 25n * 10n ** 18n

const job = (over: Partial<SipaBroadcast>): SipaBroadcast => ({
  kind: "deposit",
  source: { type: "slot" },
  state: "queued",
  createdAt: 1,
  failures: 0,
  ...over,
})

describe("a relay deployment's own addresses", () => {
  it("owe no broadcast while unfunded, and a funded one once paid", async () => {
    const w = await pipelineWorld()
    const sipa = await w.derive(salt(1))
    await w.saved(sipa, { slot: SLOT })

    const idle = await w.scan({ tuple: RELAY })
    expect(idle.republished).toBe(0)
    expect((await w.get(sipa.address))!.broadcast).toBeUndefined()

    w.pay(sipa.address, PAID)
    w.l1.head += 1n
    const paid = await w.scan({ tuple: RELAY })

    expect(paid.republished).toBe(1)
    const owed = (await w.get(sipa.address))!.broadcast!
    expect(owed).toMatchObject({ kind: "deposit", source: { type: "slot" }, state: "queued" })
    expect(owed.fundedAt).toBeDefined()

    // A later pass over the same funds owes nothing more.
    w.l1.head += 1n
    expect((await w.scan({ tuple: RELAY })).republished).toBe(0)
  })

  it("owe nothing for funds no sweep moves", async () => {
    const w = await pipelineWorld()
    const sipa = await w.derive(salt(1))
    await w.saved(sipa, { slot: SLOT })
    w.pay(sipa.address, FEE)

    await w.scan({ tuple: RELAY })

    expect(await w.get(sipa.address)).toMatchObject({ phase: "recoverable" })
    expect((await w.get(sipa.address))!.broadcast).toBeUndefined()
  })

  it("owe nothing on funding where the relayer holds the sweep for funds", async () => {
    const w = await pipelineWorld()
    const sipa = await w.derive(salt(1))
    await w.saved(sipa, { slot: SLOT })
    w.pay(sipa.address, PAID)

    const result = await w.scan()

    expect(result.republished).toBe(0)
    expect((await w.get(sipa.address))!.broadcast).toBeUndefined()
  })

  it("publish again a broadcast that landed before the funds came", async () => {
    const w = await pipelineWorld()
    const sipa = await w.derive(salt(1))
    await w.saved(sipa, { slot: SLOT, broadcast: job({ state: "landed" }) })
    w.pay(sipa.address, PAID)

    const result = await w.scan({ tuple: RELAY })

    expect(result.republished).toBe(1)
    const reopened = (await w.get(sipa.address))!.broadcast!
    expect(reopened.state).toBe("queued")
    expect(reopened.fundedAt).toBeDefined()
    expect(reopened.republishSince).toBeDefined()

    // Landed again with the funds seen: the next pass leaves it to the relayer.
    await w.store.apply(sipa.address, { type: "broadcastLanded" })
    w.l1.head += 1n
    expect((await w.scan({ tuple: RELAY })).republished).toBe(0)
  })

  it("mark a queued broadcast of an older build funded, lifting its wait", async () => {
    const w = await pipelineWorld()
    const sipa = await w.derive(salt(1))
    await w.saved(sipa, {
      slot: SLOT,
      broadcast: job({ wait: "funds", retryAt: Date.now() + 1e9 }),
    })
    w.pay(sipa.address, PAID)

    await w.scan({ tuple: RELAY })

    const funded = (await w.get(sipa.address))!.broadcast!
    expect(funded.fundedAt).toBeDefined()
    expect(funded.wait).toBeUndefined()
    expect(funded.retryAt).toBeUndefined()
  })
})
