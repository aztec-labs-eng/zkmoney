import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { PredicateScreeningService, screenerOf, screenings } from "@obsidion/front-core"
import { testQuery } from "./query"

/** How the stand-in answers an address: Predicate's verdicts, a 503, or no answer at all. */
export type PredicateAnswer = "compliant" | "blocked" | "error" | "timeout"

/** The reason the stand-in gives a blocked address. */
export const BLOCKED_REASON = { code: "sanctioned", message: "Address is sanctioned" }

/** How long the page's client waits for the stand-in: far past a loaded worker's answer. */
const TIMEOUT_MS = 1_000

/**
 * Predicate's `/v2/attestation` on loopback. Every address passes until `answer` sets what it gets
 * next, as a policy or sanctions-list change can between the field's screen and Confirm.
 */
export async function predicateStandIn() {
  const answers = new Map<string, PredicateAnswer>()
  const requests: { from: string; chain: string }[] = []
  const server = createServer((req, res) => {
    let body = ""
    req.on("data", (chunk) => (body += chunk))
    req.on("end", () => {
      const { from, chain } = JSON.parse(body) as { from: string; chain: string }
      requests.push({ from, chain })
      const answer = answers.get(from.toLowerCase()) ?? "compliant"
      if (answer === "timeout") return
      if (answer === "error") return void res.writeHead(503).end()
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify(
          answer === "blocked"
            ? { is_compliant: false, reason: BLOCKED_REASON }
            : { is_compliant: true },
        ),
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    answer: (address: string, answer: PredicateAnswer) =>
      void answers.set(address.toLowerCase(), answer),
    close: () => {
      server.closeAllConnections()
      return new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

/** A page's screening over the stand-in, built as the app builds it for a Predicate build. */
export function predicatePage(baseUrl: string) {
  const screening = screenings(
    testQuery(),
    new PredicateScreeningService({
      verificationHash: "x-managed-policy-test",
      chain: "ethereum",
      baseUrl,
      timeoutMs: TIMEOUT_MS,
    }),
  )
  return { screening, screener: screenerOf(screening) }
}

/** What Predicate answers at Confirm after the field's pass, and what the refused exit throws. */
export const CONFIRM_REFUSALS: [string, PredicateAnswer, object][] = [
  ["blocks the recipient", "blocked", { message: BLOCKED_REASON.message }],
  ["fails", "error", { code: "screening.unavailable" }],
  ["times out", "timeout", { code: "screening.unavailable" }],
]
