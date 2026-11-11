// Preloaded into the wallet build (NODE_OPTIONS=--import) so it bakes the world's placeholder profile from
// E2E_BAKED_PROFILE_FILE at its placeholder URL, with no server: the build's fetch of that URL reads the file.
// The world has no features document to bake, so its URL answers 404 and the build bakes none.
import { readFileSync } from "node:fs"

const file = process.env.E2E_BAKED_PROFILE_FILE
const url = "http://config.e2e.invalid/profiles/sandbox.json"
const featuresUrl = "http://config.e2e.invalid/features/sandbox.json"
if (file) {
  const real = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    if (target === featuresUrl) return new Response("", { status: 404 })
    if (target !== url) return real(input, init)
    return new Response(readFileSync(file), { headers: { "content-type": "application/json" } })
  }
}
