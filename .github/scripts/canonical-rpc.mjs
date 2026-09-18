import { createHash } from "node:crypto"
import { pathToFileURL } from "node:url"

export function assertCanonicalRpc(env) {
  const value = env.VITE_L1_RPC_URL
  const expected = env.DESIRED_L1_RPC_OVERRIDE_SHA256
  if (
    !value ||
    !/^[a-f0-9]{64}$/.test(expected ?? "") ||
    createHash("sha256").update(value).digest("hex") !== expected
  )
    throw new Error("Canonical L1 RPC override is missing or differs from the reviewed checksum")
  if (new URL(value).protocol !== "https:") throw new Error("Canonical L1 RPC must use HTTPS")
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  assertCanonicalRpc(process.env)
