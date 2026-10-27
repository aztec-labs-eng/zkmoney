import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import vm from "node:vm"
import { describe, expect, it } from "vitest"

const html = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../index.html"),
  "utf-8",
)
const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]

/** Where the page sends a visit to `href` that arrived from `referrer`, or null for none. */
function hop(href: string, referrer = ""): string | null {
  const url = new URL(href)
  let target: string | null = null
  const location = {
    hostname: url.hostname,
    pathname: url.pathname,
    search: url.search,
    hash: url.hash,
    replace: (to: string) => {
      target = to
    },
  }
  vm.runInNewContext(script, {
    location,
    document: { referrer },
    fetch: () => Promise.resolve(),
    URL,
    URLSearchParams,
  })
  return target
}

describe("the hop to the wallet", () => {
  it.each([
    ["https://paylink.zk.money/claim#abc", "", "https://wallet.zk.money/link#abc"],
    [
      "https://paylink.zk.money/claim#abc",
      "https://t.co/xyz",
      "https://wallet.zk.money/link?ref=t.co#abc",
    ],
    [
      "https://paylink.zk.money/request?utm_source=email#abc",
      "https://t.co/xyz",
      "https://wallet.zk.money/request?utm_source=email#abc",
    ],
    [
      "https://paylink.test.zk.money/claim?utm_campaign=a#abc",
      "https://x.com/u/status/1",
      "https://wallet.staging.zk.money/link?utm_campaign=a&ref=x.com#abc",
    ],
    ["https://paylink.zk.money/claim#abc", "not a url", "https://wallet.zk.money/link#abc"],
  ])("%s from %s goes to %s", (href, referrer, target) => {
    expect(hop(href, referrer)).toBe(target)
  })

  it("stays without a fragment", () => {
    expect(hop("https://paylink.zk.money/claim", "https://t.co/xyz")).toBeNull()
  })
})
