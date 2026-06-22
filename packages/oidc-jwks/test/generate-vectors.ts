// One-time generator: derives the pinned jwkIds + fingerprint for the golden
// fixture and writes them back. Run after first install (poseidon2 must resolve):
//   pnpm tsx test/generate-vectors.ts
// The pinned output becomes the cross-process contract asserted by
// fingerprint.golden.test.ts and the SDK parity test (Unit 2).
import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { Base64 } from "ox"
import { deriveJwkId, fingerprint } from "../src/index.js"
import vectors from "./fixtures/jwk-vectors.json"

const fixturePath = fileURLToPath(new URL("./fixtures/jwk-vectors.json", import.meta.url))

const ids = vectors.keys.map((k) => deriveJwkId(Base64.toBytes(k.n), Base64.toBytes(k.e)))
const jwkIds = [...new Set(ids.map((id) => id.toLowerCase()))].sort()
const fp = fingerprint(jwkIds)

const next = {
  ...vectors,
  GENERATE_PENDING: false,
  expected: { ...vectors.expected, jwkIds, fingerprint: fp },
}
writeFileSync(fixturePath, JSON.stringify(next, null, 2) + "\n")
console.log(`Pinned ${jwkIds.length} jwkIds; fingerprint=${fp}`)
