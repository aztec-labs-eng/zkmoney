// The apex function under node's test runner, the template rendered as Terraform would. Run from the
// repo root: node --test iac/modules/apex-tier/function/apex-site.test.mjs
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import vm from "node:vm"

const APEX = "https://staging.zk.money"
const WALLET = "https://wallet.staging.zk.money"
const TO = "0x12f61AB980C463C3eCf53fAD0611eA385d15B866"

const source = readFileSync(new URL("./apex-site.js", import.meta.url), "utf8")
  .replace("${wallet_origin}", WALLET)
  .replace("${apex_origin}", APEX)
  .replace("${well_known}", "{}")
const context = {}
vm.createContext(context)
vm.runInContext(`${source}\nthis.handler = handler;`, context)

/** The function's answer to `/d` with `fields` in the query, encoded as a browser sends them. */
function share(fields, method = "GET", host = "staging.zk.money") {
  const querystring = Object.fromEntries(
    Object.entries(fields).map(([name, value]) => [name, { value: encodeURIComponent(value) }]),
  )
  const headers = { host: { value: host } }
  return context.handler({ request: { method, uri: "/d", querystring, headers } })
}

const metas = (html) =>
  Object.fromEntries(
    [...html.matchAll(/<meta (?:property|name)="([^"]+)" content="([^"]*)" \/>/g)].map(([, k, v]) => [k, v]),
  )

test("writes the player card for the link's query, and the wallet link beside it", () => {
  const response = share({ to: TO, title: "Café & Co", terms: "https://example.org/t", amount: "50", d: "x" })
  assert.equal(response.statusCode, 200)
  const query = `to=${TO}&amp;title=Caf%C3%A9%20%26%20Co&amp;terms=https%3A%2F%2Fexample.org%2Ft&amp;amount=50`
  const card = metas(response.body)
  assert.equal(card["twitter:card"], "player")
  assert.equal(card["twitter:player"], `${APEX}/xcard/donate/index.html?${query}`)
  assert.equal(card["twitter:image"], `${APEX}/xcard/donate-poster.png`)
  assert.match(response.body, new RegExp(`href="${WALLET}/d\\?${query.replace(/[.?]/g, "\\$&")}"`))
  assert.equal(share({ to: TO, title: "SEAL" }, "HEAD").body, "")
  assert.match(share({ to: TO }).body, new RegExp(`/xcard/donate/index\\.html\\?to=${TO}"`))
  const www = share({ to: TO, title: "SEAL" }, "GET", "www.staging.zk.money")
  assert.equal(www.statusCode, 301)
  assert.equal(www.headers.location.value, `${APEX}/d?to=${TO}&title=SEAL`)
})

test("answers 404 to a query that can't be a link, and never templates raw input", () => {
  for (const fields of [{}, { title: "SEAL" }, { to: "0x1234", title: "SEAL" }, { to: TO, title: "t".repeat(65) }])
    assert.equal(share(fields).statusCode, 404)
  const hostile = share({ to: TO, title: '"><script>x</script>', amount: '5"><b>' })
  assert.doesNotMatch(hostile.body, /<script>x|<b>/)
  assert.doesNotMatch(metas(hostile.body)["twitter:player"], /amount=/)
})
