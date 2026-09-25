import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createECDH } from "node:crypto"
import { createServer } from "node:http"
import { dirname, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const EXPECTED_ADDRESS = "0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a"

async function listen(handler) {
  const server = createServer(handler)
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  return { server, url: `http://127.0.0.1:${server.address().port}` }
}

async function runCli(script, args, env) {
  const child = spawn("pnpm", ["exec", "tsx", `scripts/${script}.ts`, ...args], {
    cwd: PACKAGE_ROOT,
    env: {
      ...process.env,
      AWS_ACCESS_KEY_ID: "test",
      AWS_SECRET_ACCESS_KEY: "test",
      AWS_REGION: "eu-west-2",
      AWS_EC2_METADATA_DISABLED: "true",
      ...env,
    },
  })
  let stdout = ""
  let stderr = ""
  child.stdout.on("data", (chunk) => (stdout += chunk))
  child.stderr.on("data", (chunk) => (stderr += chunk))
  const code = await new Promise((done) => child.on("close", done))
  return { code, stdout, stderr }
}

test("address command prints only the address derived from KMS", async () => {
  const ecdh = createECDH("secp256k1")
  ecdh.setPrivateKey(Buffer.from("11".repeat(32), "hex"))
  const spki = Buffer.concat([
    Buffer.from("3056301006072a8648ce3d020106052b8104000a034200", "hex"),
    ecdh.getPublicKey(undefined, "uncompressed"),
  ])
  let requests = 0
  const { server, url } = await listen(async (req, res) => {
    for await (const _ of req) {
    }
    requests++
    res.setHeader("content-type", "application/x-amz-json-1.1")
    res.end(
      JSON.stringify({
        PublicKey: spki.toString("base64"),
        KeySpec: "ECC_SECG_P256K1",
        KeyUsage: "SIGN_VERIFY",
        SigningAlgorithms: ["ECDSA_SHA_256"],
      }),
    )
  })
  try {
    const result = await runCli("address", ["test-key"], { AWS_ENDPOINT_URL_KMS: url })
    assert.equal(result.code, 0, result.stderr)
    assert.equal(result.stdout, `${EXPECTED_ADDRESS}\n`)
    assert.equal(requests, 1)
  } finally {
    server.close()
  }
})

test("Sepolia sender rejects another chain before accessing KMS", async () => {
  let kmsRequests = 0
  const kms = await listen(async (req, res) => {
    for await (const _ of req) {
    }
    kmsRequests++
    res.end("{}")
  })
  const rpc = await listen(async (req, res) => {
    let body = ""
    for await (const chunk of req) body += chunk
    res.setHeader("content-type", "application/json")
    res.end(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(body).id, result: "0x1" }))
  })
  try {
    const result = await runCli("sendSepolia", ["test-key", `0x${"1".repeat(40)}`, "0.001"], {
      AWS_ENDPOINT_URL_KMS: kms.url,
      SEPOLIA_RPC_URL: rpc.url,
    })
    assert.notEqual(result.code, 0)
    assert.match(result.stderr, /not Sepolia/)
    assert.equal(kmsRequests, 0)
  } finally {
    kms.server.close()
    rpc.server.close()
  }
})
