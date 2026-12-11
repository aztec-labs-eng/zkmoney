/**
 * The past-user paylink store, its import command and GET /domain/eligibility/links, over the
 * throwaway Postgres.
 */
import { execFile } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import express from "express"
import { afterAll, beforeEach, describe, expect, it } from "vitest"

import { createPool } from "../../src/db/pool.js"
import { createPastUserLinksRouter } from "../../src/eligibility/links.js"
import {
  deletePastUserLinks,
  PgPastUserLinkStore,
} from "../../src/eligibility/PgPastUserLinkStore.js"
import { disabledLimiters } from "../harness/limiters.js"
import { withServer } from "../harness/withServer.js"

const pool = createPool()
const key = randomBytes(32)
const store = new PgPastUserLinkStore(pool, key)
const address = (i: number) => `0x${i.toString(16).padStart(40, "0")}` as const
const link = (i: number) => `https://zk.money/p#secret-${i}-${"x".repeat(40)}`

beforeEach(async () => {
  await pool.query("TRUNCATE past_user_links")
})

afterAll(async () => {
  await pool.query("TRUNCATE past_user_links")
  await pool.end()
})

describe("PgPastUserLinkStore", () => {
  it("stores each link once and encrypted, so a re-import adds nothing", async () => {
    expect(await store.importLinks([link(1), link(2), link(1)])).toBe(2)
    // One fragment is one link, whatever host the URL names.
    const moved = link(1).replace("zk.money", "wallet.zk.money")
    expect(await store.importLinks([moved, link(2), link(3)])).toBe(1)
    expect(await store.counts()).toEqual({ remaining: 3, total: 3 })

    const { rows } = await pool.query<Record<string, Buffer>>("SELECT * FROM past_user_links")
    for (const row of rows) {
      const stored = Buffer.concat(Object.values(row).filter((v) => Buffer.isBuffer(v)))
      expect(stored.includes("secret-")).toBe(false)
    }
    expect(new Set(rows.map((r) => r.iv!.toString("hex"))).size).toBe(3)
  })

  it("gives each address one link, the same one on a repeat, until none is free", async () => {
    await store.importLinks([link(1), link(2)])
    const first = await store.assign(address(1))
    expect(await store.assign(address(1))).toBe(first)
    const second = await store.assign(address(2))
    expect([first, second].sort()).toEqual([link(1), link(2)])
    expect(await store.assign(address(3))).toBeUndefined()
    expect(await store.counts()).toEqual({ remaining: 0, total: 2 })
  })

  it("takes one link for concurrent calls with the same address", async () => {
    await store.importLinks([link(1), link(2), link(3)])
    const links = await Promise.all(Array.from({ length: 5 }, () => store.assign(address(7))))
    expect(new Set(links).size).toBe(1)
    expect(await store.counts()).toEqual({ remaining: 2, total: 3 })
  })

  it("never gives one link to two addresses that ask at once", async () => {
    await store.importLinks([link(1), link(2), link(3)])
    const links = await Promise.all(
      Array.from({ length: 8 }, (_, i) => store.assign(address(i + 1))),
    )
    const given = links.filter((l) => l !== undefined)
    expect(given).toHaveLength(3)
    expect(new Set(given).size).toBe(3)
    expect(await store.counts()).toEqual({ remaining: 0, total: 3 })
  })

  it("deletes every link, assigned or free", async () => {
    await store.importLinks([link(1), link(2)])
    await store.assign(address(1))
    expect(await deletePastUserLinks(pool)).toBe(2)
    expect(await store.counts()).toEqual({ remaining: 0, total: 0 })
  })
})

describe("db:import:past-user-links", () => {
  const dir = mkdtempSync(join(tmpdir(), "past-user-links-"))
  afterAll(() => rmSync(dir, { recursive: true }))

  const run = async (lines: string[]) => {
    const file = join(dir, `${randomBytes(4).toString("hex")}.txt`)
    writeFileSync(file, lines.join("\n"))
    const packageDir = resolve(__dirname, "../..")
    try {
      const { stdout, stderr } = await promisify(execFile)(
        resolve(packageDir, "node_modules/.bin/tsx"),
        ["src/db/importPastUserLinks.ts", "--file", file],
        {
          cwd: packageDir,
          env: { ...process.env, ACCOUNT_PAST_USER_LINK_KEY: key.toString("hex") },
        },
      )
      return { ok: true, output: stdout + stderr }
    } catch (err) {
      const { stdout, stderr } = err as { stdout: string; stderr: string }
      return { ok: false, output: stdout + stderr }
    }
  }

  it("counts the new links and prints none of them", async () => {
    expect(await run([link(1), "", link(2)])).toEqual({
      ok: true,
      output: "imported 2 new of 2 links\n",
    })
    expect((await run([link(1), link(2), link(3)])).output).toBe("imported 1 new of 3 links\n")
    expect(await new PgPastUserLinkStore(pool, key).assign(address(1))).toMatch(
      /^https:\/\/zk\.money\/p#/,
    )
  }, 30_000)

  const short = Buffer.from([1, ...new Uint8Array(16).fill(7)]).toString("base64url")
  it.each([
    ["a line that is not a URL", "not-a-url-secret-x", "expected a paylink URL", "secret"],
    ["a short link", `https://zk.money/p#${short}`, "expected a full paylink URL", short],
  ])(
    "refuses %s by its number, without echoing it",
    async (_, line, message, secret) => {
      const result = await run([link(1), line])
      expect(result.ok).toBe(false)
      expect(result.output).toContain(`:2: ${message}`)
      expect(result.output).not.toContain(secret)
      expect(await store.counts()).toEqual({ remaining: 0, total: 0 })
    },
    30_000,
  )
})

describe("GET /domain/eligibility/links", () => {
  const app = (linkStore: PgPastUserLinkStore | undefined) =>
    express().use("/domain", createPastUserLinksRouter(disabledLimiters().pastUserLinks, linkStore))

  it("serves how many links are left, never a link, cacheable for 30 s", async () => {
    await store.importLinks([link(1), link(2), link(3)])
    await store.assign(address(1))
    await withServer(app(store), async (base) => {
      const res = await fetch(`${base}/domain/eligibility/links`)
      expect(res.status).toBe(200)
      expect(res.headers.get("cache-control")).toBe("public, max-age=30")
      expect(await res.json()).toEqual({ remaining: 2, total: 3 })
    })
  })

  it("answers 503 without the link key", async () => {
    await withServer(app(undefined), async (base) => {
      const res = await fetch(`${base}/domain/eligibility/links`)
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual({ error: "past_user_links_unavailable" })
    })
  })
})
