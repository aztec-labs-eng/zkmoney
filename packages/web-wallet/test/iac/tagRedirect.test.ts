// @vitest-environment node
// The prod `*.zk.money` viewer function (iac/modules/app-tier/function/tag-redirect.js.tftpl), run as CloudFront runs it.
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import vm from "node:vm"
import { describe, expect, it } from "vitest"
import { MAX_TAG_LENGTH } from "@obsidion/core/constants"

const template = readFileSync(
  fileURLToPath(
    new URL("../../../../iac/modules/app-tier/function/tag-redirect.js.tftpl", import.meta.url),
  ),
  "utf8",
)

type Result = { statusCode: number; headers?: { location?: { value: string } } }

const context = vm.createContext({})
vm.runInContext(`${template.replace("${zone}", "zk.money")}\nthis.handler = handler`, context)
const handler = context.handler as (event: unknown) => Result

const request = (host: string, method = "GET", uri = "/") =>
  handler({ request: { method, uri, headers: { host: { value: host } } } })

describe("tag subdomain redirect", () => {
  it.each([
    ["river.zk.money", "https://wallet.zk.money/pay/river"],
    ["River.ZK.money", "https://wallet.zk.money/pay/river"],
    ["a.zk.money", "https://wallet.zk.money/pay/a"],
    ["honk-goose.zk.money", "https://wallet.zk.money/pay/honk-goose"],
    [
      `${"a".repeat(MAX_TAG_LENGTH)}.zk.money`,
      `https://wallet.zk.money/pay/${"a".repeat(MAX_TAG_LENGTH)}`,
    ],
    [`${"a".repeat(MAX_TAG_LENGTH + 1)}.zk.money`, "https://wallet.zk.money/"],
    ["-river.zk.money", "https://wallet.zk.money/"],
    ["bob_smith.zk.money", "https://wallet.zk.money/"],
    ["a.b.zk.money", "https://wallet.zk.money/"],
    ["zk.money.evil.example", "https://wallet.zk.money/"],
  ])("%s goes to %s", (host, location) => {
    const result = request(host)
    expect(result.statusCode).toBe(302)
    expect(result.headers?.location?.value).toBe(location)
  })

  it("drops the path", () => {
    expect(request("river.zk.money", "HEAD", "/x?y=1").headers?.location?.value).toBe(
      "https://wallet.zk.money/pay/river",
    )
  })

  it("answers only GET and HEAD", () => {
    expect(request("river.zk.money", "POST").statusCode).toBe(404)
  })
})
