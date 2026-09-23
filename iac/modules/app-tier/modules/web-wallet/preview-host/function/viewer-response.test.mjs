// node --test iac/modules/app-tier/modules/web-wallet/preview-host/function/viewer-response.test.mjs
import assert from "node:assert/strict"
import crypto from "node:crypto"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import vm from "node:vm"

const ZONE = "preview.zk.money"

function load() {
  const source = readFileSync(new URL("./viewer-response.js", import.meta.url), "utf8")
    .replace("${host_zone}", ZONE)
    .replace("import crypto from 'crypto';", "")
  const context = { crypto }
  vm.createContext(context)
  vm.runInContext(`${source}\nthis.handler = handler;`, context)
  return context.handler
}

const headers = (host, uri, response = {}) =>
  Object.fromEntries(
    Object.entries(
      load()({
        request: { uri, headers: host ? { host: { value: host } } : {}, cookies: {} },
        response: { statusCode: 200, headers: Object.fromEntries(Object.entries(response).map(([k, v]) => [k, { value: v }])), cookies: {} },
      }).headers,
    ).map(([k, v]) => [k, v.value]),
  )

test("wallet hosts get the canonical wallet's isolation headers and DENY", () => {
  for (const uri of ["/previews/wallet-pr-7/index.html", "/svc/usage"]) {
    assert.deepEqual(headers(`wallet-pr-7.${ZONE}`, uri, { "content-type": "text/html" }), {
      "content-type": "text/html",
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-embedder-policy": "require-corp",
      "permissions-policy": "camera=(self), microphone=(), geolocation=(), payment=()",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
    }, uri)
  }
})

test("the wallet bridge page is frameable by the preview zone only", () => {
  const bridge = headers(`wallet-pr-7.${ZONE}`, "/previews/wallet-pr-7/bridge.html", { "x-frame-options": "DENY" })
  assert.equal(bridge["content-security-policy"], "frame-ancestors https://*.preview.zk.money")
  assert.equal(bridge["x-frame-options"], undefined)
  assert.equal(bridge["cross-origin-embedder-policy"], "require-corp")
  assert.equal(headers(`wallet-pr-7.${ZONE}`, "/previews/wallet-pr-8/bridge.html")["x-frame-options"], "DENY")
})

test("campaign and unknown hosts pass through untouched", () => {
  for (const host of [`launch-pr-7.${ZONE}`, "d123.cloudfront.net", undefined]) {
    assert.deepEqual(headers(host, "/campaign/previews/launch-pr-7/index.html", { "content-type": "text/html" }), { "content-type": "text/html" }, String(host))
  }
})

test("a basic-auth login is remembered on every host, once, and never on an error", () => {
  const respond = (host, authorization, statusCode = 200, cookies = {}) =>
    load()({
      request: {
        uri: "/",
        headers: { host: { value: host }, ...(authorization ? { authorization: { value: authorization } } : {}) },
        cookies,
      },
      response: { statusCode, headers: {}, cookies: {} },
    }).cookies
  for (const host of [`wallet-pr-7.${ZONE}`, `launch-pr-7.${ZONE}`]) {
    const issued = respond(host, "Basic cHJldmlldzpwYXNz")
    assert.match(issued["__Host-basic-auth"].value, /^[0-9a-f]{64}$/, host)
    assert.equal(issued["__Host-basic-auth"].attributes, "Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000")
    const held = { "__Host-basic-auth": { value: issued["__Host-basic-auth"].value } }
    assert.deepEqual(respond(host, "Basic cHJldmlldzpwYXNz", 200, held), {}, host)
    assert.deepEqual(respond(host, null), {}, host)
    assert.deepEqual(respond(host, "Bearer abc"), {}, host)
    assert.deepEqual(respond(host, "Basic cHJldmlldzpwYXNz", 404), {}, host)
  }
})
