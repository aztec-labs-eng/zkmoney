import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { main } from "../scripts/check-endpoints.mts"

// The suite never reaches the network: every check takes the fake fetch below.
globalThis.fetch = () => Promise.reject(new Error("the endpoint check's tests reach no network"))

const ORIGINS = ["zkm-engine://app", "https://appassets.androidplatform.net"]
const L1_KEY = "k3yOfTheL1Rpc0123456789"
const NODE_KEY = "n0deKey0123456789abcdef"
const env: Record<string, string | undefined> = {
  VITE_CONFIG_PROFILE_URL: "https://cdn.example/profiles/current.json",
  VITE_CONFIG_EXPECTED_PROFILE_ID: "staging-v6",
  VITE_L1_RPC_URL: `https://eth.example/v2/${L1_KEY}`,
  VITE_NODE_API_KEY: NODE_KEY,
  VITE_ZKMONEY_API_URL: "https://wallet.example/svc/usage/",
}

const profile = {
  profileId: "staging-v6",
  current: "0.19.0",
  shared: { l1ChainId: 11155111, rollupVersion: "679" },
  versions: {
    "0.19.0": {
      nodeUrl: "https://node.example",
      l1RpcUrl: "https://public-rpc.example",
      accountServiceUrl: "https://account.example",
      oxide: { manifestUrl: "https://cdn.example/manifest.json", portal: "0xBBbb" },
    },
  },
}

const manifest = {
  schemaVersion: "5",
  deployments: [
    { rollupVersion: "679", bridges: [{ portal: "0xaaaa", deployedAtBlock: "1000" }] },
    { rollupVersion: "679", bridges: [{ portal: "0xbbbb", deployedAtBlock: "2000" }] },
    { rollupVersion: "1", bridges: [{ portal: "0xcccc", deployedAtBlock: "5" }] },
  ],
}

interface Request {
  url: URL
  method: string
  headers: Headers
  body: unknown
}
type Handler = (request: Request) => Response | undefined

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  })

/** Endpoints that answer as zk.money's and a paid Alchemy key do, each overridable by host. */
function world(
  overrides: Record<string, Handler> = {},
  chain: { head?: string; manifest?: unknown } = {},
) {
  const requests: Request[] = []
  const fake = async (input: string | URL | globalThis.Request, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const headers = new Headers(init.headers)
    const request = {
      url,
      method: init.method ?? "GET",
      headers,
      body: init.body && JSON.parse(String(init.body)),
    }
    requests.push(request)
    const cors = { "access-control-allow-origin": headers.get("origin") ?? "" }
    const answer = overrides[url.host]?.(request)
    if (answer) return answer
    if (request.method === "OPTIONS")
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          "access-control-allow-headers": "Content-Type, X-Api-Key, X-Obsidion-Bootstrap-Signature",
        },
      })
    const rpcAnswer = (call: { id: number; method: string }) => {
      const results: Record<string, unknown> = {
        eth_chainId: "0xaa36a7",
        eth_blockNumber: chain.head ?? "0x1000000",
        eth_getLogs: [],
        node_getNodeInfo: { nodeVersion: "6.0.0" },
      }
      return { jsonrpc: "2.0", id: call.id, result: results[call.method] }
    }
    switch (url.host) {
      case "cdn.example":
        return json(
          url.pathname.startsWith("/profiles") ? profile : chain.manifest ?? manifest,
          200,
          { "access-control-allow-origin": "*" },
        )
      case "eth.example":
      case "node.example": {
        const body = request.body as
          | { id: number; method: string }
          | { id: number; method: string }[]
        // A batch's answers may come in any order.
        return json(
          Array.isArray(body) ? body.map(rpcAnswer).reverse() : rpcAnswer(body),
          200,
          cors,
        )
      }
      case "wallet.example":
        return json({ error: "invalid event" }, 400, cors)
    }
    throw new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } })
  }
  return { fetch: fake as typeof fetch, requests }
}

async function run(
  fake: ReturnType<typeof world>,
  { args = [], vars = env }: { args?: string[]; vars?: Record<string, string | undefined> } = {},
) {
  const output: string[] = []
  const code = await main(args, {
    fetch: fake.fetch,
    log: (line) => output.push(line),
    env: vars,
    retryDelayMs: 0,
  })
  const lines = (prefix: string) =>
    output.filter((line) => line.startsWith(prefix)).map((line) => line.slice(prefix.length))
  return {
    code,
    output,
    errors: lines("error: "),
    warnings: lines("warning: "),
    summary: output.at(-1),
  }
}

const logsRequest = (fake: ReturnType<typeof world>) =>
  fake.requests.find((request) => (request.body as { method?: string })?.method === "eth_getLogs")

