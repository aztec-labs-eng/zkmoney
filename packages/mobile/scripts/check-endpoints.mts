#!/usr/bin/env node
// Checks, before a release, that each endpoint the wallet page calls from its own origin answers
// the app: the L1 RPC, the Aztec node with the page's key, the config profile, the Oxide manifest,
// the account service and the usage proxy, each from the iOS and the Android page's origin. A
// problem names the endpoint's host and the origin, never a URL or a key
// (packages/mobile/README.md#check-a-page-before-a-release).
//
//   node scripts/check-endpoints.mts --page ../mobile-engine/dist   the values a built page baked in
//   node scripts/check-endpoints.mts                                this shell's VITE_* variables
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

/** Where the page runs: the iOS app's scheme handler, and Android's asset loader. */
const APP_ORIGINS = ["zkm-engine://app", "https://appassets.androidplatform.net"]

/**
 * The narrowest range the page's log scans read in one `eth_getLogs` (the sdk's
 * `L1_LOG_RANGE_BLOCKS`): they ask for a wider window whole first, and read it in ranges this wide
 * when the RPC refuses it.
 */
const LOG_RANGE_BLOCKS = 10_000n

const TIMEOUT_MS = 20_000

/** The longest line a check reports, so a provider's long message stays readable. */
const LONGEST_LINE = 400

/** The page's build settings this check needs, under mobile-engine's `EngineConfig` names. */
interface PageSettings {
  profileUrl?: string
  expectedProfileId?: string
  /** Read in place of the profile's L1 RPC. */
  l1RpcUrl?: string
  nodeApiKey?: string
  usageUrl?: string
}

type Env = Record<string, string | undefined>

/** As mobile-engine's `readEngineConfig` reads them. */
function pageSettings(env: Env): PageSettings {
  return {
    profileUrl: env.VITE_CONFIG_PROFILE_URL || undefined,
    expectedProfileId: env.VITE_CONFIG_EXPECTED_PROFILE_ID || undefined,
    l1RpcUrl: env.VITE_L1_RPC_URL || undefined,
    nodeApiKey: env.VITE_NODE_API_KEY || undefined,
    usageUrl: env.VITE_ZKMONEY_API_URL?.replace(/\/$/, "") || undefined,
  }
}

