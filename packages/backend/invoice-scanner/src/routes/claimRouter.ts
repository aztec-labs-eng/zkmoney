/**
 * The payee's side. Three routes, mounted at the service root:
 *
 *   GET  /claim/:intentId           - the page, static and secret-free
 *   GET  /claim/:intentId/context   - what that page renders, for the holder of the claim token
 *   POST /claim/:intentId/challenge - the line to reply with, for one claimer address
 *
 * The link a payee receives is `/claim/:intentId#<claimToken>`. The token rides the fragment for the
 * same reason the escrow does on the shipped path: a fragment reaches no access log, no proxy and no
 * Referer. So the page cannot be rendered on the server — it is a fixed shell that reads its own
 * fragment and asks for the description over a header. A GET, not a POST: reading a claim page must
 * keep working while `FREEZE` is holding every mutating handler at 503.
 *
 * The description is `claimView`, which recomputes the commitment before answering. A record edited
 * under the hash serves nothing, so the page cannot be made to name a payee or a total the payer
 * never committed to.
 *
 * Ungated on purpose: the tenant credential belongs to the business that owes the money, and the
 * payee has none. The claim token is the whole credential here, and what it buys is the description
 * and a challenge. Taking the money needs a DKIM-signed reply from the payee domain (see
 * `pay/claim.ts`), which this service cannot produce for anyone.
 *
 * ## The handoff, and a payee with no wallet
 *
 * `walletUrl` is the paylink link the payer's wallet minted: on iOS a universal link into the app,
 * in a browser a hop to the wallet's `/link#<fragment>`. A visitor with no onboarded identity lands
 * on the wallet's own signup page, which stashes the fragment and reopens the claim on Home once
 * the passkey exists. The description, the domain that must reply, and the deadline are all
 * readable before any of that.
 *
 * The challenge route is what closes the loop: the payee pastes the address the money should land
 * in, and gets back the one line to reply with. The address is not stored — it is hashed into a
 * challenge and handed straight back, so a claimer can mint as many as they like and only the one
 * they actually reply with can be spent.
 */

import { Router, type Request } from "express"

import {
  CLAIM_BASE_PATH,
  CLAIMER_MAX_LEN,
  ClaimRecordIntegrityError,
  claimChallenge,
  claimStatus,
  claimSubject,
  claimTokenMatches,
  claimView,
  type ClaimRecord,
} from "../pay/claim.js"
import { HttpError, respondHttpError } from "../httpError.js"
import { pathParam } from "./gate.js"

/** The claim token travels here, never in a path, a query or a body. */
export const CLAIM_TOKEN_HEADER = "x-obsidion-claim-token"

/** A uuid is 36; the bound only keeps a silly path out of a lookup. */
const MAX_INTENT_ID = 128

export interface ClaimLookup {
  /** The record for an intent, token unchecked — the router does the comparison. */
  claimRecord(intentId: string): Promise<ClaimRecord | null>
}

export interface ClaimRouterDeps {
  lookup: ClaimLookup
  /** Unix seconds. Injectable so the window cases are testable without waiting a week. */
  now?: () => number
}

export function createClaimRouter(deps: ClaimRouterDeps): Router {
  const router = Router()
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000))

  // Same shell for every intent, present or not: serving it proves nothing about which links exist.
  router.get(`${CLAIM_BASE_PATH}/:intentId`, (_req, res) => {
    res.setHeader("Referrer-Policy", "no-referrer")
    res.setHeader("Cache-Control", "no-store")
    res.type("html").send(CLAIM_PAGE)
  })

  router.get(`${CLAIM_BASE_PATH}/:intentId/context`, async (req, res) => {
    try {
      res.setHeader("Referrer-Policy", "no-referrer")
      res.setHeader("Cache-Control", "no-store")

      res.json(claimView(await authorised(req), now()))
    } catch (err) {
      if (err instanceof ClaimRecordIntegrityError) {
        console.error("[claim] record fails its own commitment check:", err.intentId)
        respondHttpError(res, new HttpError(500, "claim record is not self-consistent"), "claim")
        return
      }
      respondHttpError(res, err, "claim")
    }
  })

  router.post(`${CLAIM_BASE_PATH}/:intentId/challenge`, async (req, res) => {
    try {
      res.setHeader("Referrer-Policy", "no-referrer")
      res.setHeader("Cache-Control", "no-store")

      const record = await authorised(req)
      if (claimStatus(record.link, now()) !== "claimable") {
        throw new HttpError(409, "this claim is not open")
      }

      const claimer = String((req.body as { claimer?: unknown })?.claimer ?? "").trim()
      if (!/^0x[0-9a-fA-F]{1,64}$/.test(claimer) || claimer.length > CLAIMER_MAX_LEN) {
        throw new HttpError(400, "claimer must be a 0x address")
      }

      const challenge = claimChallenge(record.link.intentId, claimer)
      res.json({
        challenge,
        subject: claimSubject(challenge),
        replyTo: record.link.replyTo,
        payeeDomain: record.link.payeeDomain,
      })
    } catch (err) {
      respondHttpError(res, err, "claim")
    }
  })

  /** One answer for a link that never existed and one presented with the wrong token. */
  async function authorised(req: Request): Promise<ClaimRecord> {
    const intentId = pathParam(req, "intentId")
    const presented = req.header(CLAIM_TOKEN_HEADER)
    if (!presented) throw new HttpError(401, "missing claim token")
    if (intentId.length > MAX_INTENT_ID) throw new HttpError(404, "unknown claim")

    const record = await deps.lookup.claimRecord(intentId)
    if (!record || !claimTokenMatches(presented, record.link.claimToken)) {
      throw new HttpError(404, "unknown claim")
    }
    return record
  }

  return router
}

