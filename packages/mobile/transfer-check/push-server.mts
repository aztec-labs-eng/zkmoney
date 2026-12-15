/*
 * TEST ONLY (branch test/transfer-check-ios-push). The push server for the iOS transfer-check. It
 * keeps the APNs token of each iPhone that turned on Settings' "Check for payments while away", and
 * on a timer sends every one a silent push, which wakes the app to run its check
 * (TransferCheck.swift). The push is blind: it carries nothing, and the server knows no account, so
 * it pushes every iPhone each time.
 *
 * TEST ONLY (branch test/transfer-check-ios-nse). With PUSH_KIND=alert it sends a visible
 * placeholder alert instead, which the app's notification service extension (TransferCheckService)
 * rewrites with what the check finds. iOS runs the extension even for an app that was force-quit.
 *
 * README.md, "Wake the app with a silent push", says how to run it. Node 24 runs it as it is.
 */
import { createPrivateKey, sign } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { connect, type ClientHttp2Session } from "node:http2"
import { join } from "node:path"

function env(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback
  if (value === undefined) throw new Error(`Set ${name}`)
  return value
}

const key = createPrivateKey(readFileSync(env("APNS_KEY_FILE")))
const keyId = env("APNS_KEY_ID")
const teamId = env("APNS_TEAM_ID", "YL5MS3Z639")
const topic = env("APNS_TOPIC", "money.zk.mobile.staging")
// A build that Xcode signs for development gets sandbox tokens.
const apns = new URL(env("APNS_HOST", "https://api.sandbox.push.apple.com"))
if (!["https:", "http:"].includes(apns.protocol)) throw new Error("Set APNS_HOST to an https URL")
// Apple asks for no more than 2 or 3 silent pushes an hour. setInterval takes at most 2^31-1 ms.
const minutes = Number(env("PUSH_EVERY_MINUTES", "20"))
if (!(minutes > 0 && minutes * 60_000 <= 2 ** 31 - 1)) {
  throw new Error("Set PUSH_EVERY_MINUTES to a number from 0 to 35791")
}
const port = Number(env("PORT", "8787"))
const tokensFile = env("TOKENS_FILE", join(import.meta.dirname, "push-tokens.json"))
const kind = env("PUSH_KIND", "silent")
if (!["silent", "alert"].includes(kind)) throw new Error("Set PUSH_KIND to silent or alert")
// passive tests whether iOS honors the extension raising a found payment to active.
const level = env("ALERT_LEVEL", "active")
if (!["active", "passive"].includes(level)) throw new Error("Set ALERT_LEVEL to active or passive")
// The extension leaves this text, at this level, when its check fails or runs out of time.
const alert = {
  "aps": {
    "alert": { title: "zk.money", body: "Checking for new payments" },
    "sound": "default",
    "mutable-content": 1,
    "interruption-level": level,
  },
  "transfer-check": 1,
}
const silent = { aps: { "content-available": 1 } }

const tokens = new Set<string>(
  existsSync(tokensFile) ? (JSON.parse(readFileSync(tokensFile, "utf8")) as string[]) : [],
)
const save = () => writeFileSync(tokensFile, JSON.stringify([...tokens]))
const log = (text: string) => console.log(`${new Date().toISOString()} ${text}`)
const short = (token: string) => `${token.slice(0, 8)}…`

// APNs refuses a provider token signed more often than every 20 minutes, or older than 60.
let jwt = { value: "", at: 0 }
function providerToken(): string {
  const now = Math.floor(Date.now() / 1000)
  if (now - jwt.at < 40 * 60) return jwt.value
  const part = (json: object) => Buffer.from(JSON.stringify(json)).toString("base64url")
  const unsigned = `${part({ alg: "ES256", kid: keyId })}.${part({ iss: teamId, iat: now })}`
  const signature = sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" })
  jwt = { value: `${unsigned}.${signature.toString("base64url")}`, at: now }
  return jwt.value
}

// A round that throws logs it and leaves the server up.
const round = () => void pushAll().catch((error: Error) => log(`push failed: ${error.message}`))

async function pushAll(): Promise<void> {
  if (tokens.size === 0) return log("push: no iPhone registered")
  const session = connect(apns)
  session.on("error", (error) => log(`push: APNs connection failed: ${error.message}`))
  // A connection that stalls, as after the laptop sleeps, closes its streams and ends the round.
  session.setTimeout(30_000, () => session.destroy())
  await Promise.all([...tokens].map((token) => push(session, token)))
  session.close()
}

function push(session: ClientHttp2Session, token: string): Promise<void> {
  return new Promise((resolve) => {
    const request = session.request({
      ":method": "POST",
      ":path": `/3/device/${token}`,
      "authorization": `bearer ${providerToken()}`,
      "apns-topic": topic,
      "apns-push-type": kind === "alert" ? "alert" : "background",
      "apns-priority": kind === "alert" ? "10" : "5",
    })
    let status = 0
    let body = ""
    request.on("response", (headers) => (status = Number(headers[":status"])))
    request.on("data", (chunk: Buffer) => (body += chunk))
    request.on("error", (error) => log(`push ${short(token)}: ${error.message}`))
    // Last on every path, a reset or a destroyed session included.
    request.on("close", () => resolve())
    request.on("end", () => {
      log(`push ${short(token)}: ${status} ${body}`)
      // 410: the app unregistered, or left the iPhone. 400 BadDeviceToken: a token of the other
      // APNs host, or none at all.
      if (status === 410 || body.includes("BadDeviceToken")) {
        tokens.delete(token)
        save()
        log(`dropped ${short(token)}`)
      }
    })
    request.end(JSON.stringify(kind === "alert" ? alert : silent))
  })
}

createServer((request, response) => {
  if (request.method === "POST" && request.url === "/push") {
    round()
    return response.writeHead(202).end()
  }
  if (request.method !== "POST" || request.url !== "/register") return response.writeHead(404).end()
  let body = ""
  request.on("data", (chunk: Buffer) => {
    body += chunk
    if (body.length > 1024) request.destroy()
  })
  request.on("end", () => {
    let token: unknown
    try {
      token = (JSON.parse(body) as { token?: unknown }).token
    } catch {
      // A body that is not JSON has no token.
    }
    if (typeof token !== "string" || !/^[0-9a-f]{64,200}$/.test(token)) {
      return response.writeHead(400).end()
    }
    if (!tokens.has(token)) {
      tokens.add(token)
      save()
      log(`registered ${short(token)}`)
    }
    response.writeHead(204).end()
  })
}).listen(port, () => log(`listening on ${port}, ${kind} pushes every ${minutes} minutes`))

setInterval(round, minutes * 60_000)
