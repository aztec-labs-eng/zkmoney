/**
 * The sandbox profile with the card fields, for the recorder's wallet (playwright.card.config.ts). It reads the live
 * profile of the config service and adds the fields that `SANDBOX_CARD=1` makes the generator write: the three card
 * services, `cardSandbox`, and the registry and the card service account of the card start file. So the recorder
 * needs no new profile on 8083 and no restart of the chain. It forwards every other path to the config service.
 *
 * usage: node e2e/card/profile-server.ts   (env: CARD_PROFILE_PORT, default 5187; CONFIG_SERVICE_ORIGIN; SANDBOX_LOG_DIR)
 */
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"

const PORT = Number(process.env.CARD_PROFILE_PORT ?? 5187)
const UPSTREAM = process.env.CONFIG_SERVICE_ORIGIN ?? "http://localhost:8083"
const CARD_FILE = join(
  process.env.SANDBOX_LOG_DIR || "/tmp/webwallet-sandbox-logs",
  "card-sandbox.json",
)

/** The card fields of a sandbox profile version, as generateSandboxProfile.ts writes them. */
function cardFields() {
  const { addresses } = JSON.parse(readFileSync(CARD_FILE, "utf8")) as {
    addresses: { registry: string; cardServiceAccount: string }
  }
  return {
    cardholderApiUrl: "http://localhost:5111",
    cardVaultsUrl: "http://localhost:5113",
    waitlistUrl: "http://localhost:5114",
    cardRegistry: addresses.registry,
    cardServiceAccount: addresses.cardServiceAccount,
    cardSandbox: true,
  }
}

const server = createServer(async (request, response) => {
  try {
    const upstream = await fetch(`${UPSTREAM}${request.url ?? "/"}`)
    let body = Buffer.from(await upstream.arrayBuffer())
    if (upstream.ok && /^\/profiles\/[^/]+\.json$/.test(request.url ?? "")) {
      const profile = JSON.parse(body.toString("utf8")) as {
        current: string
        versions: Record<string, object>
      }
      profile.versions[profile.current] = { ...profile.versions[profile.current], ...cardFields() }
      body = Buffer.from(JSON.stringify(profile))
    }
    response.writeHead(upstream.status, {
      "Content-Type": upstream.headers.get("content-type") ?? "application/octet-stream",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    })
    response.end(body)
  } catch (error) {
    response.writeHead(502, { "Content-Type": "text/plain" })
    response.end(String(error))
  }
})
server.listen(PORT, "127.0.0.1", () => console.log(`card profile on http://127.0.0.1:${PORT}`))
