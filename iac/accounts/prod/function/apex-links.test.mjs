// The apex function under node's test runner. Run from the repo root:
//   node --test iac/accounts/prod/function/apex-links.test.mjs
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import vm from "node:vm"

function load() {
  const context = {}
  vm.createContext(context)
  const source = readFileSync(new URL("./apex-links.js", import.meta.url), "utf8")
  vm.runInContext(`${source}\nthis.handler = handler;`, context)
  return context.handler
}

const event = (uri, method = "GET") => ({ request: { uri, method, headers: {} } })

test("short links redirect to the wallet's pages", () => {
  const handler = load()
  for (const [uri, page] of [
    ["/p", "/link"],
    ["/r", "/request"],
    ["/connect", "/connect"],
    ["/pay/river", "/pay/river"],
  ]) {
    for (const method of ["GET", "HEAD"]) {
      const res = handler(event(uri, method))
      assert.equal(res.statusCode, 302, `${method} ${uri}`)
      assert.equal(res.headers.location.value, `https://wallet.zk.money${page}`)
    }
  }
})

test("short links carry utm tags and nothing else", () => {
  const handler = load()
  const res = handler({
    request: {
      uri: "/r",
      method: "GET",
      headers: {},
      querystring: { utm_source: { value: "email" }, ref: { value: "x" } },
    },
  })
  assert.equal(res.headers.location.value, "https://wallet.zk.money/request?utm_source=email")
})

test("everything else passes to the site", () => {
  const handler = load()
  for (const [uri, method] of [
    ["/", "GET"],
    ["/about", "GET"],
    ["/p/extra", "GET"],
    ["/pay/a/b", "GET"],
    ["/p", "POST"],
  ]) {
    const req = event(uri, method)
    assert.equal(handler(req), req.request, `${method} ${uri}`)
  }
})
