/**
 * The claim page and its context endpoint. Postgres-free: the router reads one record through a
 * port and writes nothing, so the lookup is a fake.
 */

import express from "express"
import { describe, expect, it } from "vitest"

import type { DkimVerdict, ScannedInvoice } from "../src/mailCore.js"
import {
  buildClaimLink,
  buildCommitment,
  claimChallenge,
  claimSubject,
  newClaimToken,
  parsedAmount,
  requireAlignedInvoice,
  type ClaimRecord,
  type TokenRef,
} from "../src/pay/index.js"
import { CLAIM_TOKEN_HEADER, createClaimRouter } from "../src/routes/claimRouter.js"
import { withServer } from "./harness/withServer.js"

const ALIGNED_PASS: DkimVerdict = {
  status: "pass",
  signingDomain: "nordwind.example",
  selector: "s1",
  aligned: true,
  repair: { attempted: true, applied: null },
}

const USDC: TokenRef = { address: "0xusdc", symbol: "USDC", decimals: 6 }
const CLAIM_ORIGIN = "https://invoices.zk.money"
const PAYLINK_URL = "https://paylink.zk.money/claim#Zm9vYmFy"
const WALLET_ORIGIN = "https://paylink.zk.money"
const FROM = 1_754_649_840
const UNTIL = 1_757_241_840
const INTENT = "intent-nordwind"

function nordwind(over: Partial<ScannedInvoice> = {}): ScannedInvoice {
  return {
    gmailMessageId: "msg-nordwind-0142",
    gmailThreadId: "thread-nordwind",
    receivedAt: new Date("2026-02-14T10:04:00.000Z"),
    subject: "Invoice NW-2026-0142",
    fromAddress: "Nordwind <billing@nordwind.example>",
    dkim: ALIGNED_PASS,
    extraction: {
      payeeDomain: "nordwind.example",
      amount: { value: "312.40", currency: "USD", margin: 3.1, candidates: 5 },
      reference: "NW-2026-0142",
      dueDate: null,
      payout: null,
    },
    ...over,
  }
}

const SALT = "0x0000000000000000000000000000000000000000000000000000000000000007" as const
const COMMITMENT = buildCommitment(
  requireAlignedInvoice(nordwind()),
  parsedAmount(nordwind().extraction.amount!),
  SALT,
)

function claimRecord(): ClaimRecord {
  return {
    link: buildClaimLink({
      intentId: INTENT,
      invoice: requireAlignedInvoice(nordwind()),
      commitment: COMMITMENT,
      escrowAddress: "0xescrow",
      partialAddress: "0xpartial",
      secret: "0x0000000000000000000000000000000000000000000000000000000000000009",
      token: USDC,
      amount: "312400000",
      claimableFrom: FROM,
      claimableUntil: UNTIL,
      paylinkUrl: PAYLINK_URL,
      claimOrigin: CLAIM_ORIGIN,
      walletOrigin: WALLET_ORIGIN,
    }),
    commitment: COMMITMENT,
  }
}

function appWith(record: ClaimRecord | null, now = FROM + 60) {
  const app = express()
  app.use(express.json())
  app.use(
    createClaimRouter({
      lookup: {
        claimRecord: async (id) => (record && id === record.link.intentId ? record : null),
      },
      now: () => now,
    }),
  )
  return app
}

const context = (base: string, token: string, intent = INTENT) =>
  fetch(`${base}/claim/${intent}/context`, { headers: { [CLAIM_TOKEN_HEADER]: token } })

describe("the claim page", () => {
  it("is the same shell whether or not the link exists", async () => {
    const record = claimRecord()
    let known = ""
    await withServer(appWith(record), async (base) => {
      const res = await fetch(`${base}/claim/${INTENT}`)
      expect(res.status).toBe(200)
      expect(res.headers.get("referrer-policy")).toBe("no-referrer")
      known = await res.text()
    })
    await withServer(appWith(null), async (base) => {
      expect(await (await fetch(`${base}/claim/whatever`)).text()).toBe(known)
    })
    // The page is a shell: it carries no record, so serving it proves nothing about the mailbox.
    expect(known).not.toContain("nordwind.example")
    expect(known).not.toContain(PAYLINK_URL)
  })

  // The script lives inside a template literal, where a stray backslash silently becomes something
  // else. Parsing it here is what keeps that a test failure rather than a blank page.
  it("serves a script that parses", async () => {
    await withServer(appWith(claimRecord()), async (base) => {
      const html = await (await fetch(`${base}/claim/${INTENT}`)).text()
      const script = html.slice(
        html.indexOf("<script>") + "<script>".length,
        html.indexOf("</script>"),
      )

      expect(script).toContain("x-obsidion-claim-token")
      expect(() => new Function(script)).not.toThrow()
    })
  })
})