/** The `VITE_*` values a built page holds: Vite writes `import.meta.env` into a script as an object literal. */
function bakedEnv(scripts: readonly string[]): Env {
  const env: Env = {}
  for (const script of scripts) {
    for (const [, name, quoted] of script.matchAll(/\b(VITE_[A-Z0-9_]+):(`[^`]*`|"[^"]*")/g)) {
      const value = quoted.slice(1, -1)
      if (env[name] !== undefined && env[name] !== value)
        throw new Error(`The page holds two values of ${name}`)
      env[name] = value
    }
  }
  return env
}

function readPage(dir: string): Env {
  const assets = join(dir, "assets")
  if (!existsSync(join(dir, "index.html")) || !existsSync(assets))
    throw new Error(`No built page at ${dir}`)
  const scripts = readdirSync(assets).filter((file) => file.endsWith(".js"))
  return bakedEnv(scripts.map((file) => readFileSync(join(assets, file), "utf8")))
}

/** The values no log may show: the node key, and the L1 RPC's URL with each part of it that may hold a key. */
function secretsOf(settings: PageSettings): string[] {
  const secrets = settings.nodeApiKey ? [settings.nodeApiKey] : []
  if (settings.l1RpcUrl) {
    secrets.push(settings.l1RpcUrl)
    if (URL.canParse(settings.l1RpcUrl)) {
      const url = new URL(settings.l1RpcUrl)
      const parts = [
        ...url.pathname.split("/"),
        ...url.searchParams.values(),
        url.username,
        url.password,
      ]
      secrets.push(...parts.filter((part) => part.length >= 8))
    }
  }
  return secrets
}

/** The first block the page's log scans read from, and a portal to filter that read by. */
interface LogScanStart {
  block: bigint
  portal: string
}

/**
 * The first block of the earliest deployment the manifest lists on the profile's rollup, as
 * front-core's `rollupScanFloor` (`src/oxide/deploymentScanRange.ts`) reads it. The deposit replay
 * starts at the pinned deployment's first block, which is never earlier.
 */
function logScanStart(
  manifest: unknown,
  pin: { portal: string; rollupVersion: string },
): LogScanStart {
  const deployments =
    isRecord(manifest) && Array.isArray(manifest.deployments) ? manifest.deployments : []
  // A schema 5 deployment lists its bridges, and each reads as the deployment's fields plus its own,
  // as core's `oxideManifestGroups` flattens them.
  const entries = deployments.filter(isRecord).flatMap((deployment) => {
    const { bridges, ...shared } = deployment
    return Array.isArray(bridges)
      ? bridges.filter(isRecord).map((bridge) => ({ ...shared, ...bridge }))
      : [deployment]
  })
  const pinned = entries.find(
    (entry) => String(entry.portal).toLowerCase() === pin.portal.toLowerCase(),
  )
  if (!pinned) throw new Error(`it lists no deployment for the profile's portal ${pin.portal}`)
  if (pinned.deployedAtBlock === undefined)
    throw new Error(`its entry for the profile's portal ${pin.portal} names no deployedAtBlock`)
  let start: LogScanStart | undefined
  for (const entry of entries) {
    if (String(entry.rollupVersion) !== pin.rollupVersion || entry.deployedAtBlock === undefined)
      continue
    const block = BigInt(String(entry.deployedAtBlock))
    if (!start || block < start.block) start = { block, portal: String(entry.portal) }
  }
  return start ?? { block: BigInt(String(pinned.deployedAtBlock)), portal: pin.portal }
}

type Level = "ok" | "warning" | "error"

interface Deps {
  fetch: typeof fetch
  report: (level: Level, text: string) => void
  /** Before the one retry of a request that failed, was rate limited or answered 5xx. */
  retryDelayMs?: number
}

interface Answer {
  status: number
  headers: Headers
  body: string
}

/** The answer to a request, or why none came. */
async function ask(deps: Deps, url: string, init: RequestInit): Promise<Answer | string> {
  for (let attempt = 1; ; attempt++) {
    let answer: Answer | string
    try {
      const response = await deps.fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })
      answer = { status: response.status, headers: response.headers, body: await response.text() }
    } catch (error) {
      // Named by its cause's code, such as ENOTFOUND, since undici's message can name the URL.
      const code = (error as { cause?: { code?: unknown } }).cause?.code
      answer =
        error instanceof Error && error.name === "TimeoutError"
          ? `no answer within ${TIMEOUT_MS / 1000} s`
          : `no answer (${typeof code === "string" ? code : "the request failed"})`
    }
    const transient =
      typeof answer === "string" ||
      answer.status >= 500 ||
      answer.status === 429 ||
      rateLimited(answer.body)
    if (!transient || attempt === 2) return answer
    await new Promise((settle) => setTimeout(settle, deps.retryDelayMs ?? 2_000))
  }
}

/** A JSON-RPC error a provider's rate limit answers with over HTTP 200, which viem retries. */
function rateLimited(body: string): boolean {
  const parsed = parseJson(body)
  return (Array.isArray(parsed) ? parsed : [parsed]).some(
    (item) => isRecord(item) && isRecord(item.error) && item.error.code === -32005,
  )
}

/** zk.money's edge refuses some regions outright, whatever the origin, so its answer there says nothing of the app's. */
const regionRefused = (answer: Answer) =>
  answer.status === 403 && /not available in your country or region/i.test(answer.body)

function corsProblem(answer: Answer, origin: string): string | undefined {
  const allowed = answer.headers.get("access-control-allow-origin")
  if (allowed === "*" || allowed === origin) return undefined
  return allowed ? `Access-Control-Allow-Origin ${allowed}` : "no Access-Control-Allow-Origin"
}

/** What keeps the page from reading `answer`, the response to a request it sends. */
function responseProblem(answer: Answer, origin: string): string | undefined {
  const cors = corsProblem(answer, origin)
  if (answer.status !== 200) {
    const said = rpcErrorMessage(answer.body)
    return `answered ${answer.status}${cors ? ` with ${cors}` : ""}${said ? `: ${said}` : ""}`
  }
  return cors && `answered 200 with ${cors}, which the page can't read`
}

/** What keeps a browser from sending a request after this preflight `answer`. */
function preflightProblem(
  answer: Answer,
  origin: string,
  headers: readonly string[],
): string | undefined {
  const cors = corsProblem(answer, origin)
  if (answer.status < 200 || answer.status > 299)
    return `answered ${answer.status}${cors ? ` with ${cors}` : ""}`
  if (cors) return `answered with ${cors}`
  const allowed = (answer.headers.get("access-control-allow-headers") ?? "")
    .toLowerCase()
    .split(",")
    .map((header) => header.trim())
  const missing = headers.filter((header) => !allowed.includes(header) && !allowed.includes("*"))
  return missing.length ? `allows no ${missing.join(" or ")} header` : undefined
}

/** The JSON-RPC result in `answer`, or what is wrong with it. */
function rpcResult(answer: Answer, origin: string): { result: unknown } | { problem: string } {
  const problem = responseProblem(answer, origin)
  if (problem) return { problem }
  return rpcItem(parseJson(answer.body))
}

/** The results of a batch in the order of `ids`, or what is wrong with it. */
function rpcBatch(
  answer: Answer,
  origin: string,
  ids: readonly number[],
): { results: unknown[] } | { problem: string } {
  const problem = responseProblem(answer, origin)
  if (problem) return { problem }
  const body = parseJson(answer.body)
  if (!Array.isArray(body))
    return {
      problem: `answered the batch with ${rpcErrorMessage(answer.body) ?? "no list of responses"}`,
    }
  const results: unknown[] = []
  for (const id of ids) {
    const item = rpcItem(body.find((entry) => isRecord(entry) && entry.id === id))
    if ("problem" in item) return { problem: `request ${id} of the batch ${item.problem}` }
    results.push(item.result)
  }
  return { results }
}

function rpcItem(item: unknown): { result: unknown } | { problem: string } {
  if (!isRecord(item)) return { problem: "answered with no JSON-RPC response" }
  if (item.error !== undefined) return { problem: `answered the error ${errorText(item.error)}` }
  if (!("result" in item)) return { problem: "answered with no result" }
  return { result: item.result }
}

function rpcErrorMessage(body: string): string | undefined {
  const parsed = parseJson(body)
  return isRecord(parsed) && parsed.error !== undefined ? errorText(parsed.error) : undefined
}

const errorText = (error: unknown) =>
  `"${
    isRecord(error) && typeof error.message === "string" ? error.message : JSON.stringify(error)
  }"`

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

const hex = (value: bigint | number) => `0x${value.toString(16)}`

const rpc = (id: number, method: string, params: unknown[] = []) => ({
  jsonrpc: "2.0",
  id,
  method,
  params,
})

/**
 * Sends each endpoint the page calls from its own origin a request the page sends it, from each of
 * the app's origins, and reports each answer with `secrets` hidden and on one line. Resolves to how
 * many checks ran, failed, and warned.
 */
async function checkEndpoints(
  settings: PageSettings,
  secrets: readonly string[],
  deps: Deps,
): Promise<{ checks: number; failed: number; warned: number }> {
  const tally = { checks: 0, failed: 0, warned: 0 }
  // Longest first, so the L1 RPC's whole URL goes before the parts of it.
  const hidden = [...secrets].sort((a, b) => b.length - a.length)
  const report = (level: Level, text: string) => {
    tally.checks++
    if (level === "error") tally.failed++
    if (level === "warning") tally.warned++
    // A provider's message can echo the request's URL, hold a line break, or run long. The secrets
    // go before the cut, which would otherwise leave part of one that no longer matches.
    const shown = hidden.reduce((line, secret) => line.replaceAll(secret, "***"), text)
    deps.report(level, shown.replace(/\s*[\r\n]+\s*/g, " ").slice(0, LONGEST_LINE))
  }
  const host = (url: string) => (URL.canParse(url) ? new URL(url).host : "(not a URL)")

  /** Sends `url` a request from each origin, and reports what `judge` makes of each answer. Resolves to the answers it passed. */
  async function fromEachOrigin(
    endpoint: string,
    url: string,
    what: string,
    init: (origin: string) => RequestInit,
    judge: (answer: Answer, origin: string) => string | undefined,
    /** How a problem with this endpoint counts. */
    problemLevel: Level = "error",
  ): Promise<Answer[]> {
    const passed: Answer[] = []
    for (const origin of APP_ORIGINS) {
      const where = `${endpoint} ${host(url)}, ${what}, from ${origin}`
      const answer = await ask(deps, url, init(origin))
      if (typeof answer === "string") {
        report(problemLevel, `${where}: ${answer}`)
      } else if (regionRefused(answer)) {
        report(
          "warning",
          `${where}: refuses this machine's region, so it can't be checked from here`,
        )
      } else {
        const problem = judge(answer, origin)
        report(problem ? problemLevel : "ok", problem ? `${where}: ${problem}` : where)
        if (!problem) passed.push(answer)
      }
    }
    return passed
  }

  /** As `fromEachOrigin`, with `accept` reading a value from each answer. Resolves to the last value read. */
  async function readFromEachOrigin<T>(
    endpoint: string,
    url: string,
    what: string,
    init: (origin: string) => RequestInit,
    accept: (answer: Answer, origin: string) => { value: T } | { problem: string },
  ): Promise<T | undefined> {
    let value: T | undefined
    await fromEachOrigin(endpoint, url, what, init, (answer, origin) => {
      const outcome = accept(answer, origin)
      if ("problem" in outcome) return outcome.problem
      value = outcome.value
      return undefined
    })
    return value
  }

  const get = (origin: string): RequestInit => ({ headers: { origin, accept: "application/json" } })
  const preflight =
    (headers: string[]) =>
    (origin: string): RequestInit => ({
      method: "OPTIONS",
      headers: {
        origin,
        "access-control-request-method": "POST",
        "access-control-request-headers": headers.join(","),
      },
    })
  const post =
    (body: unknown, headers: Record<string, string> = {}) =>
    (origin: string): RequestInit => ({
      method: "POST",
      headers: { origin, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    })

  if (!settings.profileUrl) {
    report("error", "Config profile: the page names none (VITE_CONFIG_PROFILE_URL)")
    return tally
  }
  const [profileAnswer] = await fromEachOrigin(
    "Config profile",
    settings.profileUrl,
    "GET",
    get,
    responseProblem,
  )
  if (!profileAnswer) return tally
  const profileAt = `Config profile ${host(settings.profileUrl)}`
  const profile = parseJson(profileAnswer.body)
  if (!isRecord(profile)) {
    report("error", `${profileAt}: answered with no JSON document`)
    return tally
  }
  if (settings.expectedProfileId && profile.profileId !== settings.expectedProfileId) {
    report(
      "error",
      `${profileAt}: is "${profile.profileId}", and the page expects "${settings.expectedProfileId}"`,
    )
    return tally
  }
  const shared = isRecord(profile.shared) ? profile.shared : {}
  const versions = isRecord(profile.versions) ? profile.versions : {}
  const current = versions[String(profile.current)]
  const version = isRecord(current) ? current : {}
  const oxide = isRecord(version.oxide) ? version.oxide : {}
  const named = (value: unknown, name: string): string | undefined => {
    if (typeof value === "string" && value) return value
    report("error", `${profileAt}: its current version names no ${name}`)
    return undefined
  }

  let scanStart: LogScanStart | undefined
  const manifestUrl = named(oxide.manifestUrl, "oxide.manifestUrl")
  const portal = named(oxide.portal, "oxide.portal")
  if (manifestUrl) {
    const [manifestAnswer] = await fromEachOrigin(
      "Oxide manifest",
      manifestUrl,
      "GET",
      get,
      responseProblem,
    )
    if (manifestAnswer && portal) {
      try {
        scanStart = logScanStart(parseJson(manifestAnswer.body), {
          portal,
          rollupVersion: String(shared.rollupVersion),
        })
      } catch (error) {
        report("error", `Oxide manifest ${host(manifestUrl)}: ${(error as Error).message}`)
      }
    }
  }

  const l1RpcUrl = settings.l1RpcUrl ?? named(version.l1RpcUrl, "l1RpcUrl")
  if (l1RpcUrl) {
    const endpoint = "L1 RPC"
    await fromEachOrigin(
      endpoint,
      l1RpcUrl,
      "CORS preflight",
      preflight(["content-type"]),
      (answer, origin) => preflightProblem(answer, origin, ["content-type"]),
    )
    const chainId = typeof shared.l1ChainId === "number" ? hex(shared.l1ChainId) : undefined
    await readFromEachOrigin(
      endpoint,
      l1RpcUrl,
      "eth_chainId",
      post(rpc(1, "eth_chainId")),
      (answer, origin) => {
        const outcome = rpcResult(answer, origin)
        if ("problem" in outcome) return outcome
        if (chainId && outcome.result !== chainId)
          return {
            problem: `is on chain ${String(outcome.result)}, and the profile's L1 is ${chainId}`,
          }
        return { value: outcome.result }
      },
    )
    // viem batches the page's L1 requests.
    const head = await readFromEachOrigin(
      endpoint,
      l1RpcUrl,
      "batched request",
      post([rpc(1, "eth_chainId"), rpc(2, "eth_blockNumber")]),
      (answer, origin) => {
        const outcome = rpcBatch(answer, origin, [1, 2])
        if ("problem" in outcome) return outcome
        const block = outcome.results[1]
        return typeof block === "string" && /^0x[0-9a-f]+$/i.test(block)
          ? { value: BigInt(block) }
          : { problem: "named no head block" }
      },
    )
    if (!scanStart) {
      report(
        "error",
        `${endpoint} ${host(
          l1RpcUrl,
        )}, eth_getLogs: no block to start from, since the Oxide manifest gave none`,
      )
    } else if (head !== undefined && head < scanStart.block) {
      report(
        "error",
        `${endpoint} ${host(l1RpcUrl)}, eth_getLogs: its head block ${head} comes before block ${
          scanStart.block
        }, where the page's log scans start`,
      )
    } else {
      const last = scanStart.block + LOG_RANGE_BLOCKS - 1n
      const toBlock = head !== undefined && head < last ? head : last
      const filter = {
        address: scanStart.portal,
        fromBlock: hex(scanStart.block),
        toBlock: hex(toBlock),
      }
      await readFromEachOrigin(
        endpoint,
        l1RpcUrl,
        `eth_getLogs over blocks ${scanStart.block} to ${toBlock}`,
        post(rpc(1, "eth_getLogs", [filter])),
        (answer, origin) => {
          const outcome = rpcResult(answer, origin)
          if ("problem" in outcome) return outcome
          return Array.isArray(outcome.result)
            ? { value: outcome.result }
            : { problem: "answered with no list of logs" }
        },
      )
    }
  }

  const nodeUrl = named(version.nodeUrl, "nodeUrl")
  if (nodeUrl) {
    const headers = settings.nodeApiKey ? ["content-type", "x-api-key"] : ["content-type"]
    await fromEachOrigin(
      "Aztec node",
      nodeUrl,
      "CORS preflight",
      preflight(headers),
      (answer, origin) => preflightProblem(answer, origin, headers),
    )
    const key: Record<string, string> = settings.nodeApiKey
      ? { "x-api-key": settings.nodeApiKey }
      : {}
    await readFromEachOrigin(
      "Aztec node",
      nodeUrl,
      "node_getNodeInfo",
      post(rpc(1, "node_getNodeInfo"), key),
      (answer, origin) => {
        const outcome = rpcResult(answer, origin)
        if ("problem" in outcome) return outcome
        return isRecord(outcome.result)
          ? { value: outcome.result }
          : { problem: "answered with no node info" }
      },
    )
  }

  const accountServiceUrl = named(version.accountServiceUrl, "accountServiceUrl")
  if (accountServiceUrl) {
    // The page's sign-up posts JSON here, and signs its gated POSTs in a header, so each of its POSTs
    // waits on this preflight.
    const headers = ["content-type", "x-obsidion-bootstrap-signature"]
    await fromEachOrigin(
      "Account service",
      `${accountServiceUrl.replace(/\/$/, "")}/domain/sign`,
      "CORS preflight",
      preflight(headers),
      (answer, origin) => preflightProblem(answer, origin, headers),
    )
  }

  if (settings.usageUrl) {
    // The page posts its JSON as text/plain, which never preflights. The API refuses an event with
    // no name with 400, and stores nothing. A refused event loses usage data and error reports but
    // leaves the app working, so a problem here only warns until production's usage proxy names the
    // app's origins (#4641). Make it an error once #4641 is live in production.
    await fromEachOrigin(
      "Usage proxy",
      `${settings.usageUrl}/events`,
      "text/plain POST",
      (origin) => ({
        method: "POST",
        headers: { origin, "content-type": "text/plain" },
        body: "{}",
      }),
      (answer, origin) => {
        const cors = corsProblem(answer, origin)
        if (answer.status >= 500) return `answered ${answer.status}${cors ? ` with ${cors}` : ""}`
        return (
          cors &&
          `answered ${answer.status} with ${cors}, so the page can't read whether a report arrived`
        )
      },
      "warning",
    )
  } else {
    report(
      "warning",
      "Usage proxy: the page names none (VITE_ZKMONEY_API_URL), so it sends no usage data or reports",
    )
  }

  return tally
}

/** What the check reads and writes outside itself. */
export interface Io {
  fetch: typeof fetch
  /** Prints one line of the check's output. */
  log: (line: string) => void
  /** The shell's variables: `GITHUB_ACTIONS`, and the page's `VITE_*` settings when no page is named. */
  env: Env
  /** Before the one retry of a request that failed, was rate limited or answered 5xx. */
  retryDelayMs?: number
}

/** Checks the page that the command line's `args` name, and resolves to the exit code. */
export async function main(args: string[], io: Io): Promise<number> {
  const { values } = parseArgs({ args, options: { page: { type: "string" } } })
  const settings = pageSettings(values.page ? readPage(values.page) : io.env)
  const secrets = secretsOf(settings)
  const actions = io.env.GITHUB_ACTIONS === "true"
  if (actions) for (const secret of secrets) io.log(`::add-mask::${secret}`)
  const { checks, failed, warned } = await checkEndpoints(settings, secrets, {
    fetch: io.fetch,
    retryDelayMs: io.retryDelayMs,
    report: (level, text) =>
      io.log(
        level === "ok"
          ? `ok: ${text}`
          : actions
          ? `::${level}::${text.replaceAll("%", "%25")}`
          : `${level}: ${text}`,
      ),
  })
  io.log(
    failed
      ? `${failed} of ${checks} checks failed.`
      : warned
      ? `${checks - warned} checks passed, with ${warned} warnings.`
      : `All ${checks} checks passed.`,
  )
  return failed ? 1 : 0
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  process.exitCode = await main(process.argv.slice(2), {
    fetch,
    log: (line) => console.log(line),
    env: process.env,
  })
