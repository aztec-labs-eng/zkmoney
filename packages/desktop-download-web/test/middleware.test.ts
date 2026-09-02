import { describe, expect, it } from "vitest"
import { config, gate } from "../middleware"

const ENV = { BASIC_AUTH_USER: "reader", BASIC_AUTH_PASS: "open:sesame" }

function basic(user: string, pass: string): string {
  return `Basic ${Buffer.from(`${user}:${pass}`, "utf8").toString("base64")}`
}

function request(path: string, authorization?: string): Request {
  return new Request(`https://download.zk.money${path}`, {
    headers: authorization ? { authorization } : {},
  })
}

async function expectChallenge(result: Promise<Response | undefined>): Promise<void> {
  const response = await result
  expect(response?.status).toBe(401)
  expect(response?.headers.get("www-authenticate")).toMatch(/^Basic realm="[^"]+"/)
  expect(response?.headers.get("cache-control")).toBe("no-store")
}

describe("the deployment config", () => {
  it("runs exactly on the guides path, on the Node.js runtime", () => {
    expect(config).toEqual({ matcher: ["/docs/guides(.*)"], runtime: "nodejs" })
  })
})

describe("which paths are gated", () => {
  const GATED = ["/docs/guides", "/docs/guides/", "/docs/guides///"]
  const OPEN = ["/", "/docs", "/docs/limits", "/docs/guidesx", "/docs/guides/extra", "/guide"]

  it("challenges every form of the guides path", async () => {
    for (const path of GATED) await expectChallenge(gate(request(path), ENV))
  })

  it("lets every other path through, even with no credentials configured", async () => {
    for (const path of OPEN) {
      expect(await gate(request(path), ENV)).toBeUndefined()
      expect(await gate(request(path), {})).toBeUndefined()
    }
  })
})

describe("credentials", () => {
  const right = basic(ENV.BASIC_AUTH_USER, ENV.BASIC_AUTH_PASS)

  it("accepts the configured pair", async () => {
    expect(await gate(request("/docs/guides", right), ENV)).toBeUndefined()
  })

  it("fails closed when either variable is unset or empty", async () => {
    await expectChallenge(
      gate(request("/docs/guides", right), { BASIC_AUTH_PASS: ENV.BASIC_AUTH_PASS }),
    )
    await expectChallenge(
      gate(request("/docs/guides", right), { BASIC_AUTH_USER: ENV.BASIC_AUTH_USER }),
    )
    await expectChallenge(gate(request("/docs/guides", right), { ...ENV, BASIC_AUTH_USER: "" }))
    await expectChallenge(gate(request("/docs/guides", right), { ...ENV, BASIC_AUTH_PASS: "" }))
    await expectChallenge(gate(request("/docs/guides", right), {}))
  })

  it("challenges a missing header", async () => {
    await expectChallenge(gate(request("/docs/guides"), ENV))
  })

  it("challenges a wrong user, a wrong password, or both", async () => {
    await expectChallenge(gate(request("/docs/guides", basic("writer", ENV.BASIC_AUTH_PASS)), ENV))
    await expectChallenge(gate(request("/docs/guides", basic(ENV.BASIC_AUTH_USER, "nope")), ENV))
    await expectChallenge(gate(request("/docs/guides", basic("writer", "nope")), ENV))
  })

  it("matches the scheme case-insensitively and rejects other schemes", async () => {
    const lower = right.replace(/^Basic/, "basic")
    expect(await gate(request("/docs/guides", lower), ENV)).toBeUndefined()
    await expectChallenge(gate(request("/docs/guides", right.replace(/^Basic/, "Bearer")), ENV))
  })

  it("rejects a token outside the base64 alphabet, or without a colon", async () => {
    await expectChallenge(gate(request("/docs/guides", "Basic not!base64"), ENV))
    await expectChallenge(
      gate(request("/docs/guides", `Basic ${Buffer.from("readeropen").toString("base64")}`), ENV),
    )
  })

  it("splits on the first colon, so a password may contain colons", async () => {
    const header = basic("reader", "open:sesame")
    expect(await gate(request("/docs/guides", header), ENV)).toBeUndefined()
    const colonInUser = { BASIC_AUTH_USER: "reader:open", BASIC_AUTH_PASS: "sesame" }
    await expectChallenge(gate(request("/docs/guides", header), colonInUser))
  })

  it("decodes UTF-8 credentials and rejects bytes that are not UTF-8", async () => {
    const env = { BASIC_AUTH_USER: "läser", BASIC_AUTH_PASS: "pässwörd" }
    expect(await gate(request("/docs/guides", basic("läser", "pässwörd")), env)).toBeUndefined()
    const invalid = Buffer.concat([Buffer.from("reader:"), Buffer.from([0xff])]).toString("base64")
    await expectChallenge(gate(request("/docs/guides", `Basic ${invalid}`), ENV))
  })
})
