/**
 * The HTTP adapter meets the cardholder contract against the sandbox's card services
 * (`SANDBOX_CARD=1 pnpm sandbox:up`), through the wallet dev server's mounts on 5180. Each case is a
 * new cardholder: a random account address in the sandbox caller header.
 */
import { randomBytes } from "node:crypto"
import { describe } from "vitest"
import { httpCardholderService } from "@obsidion/front-core"
import { cardholderContract } from "./cardholderContract"

const DEV_SERVER = process.env.CARD_DEV_SERVER ?? "http://127.0.0.1:5180"
/** The control port of the card sandbox: the false provider's decision on an application. */
const CONTROL = process.env.CARD_CONTROL ?? "http://127.0.0.1:5110"

describe("the HTTP cardholder service on the sandbox", () => {
  cardholderContract(async () => {
    const caller = `0x${randomBytes(32).toString("hex")}`
    const service = httpCardholderService(
      {
        cardholderApiUrl: `${DEV_SERVER}/svc/card`,
        cardVaultsUrl: `${DEV_SERVER}/svc/card-vaults`,
        waitlistUrl: `${DEV_SERVER}/svc/waitlist`,
        sandbox: true,
      },
      { fetch, caller: () => caller },
    )
    return {
      service,
      async decide(approved) {
        const answer = await fetch(`${CONTROL}/sandbox/decide`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cardholderId: caller, approved }),
        })
        if (!answer.ok) throw new Error(`decide answered ${answer.status}`)
      },
    }
  })
})
