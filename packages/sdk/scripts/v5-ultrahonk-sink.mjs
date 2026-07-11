/**
 * v5 proving smoke (throwaway): Mac sink for the on-device ULTRA-HONK (App Attest) proof dump.
 * Port 9098 (distinct from the chonk sink's 9099). Overwrites v5-ultrahonk-proof.json next to itself
 * on each device send. Verify the captured proof with scripts/v5-ultrahonk-verify.ts.
 *
 *   pnpm -C packages/sdk exec node scripts/v5-ultrahonk-sink.mjs
 */
import { createServer } from "node:http"
import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const OUT = join(dirname(fileURLToPath(import.meta.url)), "v5-ultrahonk-proof.json")
const PORT = 9098

createServer((req, res) => {
  if (req.method !== "POST") {
    res.writeHead(405)
    res.end()
    return
  }
  const chunks = []
  req.on("data", (c) => chunks.push(c))
  req.on("end", () => {
    const body = Buffer.concat(chunks)
    writeFileSync(OUT, body)
    let n = 0
    let pi = 0
    try {
      const j = JSON.parse(body.toString())
      n = j.numProofFields
      pi = j.numPublicInputs
    } catch {}
    console.log(`[uh-sink] received: ${body.length}B, ${n} proof fields, ${pi} public inputs -> ${OUT}`)
    res.writeHead(200)
    res.end("ok")
  })
}).listen(PORT, "0.0.0.0", () => {
  console.log(`[uh-sink] listening on 0.0.0.0:${PORT} (device posts to http://<dev-machine-lan-ip>:${PORT}/ultrahonk)`)
  console.log(`[uh-sink] leave running; each device send overwrites ${OUT}`)
})
