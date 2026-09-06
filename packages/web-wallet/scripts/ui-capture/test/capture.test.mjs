import assert from "node:assert/strict"
import test from "node:test"
import { createServer } from "node:http"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { chromium } from "@playwright/test"
import { PHONE_PRESETS, selectedViewports, outputPath, externalOutputDir } from "../plan.mjs"
import { installCaptureGuard, verificationErrors, localBaseUrl } from "../capture-support.mjs"
import { finishVideo, videoDimensions } from "../video.mjs"

const listen = async (server) => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return `http://127.0.0.1:${server.address().port}`
}
const close = (server) => new Promise((resolve) => server.close(resolve))

test("phone batch includes the short viewport and rejects ambiguous dimensions", () => {
  assert.deepEqual(selectedViewports("all").map(({ width, height }) => `${width}x${height}`), PHONE_PRESETS)
  assert.deepEqual(selectedViewports(undefined, "1280x832"), [{ width: 1280, height: 832 }])
  assert.throws(() => selectedViewports("390x844", "1280x832"))
  assert.throws(() => selectedViewports("phone"))
})

test("generated paths cannot escape their output directory or enter source", async () => {
  assert.throws(() => outputPath("/tmp/capture", "../source.png"))
  assert.throws(() => outputPath("/tmp/capture", "/tmp/elsewhere.png"))
  const directory = await mkdtemp(path.join(tmpdir(), "capture-path-test-"))
  try {
    await assert.rejects(externalOutputDir(path.join(directory, "source/output"), path.join(directory, "source")))
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test("guard prevents external, proxied, redirected and websocket requests from reaching services", async () => {
  let serviceHits = 0
  const service = createServer((_req, res) => { serviceHits++; res.end("unexpected") })
  const serviceOrigin = await listen(service)
  const localHits = []
  const local = createServer((req, res) => {
    localHits.push(req.url)
    if (req.url === "/redirect") {
      res.writeHead(302, { location: `${serviceOrigin}/redirected` })
      res.end()
    } else {
      res.setHeader("Content-Type", "text/html")
      res.end("<!doctype html><title>Capture guard</title><p>Local page</p>")
    }
  })
  const origin = await listen(local)
  const browser = await chromium.launch()
  const report = {}
  try {
    const context = await browser.newContext({ serviceWorkers: "block" })
    await installCaptureGuard(context, localBaseUrl(origin), report)
    const page = await context.newPage()
    await page.goto(origin)
    await page.evaluate(async (external) => {
      await Promise.all([
        fetch(`${external}/direct`).catch(() => {}),
        fetch("/svc/account/test").catch(() => {}),
        fetch("/redirect").catch(() => {}),
        new Promise((resolve) => {
          const socket = new WebSocket(`${external.replace("http:", "ws:")}/socket`)
          socket.onclose = resolve
          socket.onerror = resolve
        }),
      ])
    }, serviceOrigin)
    assert.equal(serviceHits, 0)
    assert.equal(localHits.includes("/svc/account/test"), false)
    assert.equal(report.externalRequests.length, 2)
    assert.equal(report.proxyRequests.length, 1)
    assert.equal(report.blockedRedirects.length, 1)
    assert.equal(report.blockedWebSockets.length, 1)
    assert.ok(verificationErrors(report).length)
    await context.close()
  } finally {
    await browser.close()
    await Promise.all([close(local), close(service)])
  }
})

test("all phone recordings retain exact viewport dimensions, including odd heights", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "capture-video-test-"))
  const browser = await chromium.launch()
  try {
    for (const viewport of selectedViewports("all")) {
      const context = await browser.newContext({
        viewport,
        recordVideo: { dir: directory, size: { width: Math.ceil(viewport.width / 2) * 2, height: Math.ceil(viewport.height / 2) * 2 } },
      })
      const page = await context.newPage()
      await page.setContent('<style>body { margin: 0; background: #123456 } footer { position:fixed; bottom:0; height:1px; width:100%; background:red }</style><footer></footer>')
      await page.waitForTimeout(250)
      const video = page.video()
      await context.close()
      const output = path.join(directory, `${viewport.width}x${viewport.height}.webm`)
      await finishVideo(await video.path(), output, viewport)
      assert.deepEqual(await videoDimensions(output), viewport)
    }
  } finally {
    await browser.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test("guard retries a reset local GET without permitting redirects or service requests", async () => {
  let attempts = 0
  const local = createServer((req, res) => {
    if (req.url === "/asset" && ++attempts === 1) { req.socket.destroy(); return }
    res.end("local response")
  })
  const origin = await listen(local)
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({ serviceWorkers: "block" })
    const report = {}
    await installCaptureGuard(context, localBaseUrl(origin), report)
    const page = await context.newPage()
    await page.goto(`${origin}/asset`)
    assert.equal(await page.locator("body").innerText(), "local response")
    assert.equal(attempts, 2)
    assert.deepEqual(verificationErrors(report), [])
    await context.close()
  } finally { await browser.close(); await close(local) }
})
