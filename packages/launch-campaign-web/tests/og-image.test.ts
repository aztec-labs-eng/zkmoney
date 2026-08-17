import { mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { OG_IMAGE_WIDTH, XAI_IMAGE_EDIT_URL, ogImageKey } from "../lib/invite/constants"
import type { OgImageEnv } from "../src/api/env"
import {
  createOgImageService,
  generateCardImage,
  loadOgTemplate,
  type OgObjectStore,
} from "../src/api/og-image"

afterEach(() => vi.unstubAllGlobals())

const OG_ENV: OgImageEnv = {
  xaiApiKey: "xai-test-key",
  xaiModel: "grok-imagine-image-2.0",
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

describe("loadOgTemplate", () => {
  it("finds the checked-in 1200x630 PNG", async () => {
    const template = await loadOgTemplate()
    // PNG magic + IHDR width at offset 16.
    expect([...template.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47])
    const width = new DataView(template.buffer, template.byteOffset).getUint32(16)
    expect(width).toBe(OG_IMAGE_WIDTH)
  })
})

describe("createOgImageService", () => {
  it("is disabled until S3 and xAI are both configured", () => {
    expect(createOgImageService(OG_ENV)).toBeNull() // xAI key but no bucket
    expect(
      createOgImageService({ ...OG_ENV, xaiApiKey: undefined, bucket: "b", region: "r" }),
    ).toBeNull()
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
    await vi.waitFor(() => expect(store.objects.has("og/goosetavo.png.lock")).toBe(true))

    // B loses the lease: no generation, null result.
    expect(await b.ensure("goosetavo")).toBeNull()
    expect(generateB).not.toHaveBeenCalled()

    release()
    expect(await aTask).toBe("og/goosetavo.png")
    // The lock is released and B now reuses the stored card.
    expect(store.objects.has("og/goosetavo.png.lock")).toBe(false)
    expect(await b.ensure("goosetavo")).toBe("og/goosetavo.png")
    expect(generateB).not.toHaveBeenCalled()
  })

  it("steals a lease whose holder died", async () => {
    const store = memoryStore()
    store.objects.set("og/goosetavo.png.lock", new Uint8Array(0))
    store.created.set("og/goosetavo.png.lock", Date.now() - 10 * 60_000)
    const generate = vi.fn(async () => new Uint8Array([5]))
    const service = createOgImageService(OG_ENV, { store, generate })!

    expect(await service.ensure("goosetavo")).toBe("og/goosetavo.png")
    expect(generate).toHaveBeenCalledTimes(1)
    expect(store.objects.has("og/goosetavo.png.lock")).toBe(false)
  })

  it("generates once per handle and reuses the stored card afterwards", async () => {
    const store = memoryStore()
    const generate = vi.fn(async () => new Uint8Array([1, 2, 3]))
    const service = createOgImageService(OG_ENV, { store, generate })!

    const key = (await service.ensure("HonkTheG00se"))!
    expect(key).toBe(ogImageKey("HonkTheG00se"))
    expect(key).toBe("og/honktheg00se.png")
    expect(store.objects.get(key)).toEqual(new Uint8Array([1, 2, 3]))

    await service.ensure("HonkTheG00se")
    expect(generate).toHaveBeenCalledTimes(1)
    expect(service.publicUrl(key)).toBe(`https://cards.example/${key}`)
  })
})

describe("generateCardImage", () => {
  it("posts the template and handle prompt to the xAI edit endpoint, decoding b64_json", async () => {
    const image = Buffer.from("png-bytes")
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(String(url)).toBe(XAI_IMAGE_EDIT_URL)
      const headers = init?.headers as Record<string, string>
      expect(headers.authorization).toBe("Bearer xai-test-key")
      const body = JSON.parse(init?.body as string) as {
        model: string
        prompt: string
        image: { type: string; url: string }
        response_format: string
      }
      expect(body.model).toBe("grok-imagine-image-2.0")
      expect(body.prompt).toContain('"@honktheg00se"')
      expect(body.prompt).not.toContain("{handle}")
      expect(body.image.type).toBe("image_url")
      expect(body.image.url).toMatch(/^data:image\/png;base64,iVBOR/)
      expect(body.response_format).toBe("b64_json")
      return Response.json({ data: [{ b64_json: image.toString("base64") }] })
    })
    vi.stubGlobal("fetch", fetchMock)

    const bytes = await generateCardImage(OG_ENV, "honktheg00se")
    expect(Buffer.from(bytes)).toEqual(image)
  })

  it("falls back to downloading a returned URL", async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url) === XAI_IMAGE_EDIT_URL) {
        return Response.json({ data: [{ url: "https://img.example/card.png" }] })
      }
      expect(String(url)).toBe("https://img.example/card.png")
      return new Response(Buffer.from("downloaded"))
    })
    vi.stubGlobal("fetch", fetchMock)

    const bytes = await generateCardImage(OG_ENV, "honktheg00se")
    expect(Buffer.from(bytes).toString()).toBe("downloaded")
  })

  it("surfaces xAI errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("quota exceeded", { status: 429 })),
    )
    await expect(generateCardImage(OG_ENV, "honktheg00se")).rejects.toThrow(
      /xAI image edit failed: 429/,
    )
  })
})
