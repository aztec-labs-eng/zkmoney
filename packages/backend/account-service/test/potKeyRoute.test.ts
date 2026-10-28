/**
 * The pot-key directory stores a record only when its bootstrap key signed it for this chain, and
 * serves it back by bootstrap. The pot key's own proof is the reader's to check, not the service's.
 */
import express from "express"
import { describe, expect, it } from "vitest"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { potKeyPreimage } from "@obsidion/core/constants"

import { freezeGate } from "../src/gating/freeze.js"
import { createPotKeyRouter, MemoryPotKeyStore, type PotKeyRecord } from "../src/potKeys/router.js"
import { disabledLimiters } from "./harness/limiters.js"
import { withServer } from "./harness/withServer.js"

const CHAIN = 31337
const PUBKEY = `0x${"12".repeat(64)}`
const KEY_SIGNATURE = `0x${"34".repeat(64)}`

async function recordFor(
  key = generatePrivateKey(),
  over: Partial<PotKeyRecord> = {},
): Promise<PotKeyRecord> {
  const account = privateKeyToAccount(key)
  const chainId = over.chainId ?? CHAIN
  const pubkey = over.pubkey ?? PUBKEY
  return {
    bootstrap: account.address.toLowerCase(),
    chainId,
    pubkey,
    signature: await account.signMessage({ message: potKeyPreimage(chainId, pubkey) }),
    keySignature: KEY_SIGNATURE,
    ...over,
  }
}

function app(store = new MemoryPotKeyStore(), frozen = false) {
  const a = express()
  a.use(express.json())
  a.use(freezeGate(frozen))
  a.use("/domain", createPotKeyRouter(store, BigInt(CHAIN), disabledLimiters()))
  return a
}

const post = (base: string, body: unknown) =>
  fetch(`${base}/domain/pot-key`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })

describe("pot-key directory", () => {
  it("stores a self-signed record and serves it by bootstrap", async () => {
    const record = await recordFor()
    await withServer(app(), async (base) => {
      const res = await post(base, record)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ ok: true })
      const got = await fetch(
        `${base}/domain/pot-key/${record.bootstrap.toUpperCase().replace("0X", "0x")}`,
      )
      expect(got.status).toBe(200)
      expect(await got.json()).toEqual(record)
    })
  })

  it("refuses a record its bootstrap did not sign", async () => {
    const victim = await recordFor()
    const forged = { ...(await recordFor()), bootstrap: victim.bootstrap }
    const store = new MemoryPotKeyStore()
    await withServer(app(store), async (base) => {
      expect((await post(base, forged)).status).toBe(401)
      expect((await post(base, { ...victim, pubkey: `0x${"56".repeat(64)}` })).status).toBe(401)
    })
    expect(await store.get(victim.bootstrap)).toBeNull()
  })

  it("refuses another chain and malformed bodies", async () => {
    const otherChain = await recordFor(undefined, { chainId: 1 })
    const ok = await recordFor()
    await withServer(app(), async (base) => {
      expect((await post(base, otherChain)).status).toBe(400)
      expect((await post(base, { ...ok, bootstrap: ok.bootstrap.toUpperCase() })).status).toBe(400)
      expect((await post(base, { ...ok, pubkey: "0x12" })).status).toBe(400)
      expect((await post(base, { ...ok, extra: 1 })).status).toBe(400)
      expect((await post(base, { ...ok, chainId: String(CHAIN) })).status).toBe(400)
      expect((await fetch(`${base}/domain/pot-key/0xshort`)).status).toBe(400)
    })
  })

  it("takes the same record again", async () => {
    const record = await recordFor()
    const store = new MemoryPotKeyStore()
    await withServer(app(store), async (base) => {
      expect((await post(base, record)).status).toBe(200)
      expect((await post(base, record)).status).toBe(200)
    })
    expect(await store.get(record.bootstrap)).toEqual(record)
  })

  it("answers 404 for a bootstrap with nothing published", async () => {
    await withServer(app(), async (base) => {
      const res = await fetch(`${base}/domain/pot-key/0x${"ab".repeat(20)}`)
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ error: "not_found" })
    })
  })

  it("stops publishing while frozen and keeps serving", async () => {
    const record = await recordFor()
    const store = new MemoryPotKeyStore()
    await store.put(record)
    await withServer(app(store, true), async (base) => {
      expect((await post(base, await recordFor())).status).toBe(503)
      expect((await fetch(`${base}/domain/pot-key/${record.bootstrap}`)).status).toBe(200)
    })
  })
})
