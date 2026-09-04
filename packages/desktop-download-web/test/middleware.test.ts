import { describe, expect, it } from "vitest"
import { config, gate } from "../middleware"

const ENV = { BASIC_AUTH_USER: "reader", BASIC_AUTH_PASS: "open:sesame" }

/** Every kind of path the deployment serves: page, doc, hashed asset, static file, unknown. */
const PATHS = [
  "/",
  "/docs",
  "/docs/guides",
  "/docs/guides/",
  "/docs/desktop",
  "/assets/index-Bjl6K9NG.js",
  "/assets/index-Bjl6K9NG.css",
  "/favicon.svg",
  "/anything-else",
]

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
  it("carries no matcher, so it runs on every request, on the Node.js runtime", () => {
    expect(config).toEqual({ runtime: "nodejs" })
  })
})

describe("which paths are gated", () => {
  it("challenges every path, the download page and the asset bundle included", async () => {
    for (const path of PATHS) await expectChallenge(gate(request(path), ENV))
  })

  it("opens every path for the configured pair", async () => {
    const right = basic(ENV.BASIC_AUTH_USER, ENV.BASIC_AUTH_PASS)
    for (const path of PATHS) expect(await gate(request(path, right), ENV)).toBeUndefined()
  })
})

describe("credentials", () => {
  const right = basic(ENV.BASIC_AUTH_USER, ENV.BASIC_AUTH_PASS)

  it("fails closed when either variable is unset or empty", async () => {
    await expectChallenge(gate(request("/", right), { BASIC_AUTH_PASS: ENV.BASIC_AUTH_PASS }))
    await expectChallenge(gate(request("/", right), { BASIC_AUTH_USER: ENV.BASIC_AUTH_USER }))
    await expectChallenge(gate(request("/", right), { ...ENV, BASIC_AUTH_USER: "" }))
    await expectChallenge(gate(request("/", right), { ...ENV, BASIC_AUTH_PASS: "" }))
    await expectChallenge(gate(request("/", right), {}))
  })

  it("challenges a missing header", async () => {
    await expectChallenge(gate(request("/"), ENV))
  })

  it("challenges a wrong user, a wrong password, or both", async () => {
    await expectChallenge(gate(request("/", basic("writer", ENV.BASIC_AUTH_PASS)), ENV))
    await expectChallenge(gate(request("/", basic(ENV.BASIC_AUTH_USER, "nope")), ENV))
    await expectChallenge(gate(request("/", basic("writer", "nope")), ENV))
  })

  it("matches the scheme case-insensitively and rejects other schemes", async () => {
    expect(await gate(request("/", right.replace(/^Basic/, "basic")), ENV)).toBeUndefined()
    await expectChallenge(gate(request("/", right.replace(/^Basic/, "Bearer")), ENV))
  })

  it("rejects a token outside the base64 alphabet, or without a colon", async () => {
    await expectChallenge(gate(request("/", "Basic not!base64"), ENV))
    await expectChallenge(
      gate(request("/", `Basic ${Buffer.from("readeropen").toString("base64")}`), ENV),
    )
  })

  it("splits on the first colon, so a password may contain colons", async () => {
    const header = basic("reader", "open:sesame")
    expect(await gate(request("/", header), ENV)).toBeUndefined()
    const colonInUser = { BASIC_AUTH_USER: "reader:open", BASIC_AUTH_PASS: "sesame" }
    await expectChallenge(gate(request("/", header), colonInUser))
  })

  it("decodes UTF-8 credentials and rejects bytes that are not UTF-8", async () => {
    const env = { BASIC_AUTH_USER: "läser", BASIC_AUTH_PASS: "pässwörd" }
    expect(await gate(request("/", basic("läser", "pässwörd")), env)).toBeUndefined()
    const invalid = Buffer.concat([Buffer.from("reader:"), Buffer.from([0xff])]).toString("base64")
    await expectChallenge(gate(request("/", `Basic ${invalid}`), ENV))
  })
})
