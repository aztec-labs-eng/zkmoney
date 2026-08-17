// OpenGraph card images for invite links: the base template edited by xAI Imagine to carry the
// user's payment tag, generated once per handle and stored in S3 under a public-read key. The
// service is null when the env is not configured (local dev without S3/xAI), and invite links
// simply carry no card then.

import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  DeleteObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3"
import {
  OG_IMAGE_PROMPT,
  OG_TEMPLATE_PATH,
  XAI_IMAGE_EDIT_URL,
  ogImageKey,
} from "../../lib/invite/constants"
import type { OgImageEnv } from "./env"
import { debugLog } from "./log"

export interface OgObjectStore {
  exists(key: string): Promise<boolean>
  put(key: string, body: Uint8Array, contentType: string): Promise<void>
  /** Atomic create-if-missing; false when the key already exists (the lease losers' signal). */
  putIfAbsent(key: string, body: Uint8Array, contentType: string): Promise<boolean>
  /** Last-modified time of a key, null when absent; ages the generation lease. */
  modifiedAt(key: string): Promise<Date | null>
  remove(key: string): Promise<void>
  publicUrl(key: string): string
}

export interface OgImageService {
  /** S3 key of the handle's card; generates and uploads it when absent. Null when another
   * instance holds the generation lease (that instance stamps the links when it finishes). */
  ensure(handle: string): Promise<string | null>
  publicUrl(key: string): string
}

function createS3Store(env: OgImageEnv): OgObjectStore {
  const bucket = env.bucket!
  const client = new S3Client({
    region: env.region,
    credentials:
      env.accessKeyId && env.secretAccessKey
        ? { accessKeyId: env.accessKeyId, secretAccessKey: env.secretAccessKey }
        : undefined,
  })
  const publicBase =
    env.publicBaseUrl?.replace(/\/$/, "") ?? `https://${bucket}.s3.${env.region}.amazonaws.com`
  return {
    async exists(key) {
      try {
        await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
        return true
      } catch (error) {
        const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata
          ?.httpStatusCode
        if (status === 404 || (error as Error).name === "NotFound") return false
        throw error
      }
    },
    async put(key, body, contentType) {
      await client.send(
        new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }),
      )
    },
    async putIfAbsent(key, body, contentType) {
      try {
        await client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: body,
            ContentType: contentType,
            IfNoneMatch: "*",
          }),
        )
        return true
      } catch (error) {
        const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata
          ?.httpStatusCode
        // 412: the key exists; 409: a concurrent conditional write won the race.
        if (status === 412 || status === 409) return false
        throw error
      }
    },
    async modifiedAt(key) {
      try {
        const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
        return head.LastModified ?? null
      } catch (error) {
        const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata
          ?.httpStatusCode
        if (status === 404 || (error as Error).name === "NotFound") return null
        throw error
      }
    },
    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
    },
    publicUrl(key) {
      return `${publicBase}/${key}`
    },
  }
}

/** Dev stand-in for S3: cards land under `dir` and GET /api/og-images serves them. */
export function createFsStore(dir: string): OgObjectStore {
  return {
    async exists(key) {
      try {
        await stat(join(dir, key))
        return true
      } catch {
        return false
      }
    },
    async put(key, body) {
      const path = join(dir, key)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, body)
    },
    async putIfAbsent(key, body) {
      const path = join(dir, key)
      await mkdir(dirname(path), { recursive: true })
      try {
        await writeFile(path, body, { flag: "wx" })
        return true
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return false
        throw error
      }
    },
    async modifiedAt(key) {
      try {
        return (await stat(join(dir, key))).mtime
      } catch {
        return null
      }
    },
    async remove(key) {
      await rm(join(dir, key), { force: true })
    },
    publicUrl(key) {
      return `/api/og-images/${key}`
    },
  }
}

// The template ships beside the code; candidates cover the source layout (tests, the vite dev
// server, import.meta-relative) and the Lambda bundle (cwd-relative: the build script copies the
// template to <bundle>/lib/invite, and import.meta may not survive bundling, hence the guard).
export async function loadOgTemplate(): Promise<Uint8Array> {
  const candidates = [
    join(process.cwd(), OG_TEMPLATE_PATH),
    join(process.cwd(), "packages/launch-campaign-web", OG_TEMPLATE_PATH),
  ]
  try {
    candidates.unshift(fileURLToPath(new URL("../../lib/invite/og-template.png", import.meta.url)))
  } catch {
    // bundled runtime without import.meta.url; the cwd candidates cover it
  }
  for (const path of candidates) {
    try {
      const template = await readFile(path)
      debugLog("og template loaded from %s (%d bytes)", path, template.length)
      return template
    } catch {
      // try the next layout
    }
  }
  throw new Error(`OG template not found; looked in: ${candidates.join(", ")}`)
}

