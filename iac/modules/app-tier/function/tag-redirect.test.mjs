import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import vm from "node:vm"

const source = readFileSync(new URL("./tag-redirect.js.tftpl", import.meta.url), "utf8").replace(
  "${zone}",
  "zk.money",
)
const context = vm.createContext({})
vm.runInContext(`${source}\nthis.handler = handler;`, context)

const visit = (host, uri, method = "GET", querystring = {}) =>
  context.handler({ request: { method, uri, querystring, headers: { host: { value: host } } } })

test("the campaign hosts send every page to the wallet with the invite link's code or tag", () => {
  for (const [host, uri, query] of [
    ["launch.zk.money", "/", ""],
    ["launch.zk.money", "/leaderboard", ""],
    ["launch.zk.money", "/invite/k7mv2xq", "?invite=k7mv2xq"],
    ["launch.zk.money", "/invite/@alice", "?invite=@alice"],
    ["invite.zk.money", "/", ""],
    ["invite.zk.money", "/k7mv2xq", "?invite=k7mv2xq"],
    ["invite.zk.money", "/@HonkGoose", "?invite=@HonkGoose"],
    ["invite.zk.money", "/%40alice", "?invite=@alice"],
    ["invite.zk.money", "/not-a-link", ""],
    ["INVITE.zk.money", "/@chrs999", "?invite=@chrs999"],
  ]) {
    const response = visit(host, uri)
    assert.equal(response.statusCode, 302, host + uri)
    assert.equal(response.headers.location.value, `https://wallet.zk.money/${query}`, host + uri)
  }
})

test("utm tags ride every redirect, after an invite code", () => {
  const utm = { utm_source: { value: "x-post" }, fbclid: { value: "1" } }
  for (const [host, uri, location] of [
    ["invite.zk.money", "/k7mv2xq", "https://wallet.zk.money/?invite=k7mv2xq&utm_source=x-post"],
    ["launch.zk.money", "/", "https://wallet.zk.money/?utm_source=x-post"],
    ["alice.zk.money", "/", "https://wallet.zk.money/pay/alice?utm_source=x-post"],
  ]) {
    assert.equal(visit(host, uri, "GET", utm).headers.location.value, location, host + uri)
  }
})