const alchemyRefusal: Handler = (request) => {
  const origin = request.headers.get("origin") ?? ""
  // Alchemy passes the preflight and refuses the request itself.
  if (request.method === "OPTIONS")
    return new Response(null, {
      status: 200,
      headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" },
    })
  const name = origin.replace(/^[a-z-]+:\/\//, "")
  return json(
    {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: `Origin ${name} is not on whitelist.` },
    },
    403,
  )
}

test("passes a page whose endpoints all answer both of the app's origins", async () => {
  const fake = world()
  const { code, errors, summary } = await run(fake)
  assert.deepEqual(errors, [])
  assert.equal(code, 0)
  assert.equal(summary, "All 20 checks passed.")
  // 10,000 blocks from the first block of the earliest deployment on the profile's rollup.
  assert.deepEqual((logsRequest(fake)?.body as { params: unknown[] }).params, [
    { address: "0xaaaa", fromBlock: "0x3e8", toBlock: `0x${(1000 + 9999).toString(16)}` },
  ])
  const node = fake.requests.find(
    (request) => request.url.host === "node.example" && request.method === "POST",
  )
  assert.equal(node?.headers.get("x-api-key"), NODE_KEY)
  const signUp = fake.requests.find((request) => request.url.host === "account.example")
  assert.equal(
    signUp?.headers.get("access-control-request-headers"),
    "content-type,x-obsidion-bootstrap-signature",
  )
  assert.ok(fake.requests.some((request) => request.url.pathname === "/svc/usage/events"))
})

test("reads the settings a built page baked into its scripts", async (t) => {
  const pages: string[] = []
  t.after(() => pages.forEach((dir) => rmSync(dir, { recursive: true })))
  const page = (scripts: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), "check-endpoints-"))
    pages.push(dir)
    mkdirSync(join(dir, "assets"))
    writeFileSync(join(dir, "index.html"), "<!doctype html>")
    for (const [name, text] of Object.entries(scripts))
      writeFileSync(join(dir, "assets", name), text)
    return dir
  }
  const { VITE_NODE_API_KEY, ...rest } = env
  const literal = Object.entries(rest)
    .map(([name, value]) => `${name}:\`${value}\``)
    .join(",")
  const built = page({
    "index-a1.js": `var o={BASE_URL:\`/\`,DEV:!1,${literal}};const n=e.VITE_NETWORK||"sandbox";`,
    "engine-b2.js": `var p={VITE_NODE_API_KEY:"${VITE_NODE_API_KEY}"}`,
    "notes.txt": "VITE_NODE_API_KEY:`not a script`",
  })
  const fake = world()
  const { code, summary } = await run(fake, { args: ["--page", built], vars: {} })
  assert.equal(code, 0)
  assert.equal(summary, "All 20 checks passed.")
  const node = fake.requests.find(
    (request) => request.url.host === "node.example" && request.method === "POST",
  )
  assert.equal(node?.headers.get("x-api-key"), NODE_KEY)
  assert.ok(logsRequest(fake)?.url.pathname.endsWith(L1_KEY))

  const twice = page({ "a.js": '{VITE_NETWORK:"testnet"}', "b.js": '{VITE_NETWORK:"mainnet"}' })
  await assert.rejects(run(world(), { args: ["--page", twice] }), /two values of VITE_NETWORK/)
  const empty = mkdtempSync(join(tmpdir(), "check-endpoints-"))
  pages.push(empty)
  await assert.rejects(run(world(), { args: ["--page", empty] }), /No built page at/)
})

test("reads logs from the earliest deployment on the profile's rollup, up to the L1's head", async () => {
  const hex = (block: number) => `0x${block.toString(16)}`
  const flat = {
    schemaVersion: "4",
    deployments: [{ portal: "0xbbbb", rollupVersion: "679", deployedAtBlock: "7" }],
  }
  const cases = [
    {
      chain: { manifest: flat },
      logs: { address: "0xbbbb", fromBlock: hex(7), toBlock: hex(7 + 9999) },
    },
    {
      chain: { head: hex(5000) },
      logs: { address: "0xaaaa", fromBlock: hex(1000), toBlock: hex(5000) },
    },
    {
      chain: { head: hex(500) },
      errors: [
        "L1 RPC eth.example, eth_getLogs: its head block 500 comes before block 1000, where the page's log scans start",
      ],
    },
    {
      chain: { manifest: { schemaVersion: "5", deployments: [manifest.deployments[0]] } },
      errors: [
        "Oxide manifest cdn.example: it lists no deployment for the profile's portal 0xBBbb",
        "L1 RPC eth.example, eth_getLogs: no block to start from, since the Oxide manifest gave none",
      ],
    },
  ]
  for (const { chain, logs, errors = [] } of cases) {
    const fake = world({}, chain)
    const outcome = await run(fake)
    assert.deepEqual(outcome.errors, errors, JSON.stringify(chain))
    assert.deepEqual((logsRequest(fake)?.body as { params?: unknown[] })?.params, logs && [logs])
  }
})

