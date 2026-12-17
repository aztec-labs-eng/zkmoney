/** Facade over APNs: sends the empty background push to a list of devices, one outcome per device. */
import { createPrivateKey, sign, type KeyObject } from "node:crypto"
import { connect, type ClientHttp2Session, type ClientHttp2Stream } from "node:http2"

export type Environment = "sandbox" | "production"
export type Device = { token: string; environment: Environment }
/**
 * unregistered: 410, the token is dead. bad: BadDeviceToken or DeviceTokenNotForTopic, a dead
 * token, another app's token or the wrong environment. stop: TopicDisallowed or 403, the topic or
 * key is wrong, so no outcome can be trusted. failed: any other answer. unanswered: a timeout or
 * connection error.
 */
export type Outcome = "sent" | "unregistered" | "bad" | "stop" | "failed" | "unanswered" | "skipped"

type Answer = { status: number; reason: string }

const IN_FLIGHT = 50
const REQUEST_MS = 10_000
const ROUND_MS = 120_000
const ATTEMPTS = 3
const BODY = JSON.stringify({ aps: { "content-available": 1 } })

/**
 * Signs the APNs provider token. `iat` is rounded down to a 40-minute boundary, so every run in a
 * window sends the same claims with nothing stored: APNs refuses a token older than 60 minutes or
 * renewed more often than every 20.
 */
function providerToken(key: KeyObject, keyId: string, teamId: string): string {
  const now = Math.floor(Date.now() / 1000)
  const part = (json: object) => Buffer.from(JSON.stringify(json)).toString("base64url")
  const claims = { iss: teamId, iat: now - (now % (40 * 60)) }
  const unsigned = `${part({ alg: "ES256", kid: keyId })}.${part(claims)}`
  const signature = sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" })
  return `${unsigned}.${signature.toString("base64url")}`
}

export function createApnsClient(config: {
  teamId: string
  topic: string
  /** An environment with no entry has no key: its devices are skipped. */
  environments: Partial<Record<Environment, { host: string; key: string; keyId: string }>>
}) {
  const hosts = Object.entries(config.environments).flatMap(([environment, entry]) =>
    entry
      ? [
          {
            environment: environment as Environment,
            host: entry.host,
            key: createPrivateKey(entry.key),
            keyId: entry.keyId,
          },
        ]
      : [],
  )

  function post(session: ClientHttp2Session, auth: string, token: string, ms: number) {
    return new Promise<Answer | undefined>((resolve) => {
      let request: ClientHttp2Stream
      try {
        request = session.request({
          ":method": "POST",
          ":path": `/3/device/${token}`,
          "authorization": `bearer ${auth}`,
          "apns-topic": config.topic,
          "apns-push-type": "background",
          "apns-priority": "5",
        })
      } catch {
        // A session that closed or got GOAWAY refuses new streams: no answer.
        return resolve(undefined)
      }
      let status = 0
      let body = ""
      request.setTimeout(ms, () => request.close())
      request.on("response", (headers) => (status = Number(headers[":status"])))
      request.on("data", (chunk: Buffer) => (body += chunk))
      // A reset, a timeout or a dead connection ends here without a status: no answer.
      request.on("error", () => {})
      request.on("close", () => {
        if (!status) return resolve(undefined)
        let reason = ""
        try {
          reason = (JSON.parse(body) as { reason?: string }).reason ?? ""
        } catch {
          // A 200 has no body.
        }
        resolve({ status, reason })
      })
      request.end(BODY)
    })
  }

  return {
    /** Stops sending at the first `stop`; devices not sent by then are absent from the result. */
    async send(devices: Device[]): Promise<Map<string, Outcome>> {
      const deadline = Date.now() + ROUND_MS
      const outcomes = new Map<string, Outcome>()
      const sessions = new Map(
        hosts.map((host) => {
          const session = connect(host.host)
          let logged = false
          session.on("error", (error) => {
            if (!logged)
              console.error(`push: ${host.environment} APNs connection: ${error.message}`)
            logged = true
          })
          const token = providerToken(host.key, host.keyId, config.teamId)
          return [host.environment, { session, token }]
        }),
      )
      let next = 0
      let stopped = false

      async function deliver({ token, environment }: Device): Promise<Outcome> {
        const host = sessions.get(environment)
        if (!host) return "skipped"
        for (let attempt = 1; ; attempt++) {
          const left = deadline - Date.now()
          if (left <= 0) return "unanswered"
          const answer = await post(host.session, host.token, token, Math.min(REQUEST_MS, left))
          if (!answer) return "unanswered"
          if (answer.status === 200) return "sent"
          if (answer.status === 410) return "unregistered"
          // About one token, which the client chose: round.ts keeps these rows only when most of an
          // environment's answers are bad.
          if (answer.reason === "BadDeviceToken" || answer.reason === "DeviceTokenNotForTopic") {
            return "bad"
          }
          if (answer.status === 403 || answer.reason === "TopicDisallowed") return "stop"
          const backOff = 500 * 2 ** attempt
          const retry = answer.status === 429 || answer.status >= 500
          if (!retry || attempt === ATTEMPTS || Date.now() + backOff >= deadline) return "failed"
          await new Promise((resolve) => setTimeout(resolve, backOff))
          if (stopped) return "failed"
        }
      }

      async function worker(): Promise<void> {
        while (!stopped && next < devices.length) {
          const device = devices[next++]
          const outcome = await deliver(device)
          outcomes.set(device.token, outcome)
          if (outcome === "stop") stopped = true
        }
      }

      try {
        await Promise.all(Array.from({ length: IN_FLIGHT }, worker))
      } finally {
        for (const { session } of sessions.values()) session.close()
      }
      return outcomes
    },
  }
}
