// node --test iac/websites/function/desktop-download-web.test.mjs
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import vm from "node:vm"

const source = readFileSync(new URL("./desktop-download-web.js", import.meta.url), "utf8")
const context = {}
vm.createContext(context)
vm.runInContext(`${source}\nthis.handler = handler;`, context)

function handle(host, uri) {
  return context.handler({ request: { uri, headers: { host: { value: host } } } })
}

test("maps each docs request to the bucket key that holds its page", () => {
  for (const [host, uri, key] of [
    ["docs.zk.money", "/docs", "/docs/index.html"],
    ["docs.zk.money", "/docs/faq", "/docs/faq/index.html"],
    ["docs.zk.money", "/docs/faq/", "/docs/faq/index.html"],
    ["docs.staging.zk.money", "/docs/faq", "/docs/faq/index.html"],
    ["docs.zk.money", "/assets/x.js", "/assets/x.js"],
    ["docs.zk.money", "/robots.txt", "/robots.txt"],
  ]) {
    assert.equal(handle(host, uri).uri, key, `${host}${uri}`)
  }
})

test("redirects the root to the docs index", () => {
  for (const host of ["docs.zk.money", "docs.staging.zk.money", "d111111abcdef8.cloudfront.net"]) {
    const response = handle(host, "/")
    assert.equal(response.statusCode, 302, host)
    assert.equal(response.headers.location.value, "/docs", host)
  }
})

test("redirects the download host to the tier's docs host", () => {
  for (const [host, uri, location] of [
    ["download.zk.money", "/", "https://docs.zk.money/docs/download"],
    ["download.staging.zk.money", "/", "https://docs.staging.zk.money/docs/download"],
    ["download.zk.money", "/docs/desktop", "https://docs.zk.money/docs/desktop"],
    ["download.zk.money", "/terms", "https://docs.zk.money/terms"],
    ["download.zk.money", "/assets/x.js", "https://docs.zk.money/assets/x.js"],
  ]) {
    const response = handle(host, uri)
    assert.equal(response.statusCode, 302, `${host}${uri}`)
    assert.equal(response.headers.location.value, location, `${host}${uri}`)
  }
})
