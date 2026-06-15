#!/usr/bin/env node
// Local dev receiver for the on-device time-perf benchmark (docs/plans/2026-06-03-001).
//
// Run on your Mac while a benchmark build is on the same LAN. Each tx the app
// POSTs lands here and is written into the repo's benchmark/<cold-?flow>/
// folder — no container extraction. Local dev only; the payload is scalar-only
// timing data + provenance (no PII), NOT telemetry.
//
//   node packages/mobile/wallet-mobile/scripts/benchmark-receiver.mjs
//   (optional: BENCH_PORT=7331)
//
// Then set in packages/mobile/wallet-mobile/.env and rebuild:
//   EXPO_PUBLIC_OBSIDION_BENCHMARK_POST_URL=http://localhost:7331
// config.ts rewrites localhost → EXPO_PUBLIC_DEV_MACHINE_IP on a physical
// device (same toDeviceUrl path as every other local server), so just confirm
// DEV_MACHINE_IP matches the LAN IP printed below.

import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BENCH_DIR = path.resolve(__dirname, "..", "benchmark")
const PORT = process.env.BENCH_PORT ? Number(process.env.BENCH_PORT) : 7331

// Defensive: only allow our own filename-safe subfolder/flow tokens.
const SAFE = /^[a-z0-9-]+$/

function lanIPv4() {
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const i of ifaces ?? []) {
      if (i.family === "IPv4" && !i.internal) return i.address
    }
  }
  return "<your-mac-LAN-ip>"
}

const server = http.createServer((req, res) => {
  if (req.method !== "POST") {
    res.writeHead(405)
    res.end("POST only")
    return
  }
  let body = ""
  req.on("data", (c) => {
    body += c
    if (body.length > 5_000_000) req.destroy() // guard against runaway payloads
  })
  req.on("end", () => {
    try {
      const { flow, cold, ts, md, json } = JSON.parse(body)
      if (typeof flow !== "string" || !SAFE.test(flow)) throw new Error("bad flow")
      const subfolder = `${cold ? "cold-" : ""}${flow}`
      const stamp = String(ts ?? Date.now()).replace(/[^0-9]/g, "") || String(Date.now())
      const dir = path.join(BENCH_DIR, subfolder)
      fs.mkdirSync(dir, { recursive: true })
      const base = path.join(dir, `tx-${stamp}`)
      if (typeof md === "string") fs.writeFileSync(`${base}.md`, md)
      if (typeof json === "string") fs.writeFileSync(`${base}.json`, json)
      console.log(`[bench-receiver] wrote benchmark/${subfolder}/tx-${stamp}.{md,json}`)
      res.writeHead(200)
      res.end("ok")
    } catch (err) {
      console.error("[bench-receiver] bad request:", err?.message ?? err)
      res.writeHead(400)
      res.end("bad request")
    }
  })
})

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[bench-receiver] listening on http://0.0.0.0:${PORT}`)
  console.log(`[bench-receiver] writing to ${BENCH_DIR}`)
  console.log(
    `[bench-receiver] set in .env →  EXPO_PUBLIC_OBSIDION_BENCHMARK_POST_URL=http://localhost:${PORT}`,
  )
  console.log(
    `[bench-receiver] and confirm    EXPO_PUBLIC_DEV_MACHINE_IP=${lanIPv4()}  (this Mac's current LAN IP)`,
  )
})
