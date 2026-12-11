// node --test iac/websites/function/desktop-download-web.test.mjs
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import vm from "node:vm"

const source = readFileSync(new URL("./desktop-download-web.js", import.meta.url), "utf8")
const context = {}
vm.createContext(context)
vm.runInContext(`${source}\nthis.handler = handler;`, context)

test("maps each request to the bucket key that holds its page", () => {
  for (const [host, uri, key] of [
    ["docs.zk.money", "/", "/docs/index.html"],
    ["download.zk.money", "/", "/index.html"],
    ["download.zk.money", "/docs/faq", "/docs/faq/index.html"],
    ["download.zk.money", "/docs/faq/", "/docs/faq/index.html"],
    ["docs.staging.zk.money", "/docs/faq", "/docs/faq/index.html"],
    ["download.zk.money", "/assets/x.js", "/assets/x.js"],
    ["docs.zk.money", "/robots.txt", "/robots.txt"],
  ]) {
    const request = { uri, headers: { host: { value: host } } }
    assert.equal(context.handler({ request }).uri, key, `${host}${uri}`)
  }
})
