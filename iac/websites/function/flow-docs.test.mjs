// node --test iac/websites/function/flow-docs.test.mjs
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import vm from "node:vm"

const source = readFileSync(new URL("./flow-docs.js", import.meta.url), "utf8").replace(
  "import cf from 'cloudfront';",
  "",
)
const PASSWORD = "Basic dGVzdDp0ZXN0"
const store = (value) => ({ kvs: () => ({ get: async () => value }) })

const ask = (cf, authorization) => {
  const context = { cf }
  vm.createContext(context)
  vm.runInContext(`${source}\nthis.handler = handler;`, context)
  const headers = authorization === undefined ? {} : { authorization: { value: authorization } }
  return context.handler({ request: { uri: "/flows/send.html", headers } })
}

test("serves a page to the right password alone", async () => {
  assert.equal((await ask(store(PASSWORD), PASSWORD)).uri, "/flows/send.html")
  for (const wrong of [undefined, "", "Basic d3Jvbmc6d3Jvbmc="]) {
    const answer = await ask(store(PASSWORD), wrong)
    assert.equal(answer.statusCode, 401)
    assert.match(answer.headers["www-authenticate"].value, /^Basic /)
  }
})

test("serves nothing while no password is set or the store does not answer", async () => {
  const down = { kvs: () => ({ get: () => Promise.reject(new Error("no such key")) }) }
  for (const cf of [store(""), store(undefined), down])
    for (const header of [undefined, "", "undefined", PASSWORD])
      assert.equal((await ask(cf, header)).statusCode, 503)
})