test("fails an L1 RPC that refuses the app's origins, and masks its keys on a runner before the first request", async () => {
  const url = `https://user:password1@eth.example/v2/${L1_KEY}?dkey=another-key-1`
  const { code, output, summary } = await run(world({ "eth.example": alchemyRefusal }), {
    vars: { ...env, VITE_L1_RPC_URL: url, GITHUB_ACTIONS: "true" },
  })
  assert.equal(code, 1)
  assert.equal(summary, "6 of 20 checks failed.")
  const masks = output.filter((line) => line.startsWith("::add-mask::"))
  assert.deepEqual(output.slice(0, masks.length), masks)
  for (const secret of [NODE_KEY, url, L1_KEY, "another-key-1", "password1"])
    assert.ok(masks.includes(`::add-mask::${secret}`), secret)
  assert.ok(!masks.includes("::add-mask::v2"))
  for (const line of output.slice(masks.length)) {
    assert.ok(!line.includes(L1_KEY) && !line.includes(NODE_KEY), line)
  }
  assert.ok(
    output.includes(
      '::error::L1 RPC eth.example, eth_chainId, from zkm-engine://app: answered 403 with no Access-Control-Allow-Origin: "Origin app is not on whitelist."',
    ),
    output.join("\n"),
  )
  assert.ok(
    output.some((line) =>
      line.startsWith(
        "::error::L1 RPC eth.example, batched request, from https://appassets.androidplatform.net: answered 403",
      ),
    ),
  )
})

test("hides a key a provider's message echoes, and keeps that message on one line", async () => {
  const echo: Handler = ({ method, headers }) =>
    method === "POST"
      ? json(
          {
            jsonrpc: "2.0",
            id: 1,
            error: {
              message: `bad request\n::warning::from https://eth.example/v2/${L1_KEY} 100%`,
            },
          },
          400,
          { "access-control-allow-origin": headers.get("origin") ?? "" },
        )
      : undefined
  const { output } = await run(world({ "eth.example": echo }), {
    vars: { ...env, GITHUB_ACTIONS: "true" },
  })
  assert.ok(
    output.includes(
      '::error::L1 RPC eth.example, eth_chainId, from zkm-engine://app: answered 400: "bad request ::warning::from *** 100%25"',
    ),
    output.join("\n"),
  )
  assert.ok(!output.some((line) => line.startsWith("::warning::")))
})

test("hides a key that the cut of a long message runs through", async () => {
  const echo: Handler = ({ method, headers }) =>
    method === "POST"
      ? json({ jsonrpc: "2.0", id: 1, error: { message: `${L1_KEY} `.repeat(40) } }, 400, {
          "access-control-allow-origin": headers.get("origin") ?? "",
        })
      : undefined
  const { errors, output } = await run(world({ "eth.example": echo }))
  const chainId = errors.find((line) => line.includes("eth_chainId, from zkm-engine://app"))
  assert.ok(chainId, output.join("\n"))
  assert.ok(chainId.includes('answered 400: "*** *** ***'), chainId)
  assert.ok(chainId.length <= 400, chainId)
  assert.ok(!output.some((line) => line.includes(L1_KEY.slice(0, 4))), output.join("\n"))
})

test("fails an L1 RPC whose plan refuses a 10,000-block eth_getLogs", async () => {
  const freeTier: Handler = ({ method, body }) =>
    method === "POST" && (body as { method?: string }).method === "eth_getLogs"
      ? json(
          {
            jsonrpc: "2.0",
            id: 1,
            error: {
              code: -32600,
              message:
                "Under the Free tier plan, you can make eth_getLogs requests with up to a 10 block range.",
            },
          },
          400,
          { "access-control-allow-origin": "*" },
        )
      : undefined
  const { errors } = await run(world({ "eth.example": freeTier }))
  assert.equal(errors.length, 2)
  assert.match(
    errors[0]!,
    /^L1 RPC eth\.example, eth_getLogs over blocks 1000 to 10999, from zkm-engine:\/\/app: answered 400: "Under the Free tier plan/,
  )
})

