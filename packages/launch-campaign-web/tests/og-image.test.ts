import { mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { OG_IMAGE_HEIGHT, OG_IMAGE_WIDTH, ogImageKey } from "../lib/invite/constants"
import type { OgImageEnv } from "../src/api/env"
import { ogCardSvg, renderOgCard } from "../src/api/og-card"
import { createOgImageService, type OgObjectStore } from "../src/api/og-image"

const OG_ENV: OgImageEnv = {
  bucket: undefined,
  region: undefined,
  accessKeyId: undefined,
  secretAccessKey: undefined,
  publicBaseUrl: undefined,
  localDir: undefined,
}

function memoryStore(): OgObjectStore & {
  objects: Map<string, Uint8Array>
  created: Map<string, number>
} {
  const objects = new Map<string, Uint8Array>()
  const created = new Map<string, number>()
  return {
    objects,
    created,
    exists: async (key) => objects.has(key),
    put: async (key, body) => {
      objects.set(key, body)
      created.set(key, Date.now())
    },
    putIfAbsent: async (key, body) => {
      if (objects.has(key)) return false
      objects.set(key, body)
      created.set(key, Date.now())
      return true
    },
    modifiedAt: async (key) =>
      objects.has(key) ? new Date(created.get(key) ?? Date.now()) : null,
    remove: async (key) => {
      objects.delete(key)
      created.delete(key)
    },
    publicUrl: (key) => `https://cards.example/${key}`,
  }
}

// A render resamples the full photo in wasm: well under a second warm, more on the first call.
const RENDER_TIMEOUT_MS = 30_000

/** PNG magic + IHDR size. */
function pngSize(png: Uint8Array): { width: number; height: number } {
  expect([...png.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const view = new DataView(png.buffer, png.byteOffset)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

/** The pill's box in the card's 414px layout units. */
function pillBox(svg: string): { x: number; width: number } {
  const match = svg.match(/<clipPath id="pill"><rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/)
  expect(match).not.toBeNull()
  return { x: Number(match![1]), width: Number(match![2]) }
}

describe("renderOgCard", { timeout: RENDER_TIMEOUT_MS }, () => {
  it("renders a deterministic 1200x630 PNG per handle", async () => {
    const png = await renderOgCard("goosetavo")
    expect(pngSize(png)).toEqual({ width: OG_IMAGE_WIDTH, height: OG_IMAGE_HEIGHT })
    expect(await renderOgCard("goosetavo")).toEqual(png)
    expect(await renderOgCard("honkthegoose")).not.toEqual(png)
  })

  it("keeps short tags at the campaign size and fits a 30-character tag inside the card", async () => {
    const short = pillBox(await ogCardSvg("abc"))
    const long = pillBox(await ogCardSvg("m".repeat(30)))
    // 18px text with 28px side padding, as on the campaign card.
    expect(short.width).toBeGreaterThan(150)
    expect(short.width).toBeLessThan(200)
    expect(long.x).toBeGreaterThanOrEqual(20)
    expect(long.x + long.width).toBeLessThanOrEqual(414 - 20 + 1e-9)
  })
})

describe("createOgImageService", () => {
  it("is disabled until a store is configured", () => {
    expect(createOgImageService(OG_ENV)).toBeNull()
    expect(createOgImageService({ ...OG_ENV, bucket: "b", region: "r" })).not.toBeNull()
  })

  it("renders the card by default", { timeout: RENDER_TIMEOUT_MS }, async () => {
    const dir = await mkdtemp(join(tmpdir(), "og-render-"))
    const service = createOgImageService({ ...OG_ENV, localDir: dir })!
    const key = (await service.ensure("goosetavo"))!
    expect(key).toBe("og/v2/goosetavo.png")
    expect(pngSize(new Uint8Array(await readFile(join(dir, key))))).toEqual({
      width: OG_IMAGE_WIDTH,
      height: OG_IMAGE_HEIGHT,
    })
  })

  it("stores on local disk when localDir is set (the dev stand-in for S3)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "og-store-"))
    const generate = vi.fn(async () => new Uint8Array([9, 9, 9]))
    const service = createOgImageService({ ...OG_ENV, localDir: dir }, { generate })!
    expect(service).not.toBeNull()

    const key = (await service.ensure("goosetavo"))!
    expect(key).not.toBeNull()
    expect(new Uint8Array(await readFile(join(dir, key)))).toEqual(new Uint8Array([9, 9, 9]))
    expect(service.publicUrl(key)).toBe(`/api/og-images/${key}`)

    // The stored file counts as existing; no regeneration.
    await service.ensure("goosetavo")
    expect(generate).toHaveBeenCalledTimes(1)
  })

  it("collapses concurrent ensures of one handle into a single generation", async () => {
    const store = memoryStore()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const generate = vi.fn(async () => {
      await gate
      return new Uint8Array([7])
    })
    const service = createOgImageService(OG_ENV, { store, generate })!

    const [a, b] = [service.ensure("goosetavo"), service.ensure("goosetavo")]
    release()
    expect(await a).toBe(await b)
    expect(generate).toHaveBeenCalledTimes(1)

    // A later ensure hits the stored card, not the in-flight map.
    await service.ensure("goosetavo")
    expect(generate).toHaveBeenCalledTimes(1)
  })

  it("the generation lease stops a second instance from paying for the same card", async () => {
    const store = memoryStore()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const generateA = vi.fn(async () => {
      await gate
      return new Uint8Array([1])
    })
    const generateB = vi.fn(async () => new Uint8Array([2]))
    // Two services over one store = two Lambda instances sharing the S3 bucket.
    const a = createOgImageService(OG_ENV, { store, generate: generateA })!
    const b = createOgImageService(OG_ENV, { store, generate: generateB })!

    const aTask = a.ensure("goosetavo")
    await vi.waitFor(() => expect(store.objects.has("og/v2/goosetavo.png.lock")).toBe(true))

    // B loses the lease: no generation, null result.
    expect(await b.ensure("goosetavo")).toBeNull()
    expect(generateB).not.toHaveBeenCalled()

    release()
    expect(await aTask).toBe("og/v2/goosetavo.png")
    // The lock is released and B now reuses the stored card.
    expect(store.objects.has("og/v2/goosetavo.png.lock")).toBe(false)
    expect(await b.ensure("goosetavo")).toBe("og/v2/goosetavo.png")
    expect(generateB).not.toHaveBeenCalled()
  })

  it("steals a lease whose holder died", async () => {
    const store = memoryStore()
    store.objects.set("og/v2/goosetavo.png.lock", new Uint8Array(0))
    store.created.set("og/v2/goosetavo.png.lock", Date.now() - 10 * 60_000)
    const generate = vi.fn(async () => new Uint8Array([5]))
    const service = createOgImageService(OG_ENV, { store, generate })!

    expect(await service.ensure("goosetavo")).toBe("og/v2/goosetavo.png")
    expect(generate).toHaveBeenCalledTimes(1)
    expect(store.objects.has("og/v2/goosetavo.png.lock")).toBe(false)
  })

  it("a handed-off render takes over a live lease", async () => {
    const store = memoryStore()
    store.objects.set("og/v2/goosetavo.png.lock", new Uint8Array(0))
    store.created.set("og/v2/goosetavo.png.lock", Date.now())
    const generate = vi.fn(async () => new Uint8Array([5]))
    const visit = createOgImageService(OG_ENV, { store, generate })!
    const background = createOgImageService(OG_ENV, { store, generate })!

    expect(await visit.ensure("goosetavo")).toBeNull()
    expect(await background.ensure("goosetavo", { takeover: true })).toBe("og/v2/goosetavo.png")
    expect(generate).toHaveBeenCalledTimes(1)
    expect(store.objects.has("og/v2/goosetavo.png.lock")).toBe(false)
  })

  it("generates once per handle and reuses the stored card afterwards", async () => {
    const store = memoryStore()
    const generate = vi.fn(async () => new Uint8Array([1, 2, 3]))
    const service = createOgImageService(OG_ENV, { store, generate })!

    const key = (await service.ensure("HonkTheG00se"))!
    expect(key).toBe(ogImageKey("HonkTheG00se"))
    expect(key).toBe("og/v2/honktheg00se.png")
    expect(store.objects.get(key)).toEqual(new Uint8Array([1, 2, 3]))

    await service.ensure("HonkTheG00se")
    expect(generate).toHaveBeenCalledTimes(1)
    expect(service.publicUrl(key)).toBe(`https://cards.example/${key}`)
  })
})
