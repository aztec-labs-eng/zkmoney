/**
 * Serving the BUILT extension over HTTP, and watching what proving costs.
 *
 * Two ways in, and both are used. `openProvingPage` serves `dist/` over a local origin, which is
 * enough to measure the prover and is what the tree's own runs use. `loadExtension` installs the
 * unpacked extension for real — `--load-extension` does work headless with Playwright's `chromium`
 * channel — which is the only way to reach `chrome.offscreen`, and so the only way to measure what
 * survives a closed tab.
 *
 * The isolation headers are READ OUT OF THE BUILT MANIFEST rather than hard-coded here. A manifest
 * that stops asking for `require-corp` makes this server stop sending it, and the run then fails on
 * `SharedArrayBuffer` exactly as the extension would. That is what keeps the manifest keys under
 * test even though Chrome will not install them here.
 */

import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { extname, join, normalize } from "node:path"
import { fileURLToPath } from "node:url"
import { type BrowserContext, chromium, type Page, type Worker } from "@playwright/test"

export const DIST = fileURLToPath(new URL("../../dist/", import.meta.url)).replace(/\/$/, "")

/**
 * A profile that survives between runs, so bb.js's IndexedDB CRS cache does.
 *
 * The 2^21 CRS is 64 MiB (2,097,152 points at 32 bytes compressed) and every backend in the tree
 * wants it. Downloading it once and keeping it is what the extension does too; a fresh profile per
 * run would measure the network instead of the prover.
 */
export const PROFILE =
  process.env.PROVE_PROFILE ?? join(process.env.TMPDIR ?? "/tmp", "invoice-prove-profile")

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".css": "text/css; charset=utf-8",
  ".map": "application/json",
}

interface Manifest {
  cross_origin_embedder_policy?: { value: string }
  cross_origin_opener_policy?: { value: string }
}

export function serveDist(): Promise<{ server: Server; origin: string }> {
  if (!readdirSync(DIST).includes("manifest.json")) {
    throw new Error(`no built extension at ${DIST} — run pnpm build first`)
  }
  const manifest = JSON.parse(readFileSync(join(DIST, "manifest.json"), "utf8")) as Manifest
  const coep = manifest.cross_origin_embedder_policy?.value
  const coop = manifest.cross_origin_opener_policy?.value
  if (!coep || !coop) {
    throw new Error(
      "the manifest no longer asks for cross-origin isolation — proving needs both keys",
    )
  }

  const server = createServer((request, response) => {
    const path = normalize(join(DIST, new URL(request.url ?? "/", "http://x").pathname))
    if (!path.startsWith(DIST) || !existsSync(path) || statSync(path).isDirectory()) {
      // Logged as a console error in the page, so name it rather than leaving a bare 404 that
      // could be a missing circuit.
      console.log(`  [server] 404 ${request.url}`)
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, {
      "content-type": TYPES[extname(path)] ?? "application/octet-stream",
      "content-length": statSync(path).size,
      "Cross-Origin-Embedder-Policy": coep,
      "Cross-Origin-Opener-Policy": coop,
      // Own subresources have to opt in to being embedded once the document is require-corp.
      "Cross-Origin-Resource-Policy": "same-origin",
    })
    createReadStream(path).pipe(response)
  })

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      const port = typeof address === "object" && address ? address.port : 0
      resolve({ server, origin: `http://127.0.0.1:${port}` })
    })
  })
}