test("fails an L1 RPC on another chain than the profile's", async () => {
  const mainnet: Handler = ({ method, body }) =>
    method === "POST" &&
    !Array.isArray(body) &&
    (body as { method?: string }).method === "eth_chainId"
      ? json({ jsonrpc: "2.0", id: 1, result: "0x1" }, 200, { "access-control-allow-origin": "*" })
      : undefined
  const { errors } = await run(world({ "eth.example": mainnet }))
  assert.deepEqual(
    errors,
    ORIGINS.map(
      (origin) =>
        `L1 RPC eth.example, eth_chainId, from ${origin}: is on chain 0x1, and the profile's L1 is 0xaa36a7`,
    ),
  )
})

test("fails an endpoint whose preflight refuses a header the page sends it", async () => {
  const cases = [
    { host: "node.example", endpoint: "Aztec node", header: "x-api-key" },
    {
      host: "account.example",
      endpoint: "Account service",
      header: "x-obsidion-bootstrap-signature",
    },
  ]
  for (const { host, endpoint, header } of cases) {
    const contentTypeOnly: Handler = ({ method, headers }) =>
      method === "OPTIONS"
        ? new Response(null, {
            status: 204,
            headers: {
              "access-control-allow-origin": headers.get("origin") ?? "",
              "access-control-allow-headers": "content-type",
            },
          })
        : undefined
    const { errors } = await run(world({ [host]: contentTypeOnly }))
    assert.deepEqual(
      errors,
      ORIGINS.map(
        (origin) =>
          `${endpoint} ${host}, CORS preflight, from ${origin}: allows no ${header} header`,
      ),
    )
  }
})

test("only warns about a usage proxy that refuses the app's origins, or an edge that refuses this machine's region", async () => {
  const regionBlock: Handler = () =>
    new Response("This application is not available in your country or region.", {
      status: 403,
      headers: { "content-type": "text/plain" },
    })
  const noOrigin: Handler = () => json({ error: "invalid event" }, 400)
  const { code, errors, warnings, summary } = await run(
    world({ "account.example": regionBlock, "wallet.example": noOrigin }),
  )
  assert.deepEqual(errors, [])
  assert.equal(code, 0)
  assert.equal(summary, "16 checks passed, with 4 warnings.")
  assert.deepEqual(warnings, [
    ...ORIGINS.map(
      (origin) =>
        `Account service account.example, CORS preflight, from ${origin}: refuses this machine's region, so it can't be checked from here`,
    ),
    ...ORIGINS.map(
      (origin) =>
        `Usage proxy wallet.example, text/plain POST, from ${origin}: answered 400 with no Access-Control-Allow-Origin, so the page can't read whether a report arrived`,
    ),
  ])
  const unreachable = await run(world(), {
    vars: { ...env, VITE_ZKMONEY_API_URL: "https://nowhere.example/svc/usage" },
  })
  assert.equal(unreachable.code, 0)
  assert.deepEqual(
    unreachable.warnings,
    ORIGINS.map(
      (origin) =>
        `Usage proxy nowhere.example, text/plain POST, from ${origin}: no answer (ENOTFOUND)`,
    ),
  )
})

test("stops at a profile the page would refuse", async () => {
  const other: Handler = ({ url }) =>
    url.pathname.startsWith("/profiles")
      ? json({ ...profile, profileId: "prod-v6" }, 200, { "access-control-allow-origin": "*" })
      : undefined
  const { summary, errors } = await run(world({ "cdn.example": other }))
  assert.equal(summary, "1 of 3 checks failed.")
  assert.deepEqual(errors, [
    'Config profile cdn.example: is "prod-v6", and the page expects "staging-v6"',
  ])
})

test("retries an endpoint once after a 5xx or a rate limit, and reports one that never answers", async () => {
  const once = (method: string, answer: () => Response): Handler => {
    let calls = 0
    return (request) => (request.method === method && ++calls === 1 ? answer() : undefined)
  }
  const limited = () =>
    json({ jsonrpc: "2.0", id: 1, error: { code: -32005, message: "rate limited" } }, 200, {
      "access-control-allow-origin": "*",
    })
  const flakes: Record<string, Handler>[] = [
    { "account.example": once("OPTIONS", () => new Response("busy", { status: 503 })) },
    { "eth.example": once("POST", limited) },
  ]
  for (const flaky of flakes) assert.deepEqual((await run(world(flaky))).errors, [])
  const refused: Handler = () => {
    throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } })
  }
  const { code, errors } = await run(world({ "account.example": refused }))
  assert.equal(code, 1)
  assert.deepEqual(
    errors,
    ORIGINS.map(
      (origin) =>
        `Account service account.example, CORS preflight, from ${origin}: no answer (ECONNREFUSED)`,
    ),
  )
})