describe("the claim context", () => {
  it("names the payee domain, the amount and the reference the escrow is bound to", async () => {
    const record = claimRecord()
    await withServer(appWith(record), async (base) => {
      const res = await context(base, record.link.claimToken)
      expect(res.status).toBe(200)
      expect(res.headers.get("cache-control")).toBe("no-store")

      const view = await res.json()
      expect(view).toMatchObject({
        intentId: INTENT,
        payeeDomain: "nordwind.example",
        replyTo: "billing@nordwind.example",
        reference: "NW-2026-0142",
        status: "claimable",
        walletUrl: PAYLINK_URL,
      })
      expect(view.amount).toEqual({ evidence: "parsed", value: "312.40", currency: "USD" })
      expect(view.escrow).toMatchObject({ display: "312.4", symbol: "USDC" })
    })
  })

  it("never serves a secret with the description", async () => {
    const record = claimRecord()
    await withServer(appWith(record), async (base) => {
      const body = await (await context(base, record.link.claimToken)).text()
      expect(body).not.toContain(record.link.secret)
      expect(body).not.toContain(record.link.claimToken)
      expect(body).not.toContain(record.link.payeeLock)
    })
  })

  it("refuses a request with no claim token", async () => {
    const record = claimRecord()
    await withServer(appWith(record), async (base) => {
      expect((await fetch(`${base}/claim/${INTENT}/context`)).status).toBe(401)
    })
  })

  // One answer for both, so the endpoint cannot be walked to learn which invoices were paid.
  it("answers a wrong token and an unknown intent identically", async () => {
    const record = claimRecord()
    await withServer(appWith(record), async (base) => {
      const wrong = await context(base, newClaimToken())
      const missing = await context(base, record.link.claimToken, "intent-nobody")

      expect(wrong.status).toBe(404)
      expect(missing.status).toBe(404)
      expect(await wrong.json()).toEqual(await missing.json())
    })
  })

  it("withholds the wallet link once the window has closed", async () => {
    const record = claimRecord()
    await withServer(appWith(record, UNTIL + 1), async (base) => {
      const view = await (await context(base, record.link.claimToken)).json()
      expect(view.status).toBe("expired")
      expect(view.walletUrl).toBeNull()
    })
  })

  it("serves nothing for a record edited under the hash", async () => {
    const good = claimRecord()
    const tampered: ClaimRecord = {
      link: good.link,
      commitment: {
        ...good.commitment,
        preimage: { ...good.commitment.preimage, payeeDomain: "evil.example" },
      },
    }
    await withServer(appWith(tampered), async (base) => {
      const res = await context(base, good.link.claimToken)
      expect(res.status).toBe(500)
      expect(await res.text()).not.toContain("evil.example")
    })
  })
})

const challenge = (base: string, token: string, body: unknown, intent = INTENT) =>
  fetch(`${base}/claim/${intent}/challenge`, {
    method: "POST",
    headers: { [CLAIM_TOKEN_HEADER]: token, "content-type": "application/json" },
    body: JSON.stringify(body),
  })

describe("the challenge route", () => {
  it("hands back the line to reply with, and where to send it", async () => {
    const record = claimRecord()
    await withServer(appWith(record), async (base) => {
      const res = await challenge(base, record.link.claimToken, { claimer: "0x2f1a5c0e" })
      const body = await res.json()

      expect(res.status).toBe(200)
      expect(body.challenge).toBe(claimChallenge(INTENT, "0x2f1a5c0e"))
      expect(body.subject).toBe(claimSubject(body.challenge))
      expect(body.replyTo).toBe("billing@nordwind.example")
    })
  })

  it("mints a different challenge for a different claimer", async () => {
    const record = claimRecord()
    await withServer(appWith(record), async (base) => {
      const a = await (await challenge(base, record.link.claimToken, { claimer: "0xaa" })).json()
      const b = await (await challenge(base, record.link.claimToken, { claimer: "0xbb" })).json()
      expect(a.challenge).not.toBe(b.challenge)
    })
  })

  it("refuses a wrong token the same way it refuses an unknown intent", async () => {
    const record = claimRecord()
    await withServer(appWith(record), async (base) => {
      const wrong = await challenge(base, SALT, { claimer: "0xaa" })
      const unknown = await challenge(base, record.link.claimToken, { claimer: "0xaa" }, "nope")
      expect(wrong.status).toBe(404)
      expect(await wrong.text()).toBe(await unknown.text())
    })
  })

  it("refuses anything that is not an address", async () => {
    const record = claimRecord()
    await withServer(appWith(record), async (base) => {
      for (const claimer of ["", "billing@nordwind.example", "0x" + "f".repeat(80), "not-hex"]) {
        expect((await challenge(base, record.link.claimToken, { claimer })).status).toBe(400)
      }
    })
  })

  it("mints nothing once the window has closed", async () => {
    const record = claimRecord()
    await withServer(appWith(record, UNTIL + 1), async (base) => {
      const res = await challenge(base, record.link.claimToken, { claimer: "0xaa" })
      expect(res.status).toBe(409)
    })
  })
})