export async function openProvingPage(): Promise<{
  context: BrowserContext
  page: Page
  server: Server
  browserPid: number | undefined
  close: () => Promise<void>
}> {
  const { server, origin } = await serveDist()
  const context = await chromium.launchPersistentContext(PROFILE, {
    channel: "chromium",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
  })
  const page = await context.newPage()
  page.on("console", (m) => console.log(`  [page] ${m.text()}`))
  page.on("pageerror", (e) => console.log(`  [page error] ${e.message}`))
  await page.goto(`${origin}/prove.html`)
  // The launched browser's pid, which is the root of the process tree the sampler walks.
  const browserPid = (
    context.browser() as unknown as { process?: () => { pid: number } }
  )?.process?.()?.pid
  return {
    context,
    page,
    server,
    browserPid,
    close: async () => {
      await context.close()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

/**
 * Peak resident memory across the whole browser process tree.
 *
 * Not the page's JS heap: bb.js's wasm heap lives in the renderer's workers, and the ~4 GiB wall the
 * tree exists to stay under is the wasm32 address space inside one process. So this reports both
 * the tree total and the largest single process, and the second number is the one against the wall.
 */
export interface MemorySample {
  atMs: number
  totalMiB: number
  largestMiB: number
}

export class MemorySampler {
  private timer: NodeJS.Timeout | null = null
  private readonly startedAt = Date.now()
  readonly timeline: MemorySample[] = []
  peakTotalMiB = 0
  peakProcessMiB = 0
  samples = 0

  constructor(private readonly rootPid: number, private readonly everyMs = 250) {}

  start(): void {
    this.timer = setInterval(() => this.sample(), this.everyMs)
    this.sample()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private sample(): void {
    let total = 0
    let largest = 0
    for (const pid of processTree(this.rootPid)) {
      const rss = rssKiB(pid)
      total += rss
      largest = Math.max(largest, rss)
    }
    this.samples++
    this.peakTotalMiB = Math.max(this.peakTotalMiB, total / 1024)
    this.peakProcessMiB = Math.max(this.peakProcessMiB, largest / 1024)
    this.timeline.push({
      atMs: Date.now() - this.startedAt,
      totalMiB: Math.round(total / 1024),
      largestMiB: Math.round(largest / 1024),
    })
  }

  /** The timeline thinned to at most `points` rows, so a five-minute run prints readably. */
  digest(points = 16): MemorySample[] {
    if (this.timeline.length <= points) return this.timeline
    const step = this.timeline.length / points
    return Array.from({ length: points }, (_, i) => this.timeline[Math.floor(i * step)])
  }
}

function processTree(root: number): number[] {
  const children = new Map<number, number[]>()
  for (const entry of readdirSync("/proc")) {
    const pid = Number(entry)
    if (!Number.isInteger(pid)) continue
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
      // The comm field can hold spaces and brackets, so fields are read after the last ')'.
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1])
      children.set(ppid, [...(children.get(ppid) ?? []), pid])
    } catch {
      // The process went away between readdir and read.
    }
  }
  const out: number[] = []
  const queue = [root]
  while (queue.length) {
    const pid = queue.pop()!
    out.push(pid)
    queue.push(...(children.get(pid) ?? []))
  }
  return out
}

function rssKiB(pid: number): number {
  try {
    const match = /VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))
    return match ? Number(match[1]) : 0
  } catch {
    return 0
  }
}


/**
 * The unpacked extension, installed.
 *
 * `chrome.offscreen` exists only in a real extension, so this is what the background-proving runs
 * are driven through. The profile is shared with `openProvingPage` on purpose: bb.js caches the
 * 64 MiB CRS in IndexedDB per origin, and the extension's origin is stable across runs.
 */
export async function loadExtension(): Promise<{
  context: BrowserContext
  /** The extension's service worker. Playwright keeps it attached, so it does not idle out here. */
  worker: Worker
  extensionId: string
  /** Every browser target, which is how an offscreen document is seen without attaching to it. */
  targets: () => Promise<{ type: string; url: string }[]>
  close: () => Promise<void>
}> {
  if (!readdirSync(DIST).includes("manifest.json")) {
    throw new Error(`no built extension at ${DIST} — run pnpm build first`)
  }
  const manifest = JSON.parse(readFileSync(join(DIST, "manifest.json"), "utf8")) as Manifest
  if (!manifest.cross_origin_embedder_policy?.value || !manifest.cross_origin_opener_policy?.value) {
    throw new Error("the manifest no longer asks for cross-origin isolation — proving needs both keys")
  }

  const context = await chromium.launchPersistentContext(PROFILE, {
    channel: "chromium",
    headless: true,
    args: [
      `--disable-extensions-except=${DIST}`,
      `--load-extension=${DIST}`,
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
    ],
  })
  const worker =
    context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker", { timeout: 30_000 }))
  const browser = context.browser()
  if (!browser) throw new Error("no browser handle, so no target list")
  const cdp = await browser.newBrowserCDPSession()
  return {
    context,
    worker,
    extensionId: new URL(worker.url()).host,
    targets: async () =>
      (await cdp.send("Target.getTargets")).targetInfos.map(({ type, url }) => ({ type, url })),
    close: () => context.close(),
  }
}
