// @vitest-environment node
import { runInNewContext } from "node:vm"
import type { HtmlTagDescriptor, UserConfig } from "vite"
import { describe, expect, it } from "vitest"
import { mountProxies, parsePublicOrigin, publicOrigin, serviceMounts } from "../../serviceMounts"

const origin = "https://5173-abc123.capysandbox.net"
const mounts = {
  ...serviceMounts((_name, fallback) => fallback),
  "/svc/account": "http://localhost:5060",
  "/svc/l1": "http://127.0.0.1:8545",
  "/svc/enclave": "https://enclave.example.dev",
}

/** The page script the plugin injects, run against a fetch that records each request it sends. */
function pageFetch() {
  const tags = (
    publicOrigin(new URL(origin), mounts).transformIndexHtml as () => HtmlTagDescriptor[]
  )()
  const sent: { url: string; request: Request }[] = []
  const context = {
    location: { origin },
    Request,
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input)
      sent.push({ url, request: input instanceof Request ? input : new Request(url, init) })
      return new Response()
    },
  }
  runInNewContext(tags[0]!.children as string, context)
  return { fetch: context.fetch, sent }
}

describe("a page served at a public origin", () => {
  it.each([
    ["http://localhost:8080", "/svc/node"],
    ["http://127.0.0.1:8545/", "/svc/l1/"],
    ["http://localhost:5070/0xab/0xcd.json", "/svc/resolver/0xab/0xcd.json"],
    ["http://[::1]:8083/profiles/sandbox.json?v=1", "/svc/config/profiles/sandbox.json?v=1"],
    [new URL("http://localhost:8083/oxide/sandbox.json"), "/svc/config/oxide/sandbox.json"],
    ["http://localhost:5060/claims", "/svc/account/claims"],
    ["http://localhost:5113/vaults", "/svc/card-vaults/vaults"],
  ])("sends a request for %s to its mount on the page's origin", async (input, path) => {
    const { fetch, sent } = pageFetch()
    await fetch(input, { method: "POST", body: "{}" })
    expect(sent[0]!.url).toBe(origin + path)
    expect(sent[0]!.request.method).toBe("POST")
    expect(await sent[0]!.request.text()).toBe("{}")
  })

  it("keeps a Request's method, headers and body when it moves", async () => {
    const { fetch, sent } = pageFetch()
    await fetch(
      new Request("http://localhost:8080", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"id":1}',
      }),
    )
    const { url, request } = sent[0]!
    expect(url).toBe(origin + "/svc/node/")
    expect(request.method).toBe("POST")
    expect(request.headers.get("content-type")).toBe("application/json")
    expect(await request.text()).toBe('{"id":1}')
  })

  it.each([
    "http://localhost:50700/x",
    "http://localhost:9999/x",
    "https://localhost:8080/",
    "http://localhost.example.dev:8080/",
    "https://enclave.example.dev/rpc",
    "/svc/node",
  ])("leaves a request for %s where it was going", async (input) => {
    const { fetch, sent } = pageFetch()
    await fetch(input.startsWith("/") ? new URL(input, origin) : input)
    expect(sent[0]!.url).toBe(input.startsWith("/") ? origin + input : input)
  })
})

describe("the public origin's dev server", () => {
  it("accepts requests for the public host", () => {
    const config = (publicOrigin(new URL(origin), mounts).config as () => UserConfig)()
    expect(config.server?.allowedHosts).toEqual(["5173-abc123.capysandbox.net"])
  })
})

describe("mount proxies", () => {
  it.each([
    ["/svc/node", "/"],
    ["/svc/node?x=1", "/?x=1"],
    ["/svc/resolver/0xab/0xcd.json", "/0xab/0xcd.json"],
    ["/svc/enclave", "/"],
    // The first mount whose path starts the URL takes it, as in vite's proxy.
    ["/svc/card/cards", "/cards"],
    ["/svc/card-vaults/vaults", "/vaults"],
    ["/svc/waitlist/waitlist", "/waitlist"],
  ])("forward %s to %s on the target", (url, forwarded) => {
    const mount = Object.keys(mounts).find((path) => url.startsWith(path))!
    expect(mountProxies(mounts)[mount]!.rewrite!(url)).toBe(forwarded)
  })
})

describe("SANDBOX_PUBLIC_ORIGIN", () => {
  it("is off when unset and takes an https origin with or without a trailing slash", () => {
    expect(parsePublicOrigin("")).toBeUndefined()
    expect(parsePublicOrigin(origin)?.hostname).toBe("5173-abc123.capysandbox.net")
    expect(parsePublicOrigin("https://wallet-dev.ngrok.app:8443/")?.host).toBe(
      "wallet-dev.ngrok.app:8443",
    )
  })

  it.each([
    "http://wallet-dev.ngrok.app",
    "https://wallet-dev.ngrok.app/wallet",
    "https://wallet-dev.ngrok.app/?x=1",
    "https://user:pass@wallet-dev.ngrok.app",
    "wallet-dev.ngrok.app",
    "https://203.0.113.5",
    "https://[2001:db8::1]",
  ])("refuses %s", (raw) => {
    expect(() => parsePublicOrigin(raw)).toThrow(/SANDBOX_PUBLIC_ORIGIN/)
  })
})

describe("the control routes of the false card provider", () => {
  const withControl = (target: string) =>
    serviceMounts((name, fallback) => (name === "CARD_CONTROL_TARGET" ? target : fallback))

  it("have no mount unless CARD_CONTROL_TARGET names them", () => {
    expect(serviceMounts((_name, fallback) => fallback)).not.toHaveProperty("/svc/card-control")
  })

  it("have no mount for a page at a public origin", () => {
    const settings: Record<string, string> = {
      CARD_CONTROL_TARGET: "http://localhost:5110",
      SANDBOX_PUBLIC_ORIGIN: "https://wallet.example.com",
    }
    expect(serviceMounts((name, fallback) => settings[name] ?? fallback)).not.toHaveProperty(
      "/svc/card-control",
    )
  })

  it("are mounted before /svc/card, which also starts their path", () => {
    const paths = Object.keys(withControl("http://localhost:5110"))
    expect(paths).toContain("/svc/card-control")
    expect(paths.indexOf("/svc/card-control")).toBeLessThan(paths.indexOf("/svc/card"))
  })
})