/**
 * Static: the page reads its own path and fragment, so nothing is interpolated in and there is no
 * injection surface. Every value out of the mail lands via `textContent`.
 */
const CLAIM_PAGE = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Claim your payment</title>
<style>
  :root { color-scheme: dark }
  body { margin:0; background:#070707; color:#f4f4f5; font:15px/1.5 system-ui, sans-serif }
  main { max-width:34rem; margin:0 auto; padding:3rem 1.25rem }
  h1 { font-size:1.5rem; margin:0 0 .25rem }
  .sub { color:#a1a1aa; margin:0 0 2rem }
  dl { display:grid; grid-template-columns:auto 1fr; gap:.6rem 1.25rem; margin:0 0 2rem }
  dt { color:#a1a1aa }
  dd { margin:0; word-break:break-word }
  .figure { font-size:1.75rem; font-weight:600 }
  .evidence { display:inline-block; margin-top:.35rem; padding:.15rem .5rem; border-radius:.35rem;
    font-size:.8rem }
  .parsed { background:#3f2d05; color:#fbbf24 }
  .proven { background:#052e1a; color:#4ade80 }
  .none { background:#27272a; color:#a1a1aa }
  a.go, button.go { display:block; width:100%; padding:.9rem; border:0; border-radius:.6rem;
    background:#4f46e5; color:#fff; font:inherit; font-weight:600; text-align:center;
    text-decoration:none; cursor:pointer }
  input { width:100%; box-sizing:border-box; padding:.7rem; margin:.5rem 0 .75rem;
    border:1px solid #3f3f46; border-radius:.5rem; background:#131316; color:inherit; font:inherit }
  label { color:#a1a1aa; font-size:.9rem }
  .line { margin:1rem 0; padding:.75rem; border-radius:.5rem; background:#131316;
    border:1px solid #3f3f46; font-family:ui-monospace, monospace; word-break:break-all }
  .err { color:#f87171; font-size:.9rem }
  .note { color:#a1a1aa; font-size:.9rem; margin-top:1rem }
  .closed { padding:.9rem; border-radius:.6rem; background:#27272a; text-align:center }
</style>
</head><body><main>
<h1 id="title">Loading…</h1>
<p class="sub" id="sub"></p>
<dl id="rows" hidden></dl>
<div id="action"></div>
<p class="note" id="note" hidden>
  No zk.money wallet yet? Open the wallet link to sign up with a passkey and copy your address back
  here. Nothing is lost while you sign up.
</p>
</main>
<script>
  var token = location.hash.replace(/^#/, "")
  var base = location.pathname
  if (base.charAt(base.length - 1) === "/") base = base.slice(0, -1)
  var title = document.getElementById("title")
  var sub = document.getElementById("sub")
  var rows = document.getElementById("rows")
  var action = document.getElementById("action")
  var note = document.getElementById("note")

  function row(label, value) {
    var dt = document.createElement("dt")
    dt.textContent = label
    var dd = document.createElement("dd")
    dd.textContent = value
    rows.appendChild(dt)
    rows.appendChild(dd)
  }

  function fail(message) {
    title.textContent = "This link cannot be opened."
    sub.textContent = message
  }

  function money(amount) {
    var box = document.createElement("dd")
    if (amount.evidence === "none") {
      var q = document.createElement("span")
      q.className = "evidence none"
      q.textContent = "no amount committed"
      box.appendChild(q)
      return box
    }
    var fig = document.createElement("div")
    fig.className = "figure"
    fig.textContent = amount.currency + " " + amount.value
    var tag = document.createElement("span")
    tag.className = "evidence " + amount.evidence
    tag.textContent =
      amount.evidence === "proven"
        ? "proven against the signed email"
        : "read from the invoice, not proven"
    box.appendChild(fig)
    box.appendChild(tag)
    return box
  }

  function when(seconds) {
    return new Date(seconds * 1000).toLocaleString()
  }

  var HEADINGS = {
    claimable: "A payment is waiting for you.",
    early: "This payment is not open yet.",
    expired: "This payment window has closed.",
  }

  function render(view) {
    title.textContent = HEADINGS[view.status]
    sub.textContent =
      view.status === "claimable"
        ? "Reply from your " + view.payeeDomain + " address to release it."
        : "Invoiced by " + view.payeeDomain + "."

    var dt = document.createElement("dt")
    dt.textContent = "Invoiced"
    rows.appendChild(dt)
    rows.appendChild(money(view.amount))
    row("Escrowed", view.escrow.display + " " + view.escrow.symbol)
    row("Payee domain", view.payeeDomain)
    row("Reply from", view.replyTo)
    row("Invoice reference", view.reference || "none on the invoice")
    row("Claim by", when(view.claimableUntil))
    rows.hidden = false

    if (view.status !== "claimable") {
      var closed = document.createElement("div")
      closed.className = "closed"
      closed.textContent =
        view.status === "early"
          ? "This claim opens " + when(view.claimableFrom) + "."
          : "The claim window closed " + when(view.claimableUntil) + ". The funds went back to the payer."
      action.appendChild(closed)
      return
    }
    claimForm(view)
  }

  /** Address in, reply line out. The address is hashed into the challenge, never stored. */
  function claimForm(view) {
    var label = document.createElement("label")
    label.textContent = "Your zk.money address"
    label.htmlFor = "claimer"
    var input = document.createElement("input")
    input.id = "claimer"
    input.placeholder = "0x…"
    input.autocapitalize = "off"
    input.spellcheck = false
    var go = document.createElement("button")
    go.className = "go"
    go.textContent = "Get my reply line"
    var out = document.createElement("div")
    var err = document.createElement("p")
    err.className = "err"

    go.onclick = function () {
      err.textContent = ""
      out.textContent = ""
      go.disabled = true
      fetch(base + "/challenge", {
        method: "POST",
        headers: { "content-type": "application/json", "x-obsidion-claim-token": token },
        body: JSON.stringify({ claimer: input.value.trim() }),
      })
        .then(function (res) {
          return res.json().then(function (body) {
            if (!res.ok) throw new Error(body.error || "Try again in a moment.")
            return body
          })
        })
        .then(function (body) {
          replyLine(out, view, body)
        })
        .catch(function (e) {
          err.textContent = e.message
        })
        .then(function () {
          go.disabled = false
        })
    }

    action.appendChild(label)
    action.appendChild(input)
    action.appendChild(go)
    action.appendChild(err)
    action.appendChild(out)

    if (view.walletUrl) {
      var a = document.createElement("a")
      a.className = "go"
      a.rel = "noreferrer"
      a.href = view.walletUrl
      a.style.marginTop = ".75rem"
      a.style.background = "#27272a"
      a.textContent = "I need a zk.money address"
      action.appendChild(a)
      note.hidden = false
    }
  }

  function replyLine(out, view, body) {
    var p = document.createElement("p")
    p.textContent =
      "Reply to us from " + body.replyTo + " with this exact subject. Your mail server signs it, " +
      "and that signature is what releases the " + view.escrow.display + " " + view.escrow.symbol + "."
    var line = document.createElement("div")
    line.className = "line"
    line.textContent = body.subject

    var open = document.createElement("a")
    open.className = "go"
    open.href = "mailto:?subject=" + encodeURIComponent(body.subject)
    open.textContent = "Open this reply in my mail app"

    out.appendChild(p)
    out.appendChild(line)
    out.appendChild(open)
  }

  if (!token) {
    fail("The link is missing the part after the #. Copy the whole link from your email.")
  } else {
    fetch(base + "/context", {
      headers: { "x-obsidion-claim-token": token },
    })
      .then(function (res) {
        if (res.status === 404) throw new Error("This claim link is not recognised.")
        if (!res.ok) throw new Error("Try again in a moment.")
        return res.json()
      })
      .then(render)
      .catch(function (err) {
        fail(err.message)
      })
  }
</script>
</body></html>`
