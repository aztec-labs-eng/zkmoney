// node --test iac/modules/app-tier/modules/web-wallet/preview-host/function/viewer-response.test.mjs
import assert from "node:assert/strict"
import crypto from "node:crypto"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import vm from "node:vm"

const ZONE = "preview.zk.money"
const WALLET = `wallet-pr-7.${ZONE}`

function load() {
  const source = readFileSync(new URL("./viewer-response.js", import.meta.url), "utf8")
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

const WALLET_HEADERS = {
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-embedder-policy": "require-corp",
  "permissions-policy": "camera=(self), microphone=(), geolocation=(), payment=()",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
}

test("wallet pages get the canonical wallet's isolation headers and DENY", () => {
  for (const uri of ["/previews/wallet-pr-7/index.html", "/previews/wallet-pr-7/assets/app.js", "/svc/usage"]) {
    assert.deepEqual(headers(WALLET, uri, { "content-type": "text/html" }), {
      "content-type": "text/html",
      ...WALLET_HEADERS,
    }, uri)
  }
})

test("the campaign's pages get the campaign's headers: DENY, nosniff, no-referrer, a strict CSP, no isolation", () => {
  for (const uri of ["/previews/wallet-pr-7/launch/index.html", "/previews/wallet-pr-7/launch/assets/i.js", "/previews/wallet-pr-7/launch"]) {
    const out = headers(WALLET, uri, { "content-type": "text/html" })
    assert.equal(out["x-frame-options"], "DENY", uri)
    assert.equal(out["x-content-type-options"], "nosniff", uri)
    assert.equal(out["referrer-policy"], "no-referrer", uri)
    assert.equal(out["permissions-policy"], "camera=(), microphone=(), geolocation=(), payment=()", uri)
    assert.match(out["content-security-policy"], /^default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; /, uri)
    assert.match(out["content-security-policy"], /frame-ancestors 'none'$/, uri)
    assert.equal(out["cross-origin-opener-policy"], undefined, uri)
    assert.equal(out["cross-origin-embedder-policy"], undefined, uri)
  }
  // A wallet path that merely starts with the campaign's name is the wallet's.
  assert.deepEqual(headers(WALLET, "/previews/wallet-pr-7/launchpad", { "content-type": "text/html" }), {
    "content-type": "text/html",
    ...WALLET_HEADERS,
  })
})

test("the campaign API's answers pass through untouched", () => {
  for (const uri of ["/api/auth/get-session", "/invite/bcdfghj"]) {
    assert.deepEqual(headers(WALLET, uri, { "content-type": "application/json" }), {
      "content-type": "application/json",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
    }, uri)
  }
})

test("unknown hosts pass through untouched", () => {
  for (const host of [`launch-pr-7.${ZONE}`, "d123.cloudfront.net", undefined]) {
    assert.deepEqual(headers(host, "/previews/wallet-pr-7/index.html", { "content-type": "text/html" }), { "content-type": "text/html" }, String(host))
  }
})

test("a basic-auth login is remembered, once, and never on an error", () => {
  const respond = (host, authorization, statusCode = 200, cookies = {}) =>
    load()({
      request: {
        uri: "/",
        headers: { host: { value: host }, ...(authorization ? { authorization: { value: authorization } } : {}) },
        cookies,
      },
      response: { statusCode, headers: {}, cookies: {} },
    }).cookies
  const issued = respond(WALLET, "Basic cHJldmlldzpwYXNz")
  assert.match(issued["__Host-basic-auth"].value, /^[0-9a-f]{64}$/)
  assert.equal(issued["__Host-basic-auth"].attributes, "Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000")
  const held = { "__Host-basic-auth": { value: issued["__Host-basic-auth"].value } }
  assert.deepEqual(respond(WALLET, "Basic cHJldmlldzpwYXNz", 200, held), {})
  assert.deepEqual(respond(WALLET, null), {})
  assert.deepEqual(respond(WALLET, "Bearer abc"), {})
  assert.deepEqual(respond(WALLET, "Basic cHJldmlldzpwYXNz", 404), {})
})
