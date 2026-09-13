// node --test iac/modules/backend-tier/modules/web-wallet/preview-host/function/viewer-request.test.mjs
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import vm from "node:vm"

const PREVIEW = "wallet-pr-812.preview.zk.money"
const CREDENTIAL = "Basic cHJldmlldzpwYXNz"

function load(keys, readError = null) {
  const source = readFileSync(new URL("./viewer-request.js", import.meta.url), "utf8").replace(
    "import cf from 'cloudfront';",
    "",
  )
  const context = {
    cf: {
      kvs: () => ({
        exists: async (key) => key in keys,
        get: async (key) => {
          if (readError) throw readError
          if (key in keys) return keys[key]
          throw new Error("KeyNotFound")
        },
      }),
    },
  }
  vm.createContext(context)
  vm.runInContext(`${source}\nthis.handler = handler;`, context)
  return context.handler
}

const request = (host, uri, authorization) => ({
  request: {
    uri,
    headers: {
      ...(host ? { host: { value: host } } : {}),
      ...(authorization ? { authorization: { value: authorization } } : {}),
    },
  },
})

test("only wallet-pr-<n> hosts exist; everything else 404s before any credential check", async () => {
  const handler = load({ "preview-basic-auth": CREDENTIAL })
  for (const host of ["wallet.preview.zk.money", "pr-812.preview.zk.money", "d123.cloudfront.net", undefined]) {
    assert.equal((await handler(request(host, "/", CREDENTIAL))).statusCode, 404, String(host))
  }
})

test("the gate never disarms: missing, canonical-only or unreadable key fails closed", async () => {
  for (const handler of [
    load({}),
    load({ "basic-auth": CREDENTIAL }),
    load({ "preview-basic-auth": CREDENTIAL }, new Error("KVS unavailable")),
  ]) {
    for (const uri of ["/", "/svc/usage", "/bridge.html"]) {
      assert.equal((await handler(request(PREVIEW, uri, CREDENTIAL))).statusCode, 503, uri)
    }
  }
})

test("the preview credential is required on every path", async () => {
  const handler = load({ "basic-auth": "Basic Y2Fub246cGFzcw==", "preview-basic-auth": CREDENTIAL })
  for (const authorization of [undefined, "Basic Y2Fub246cGFzcw=="]) {
    for (const uri of ["/", "/svc/usage", "/bridge.html"]) {
      const out = await handler(request(PREVIEW, uri, authorization))
      assert.equal(out.statusCode, 401, `${authorization}: ${uri}`)
      assert.equal(out.headers["www-authenticate"].value, 'Basic realm="zk.money wallet"')
    }
  }
})

test("an authorised request is routed into the host's own prefix with the SPA rewrite", async () => {
  const handler = load({ "preview-basic-auth": CREDENTIAL })
  const routed = async (uri) => (await handler(request(PREVIEW, uri, CREDENTIAL))).uri
  assert.equal(await routed("/"), "/previews/wallet-pr-812/index.html")
  assert.equal(await routed("/activity"), "/previews/wallet-pr-812/index.html")
  assert.equal(await routed("/assets/nope"), "/previews/wallet-pr-812/assets/nope")
  assert.equal(await routed("/assets/sqlite3.wasm"), "/previews/wallet-pr-812/assets/sqlite3.wasm")
  assert.equal(await routed("/svc/usage/events"), "/svc/usage/events")
})