/** One xAI Imagine edit call: template in, finished card PNG out. */
export async function generateCardImage(env: OgImageEnv, handle: string): Promise<Uint8Array> {
  const template = await loadOgTemplate()
  debugLog("xAI edit request for @%s (model %s)", handle, env.xaiModel)
  const started = Date.now()
  const res = await fetch(XAI_IMAGE_EDIT_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.xaiApiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: env.xaiModel,
      prompt: OG_IMAGE_PROMPT.replaceAll("{handle}", handle),
      image: {
        type: "image_url",
        url: `data:image/png;base64,${Buffer.from(template).toString("base64")}`,
      },
      response_format: "b64_json",
    }),
  })
  debugLog("xAI edit answered %d in %dms", res.status, Date.now() - started)
  if (!res.ok) {
    const detail = await res.text().catch(() => "")
    throw new Error(`xAI image edit failed: ${res.status} ${detail.slice(0, 300)}`)
  }
  const payload = (await res.json()) as { data?: { b64_json?: string; url?: string }[] }
  const image = payload.data?.[0]
  if (image?.b64_json) {
    const bytes = Buffer.from(image.b64_json, "base64")
    debugLog("xAI returned inline image (%d bytes)", bytes.length)
    return bytes
  }
  if (image?.url) {
    debugLog("xAI returned an image url, downloading")
    const download = await fetch(image.url)
    if (!download.ok) throw new Error(`xAI image download failed: ${download.status}`)
    return new Uint8Array(await download.arrayBuffer())
  }
  throw new Error("xAI image edit returned no image")
}

// How long a generation lease is honored before a crashed holder's lock is stolen; comfortably
// above a slow xAI edit plus the upload.
const OG_LOCK_TTL_MS = 3 * 60_000

export interface OgImageDeps {
  store?: OgObjectStore
  generate?: (handle: string) => Promise<Uint8Array>
}

/** Null when the store (S3, or local disk in dev) or xAI is unconfigured (overridable per piece
 * for tests). */
export function createOgImageService(env: OgImageEnv, deps: OgImageDeps = {}): OgImageService | null {
  const store =
    deps.store ??
    (env.bucket && env.region
      ? createS3Store(env)
      : env.localDir
        ? createFsStore(env.localDir)
        : null)
  const generate =
    deps.generate ?? (env.xaiApiKey ? (handle: string) => generateCardImage(env, handle) : null)
  if (!store || !generate) {
    debugLog("og cards disabled: %s", !store ? "no image store configured" : "no XAI_API_KEY")
    return null
  }
  // The client polls while a card generates, and every poll re-ensures; collapsing concurrent
  // ensures of one key into one task keeps one process from fanning out duplicate xAI calls.
  const inFlight = new Map<string, Promise<string | null>>()
  return {
    ensure(handle) {
      const key = ogImageKey(handle)
      const running = inFlight.get(key)
      if (running) return running
      const task = (async () => {
        if (await store.exists(key)) {
          debugLog("og card %s already stored, reusing", key)
          return key
        }
        // Cross-instance lease on the store itself: /api/invites/mine dispatches a Lambda per
        // poll, so the in-memory map alone cannot stop concurrent instances from each paying for
        // an xAI generation. Only the conditional-put winner generates; losers return null and
        // the winner stamps the links. A crashed winner's lock is stolen once it outlives the
        // TTL (two stealers can still race, but that needs a dead holder plus a same-instant
        // tie, and costs one duplicate generation at worst).
        const lockKey = `${key}.lock`
        if (!(await store.putIfAbsent(lockKey, new Uint8Array(0), "text/plain"))) {
          const heldSince = await store.modifiedAt(lockKey)
          if (heldSince && Date.now() - heldSince.getTime() < OG_LOCK_TTL_MS) {
            debugLog("og card %s is being generated by another instance", key)
            return null
          }
          debugLog("og card %s lock is stale, taking over", key)
          await store.put(lockKey, new Uint8Array(0), "text/plain")
        }
        try {
          // The previous lease holder may have finished between our exists() and the lock.
          if (await store.exists(key)) {
            debugLog("og card %s appeared while locking, reusing", key)
            return key
          }
          debugLog("og card %s not stored yet, generating for @%s", key, handle)
          const started = Date.now()
          const image = await generate(handle)
          await store.put(key, image, "image/png")
          debugLog(
            "og card %s stored (%d bytes, %dms total)",
            key,
            image.length,
            Date.now() - started,
          )
          return key
        } finally {
          await store.remove(lockKey).catch(() => {})
        }
      })()
      inFlight.set(key, task)
      void task.catch(() => {}).finally(() => inFlight.delete(key))
      return task
    },
    publicUrl: (key) => store.publicUrl(key),
  }
}
