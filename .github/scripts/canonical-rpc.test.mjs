import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { assertCanonicalRpc } from "./canonical-rpc.mjs"
const url = "https://rpc.example.test/browser-key"
const pin = createHash("sha256").update(url).digest("hex")
test("canonical adoption retains the reviewed RPC override", () => {
  assertCanonicalRpc({ VITE_L1_RPC_URL: url, DESIRED_L1_RPC_OVERRIDE_SHA256: pin })
})
test("missing, changed, or unreviewed RPC overrides fail before build", () => {
  for (const value of [undefined, "", "https://rpc.example.test/changed-key"])
    assert.throws(
      () => assertCanonicalRpc({ VITE_L1_RPC_URL: value, DESIRED_L1_RPC_OVERRIDE_SHA256: pin }),
      /reviewed checksum/,
    )
  assert.throws(() => assertCanonicalRpc({ VITE_L1_RPC_URL: url }), /reviewed checksum/)
})
