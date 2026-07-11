/**
 * v5 proving smoke (throwaway): receive the on-device chonk proof + vk and persist it for a
 * bb.js WASM cross-verify. The device POSTs {numFields, proofB64, vkB64} here after each send;
 * we write it to v5-device-proof.json next to this script, then v5-wasm-verify.ts verifies it.
 *
 * Run on the dev machine (same LAN as the phone), leave it up, then send from the device:
 *   node packages/sdk/scripts/v5-proof-sink.mjs
 */
import http from "node:http"
import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const OUT = join(dirname(fileURLToPath(import.meta.url)), "v5-device-proof.json")
const PORT = 9099

const server = http.createServer((req, res) => {
  if (req.method !== "POST") {
    res.writeHead(405).end("POST only")
    return
  }
  const chunks = []
  req.on("data", (c) => chunks.push(c))
  req.on("end", () => {
    try {
      const raw = Buffer.concat(chunks)
      writeFileSync(OUT, raw)
      const parsed = JSON.parse(raw.toString("utf8"))
      const proofBytes = parsed.proofB64 ? Buffer.from(parsed.proofB64, "base64").length : 0
      console.log(
        `[sink] received: ${raw.length}B body, ${parsed.numSteps ?? 0} steps, ${parsed.numFields ?? 0} proof fields (${proofBytes}B) -> ${OUT}`,
      )
      res.writeHead(200).end("ok")
    } catch (e) {
      console.error(`[sink] bad body: ${e}`)
      res.writeHead(400).end("bad")
    }
  })
})

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[sink] listening on 0.0.0.0:${PORT} (device posts to http://<dev-machine-lan-ip>:${PORT}/proof)`)
  console.log(`[sink] leave running; each device send overwrites ${OUT}`)
})
