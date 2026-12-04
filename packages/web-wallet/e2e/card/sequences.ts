/**
 * The card flows of the recordings as sequence diagrams: one sequence for each recording of the flow inventory
 * (vendor/zkmoney-card/design-notes/wallet-integration.md, "Flow inventory"). The recorder marks the start of each
 * step by its `id` (steps.ts), and the compositor shows the diagram frame of a step from that time (compose.ts).
 *
 * The captions name the screens of the card mockups. In the sandbox, the control routes of the false Reap server act
 * as Reap and as the merchant, and the false KYC verifier takes the place of zkPassport.
 */

export type ActorKey = keyof typeof ACTORS

/** `msg` is a request, `ret` an answer (dashed), and `note` work inside the lane of `from`. */
export type StepKind = "msg" | "ret" | "note"

export interface SequenceStep {
  /** The name that the recorder gives to `step()`. Unique in its flow. */
  id: string
  kind: StepKind
  from: ActorKey
  /** The lane that the arrow ends at. A note has none. */
  to?: ActorKey
  label: string
  caption: string
  /** Green for a success, red for a refusal. */
  outcome?: "ok" | "no"
}

export interface SequenceFlow {
  /** The file name of the outputs: `<key>.mp4`, `<key>.gif`, `<key>.json`. */
  key: string
  title: string
  /** The lanes, left to right. */
  lanes: ActorKey[]
  steps: SequenceStep[]
}

export const ACTORS = {
  W: { name: "Wallet", sub: "zk.money" },
  A: { name: "Cardholder API", sub: "provider keys" },
  K: { name: "KYC verifier", sub: "false in sandbox" },
  L: { name: "Waitlist", sub: "service" },
  R: { name: "Reap", sub: "false in sandbox" },
  M: { name: "Merchant", sub: "sandbox control" },
  C: { name: "Card service", sub: "signer, vault keys" },
  E: { name: "Oxide enclave", sub: "mock in sandbox" },
  V: { name: "Vault", sub: "Aztec" },
  OV: { name: "Old vault", sub: "Aztec" },
  NV: { name: "New vault", sub: "Aztec" },
} as const

const step = (
  id: string,
  kind: StepKind,
  from: ActorKey,
  to: ActorKey | undefined,
  label: string,
  caption: string,
  outcome?: "ok" | "no",
): SequenceStep => ({ id, kind, from, to, label, caption, outcome })

export const FLOWS: SequenceFlow[] = [
  {
    key: "eligibility",
    title: "Check the country, or join the waitlist",
    lanes: ["W", "A", "L"],
    steps: [
      step(
        "ask-mx",
        "msg",
        "W",
        "A",
        "GET /eligibility?country=MX",
        "The person picks Mexico on the country check. The route needs no caller.",
      ),
      step(
        "compare",
        "note",
        "A",
        undefined,
        "country in program list?",
        "The API compares the country with the countries of the program.",
      ),
      step(
        "supported",
        "ret",
        "A",
        "W",
        "200 {supported: true}",
        "The wallet shows 'Cards are available in Mexico'.",
        "ok",
      ),
      step(
        "ask-us",
        "msg",
        "W",
        "A",
        "GET /eligibility?country=US",
        "The person goes back and picks the United States.",
      ),
      step(
        "unsupported",
        "ret",
        "A",
        "W",
        "200 {supported: false}",
        "The wallet shows 'Not available in the United States yet'.",
        "no",
      ),
      step(
        "join",
        "msg",
        "W",
        "L",
        "POST /waitlist {email, region}",
        "The person joins the waitlist with an email and a region.",
      ),
      step(
        "joined",
        "ret",
        "L",
        "W",
        "201 (200 when listed)",
        "The waitlist keeps one entry for each email.",
        "ok",
      ),
    ],
  },
  {
    key: "apply",
    title: "Apply for the card",
    lanes: ["W", "A", "K", "R"],
    steps: [
      step(
        "proof",
        "note",
        "W",
        undefined,
        "identity proof",
        "The identity step gives a proof. A phone with zkPassport makes it; the sandbox uses a test proof.",
      ),
      step(
        "submit",
        "msg",
        "W",
        "A",
        "POST /applications",
        "The wallet sends the proof, the address, the email and the phone number.",
      ),
      step(
        "verify",
        "msg",
        "A",
        "K",
        "verify(proof, cardholder)",
        "The KYC verifier checks the proof for this caller. A bad proof gets 422.",
      ),
      step(
        "identity",
        "ret",
        "K",
        "A",
        "identity",
        "The verifier gives the identity fields of the proof.",
      ),
      step(
        "create",
        "msg",
        "A",
        "R",
        "create application (KYC pack)",
        "The API sends the KYC pack with the onboarding key. A kept request key stops a second user.",
      ),
      step(
        "pending",
        "ret",
        "A",
        "W",
        "201 {status: pending}",
        "The wallet shows 'Application pending'.",
      ),
      step(
        "review",
        "note",
        "R",
        undefined,
        "review: approved",
        "Reap approves the application. In the sandbox, POST /sandbox/decide acts as Reap.",
      ),
      step(
        "poll",
        "msg",
        "W",
        "A",
        "GET /applications/current",
        "The wallet asks for the status again.",
      ),
      step(
        "status",
        "msg",
        "A",
        "R",
        "application status",
        "While the application is pending, the API reads the status from Reap.",
      ),
      step(
        "approved",
        "ret",
        "A",
        "W",
        "200 {status: approved}",
        "The wallet shows 'You're approved. Let's set up your card.'",
        "ok",
      ),
    ],
  },
  {
    key: "setup",
    title: "Set up the card and its vault",
    lanes: ["W", "A", "R", "C", "V"],
    steps: [
      step(
        "issue",
        "msg",
        "W",
        "A",
        "POST /cards",
        "The person starts the card setup. Two clicks cannot make two cards: one request of a user runs at a time.",
      ),
      step(
        "reap-issue",
        "msg",
        "A",
        "R",
        "issue card (request key)",
        "Reap gets a kept request key. A repeat with the same key gives the same card.",
      ),
      step("card", "ret", "A", "W", "201 card (active)", "The wallet shows the new virtual card."),
      step(
        "keys",
        "note",
        "W",
        undefined,
        "vault keys from account + card",
        "The vault secret and salt come from the account secret and the card ID, so each device finds the vault.",
      ),
      step(
        "deploy",
        "msg",
        "W",
        "V",
        "deploy vault (private)",
        "The account deploys the vault. The sandbox SponsoredFPC pays the fee.",
      ),
      step(
        "grant",
        "msg",
        "W",
        "A",
        "POST /cards/:id/vault-grant",
        "The body holds only a commitment of the vault address. The API never learns the address.",
      ),
      step(
        "granted",
        "ret",
        "A",
        "W",
        "200 grant (Ed25519)",
        "The API signs the card, the commitment and an expiry.",
      ),
      step(
        "register",
        "msg",
        "W",
        "C",
        "POST /vaults {grant, keys}",
        "The wallet sends the grant, the vault fields and the privacy keys to the card service.",
      ),
      step(
        "read-config",
        "msg",
        "C",
        "V",
        "read vault config",
        "The service checks the grant and reads the vault: card, token, registry and cardholder.",
      ),
      step(
        "added",
        "ret",
        "C",
        "W",
        "201 {vault: added}",
        "The card service serves the vault. One card has one vault.",
        "ok",
      ),
    ],
  },
  {
    key: "add-funds",
    title: "Add funds from the primary balance",
    lanes: ["W", "E", "V", "C"],
    steps: [
      step(
        "amount",
        "note",
        "W",
        undefined,
        "amount from primary balance",
        "The person enters an amount on 'Add funds to your card'.",
      ),
      step(
        "sign",
        "msg",
        "W",
        "E",
        "sign token effects",
        "The deposit moves tokens, so the oxide enclave signs its token effects.",
      ),
      step(
        "signed",
        "ret",
        "E",
        "W",
        "signatures",
        "The wallet proves the deposit with the signatures.",
      ),
      step(
        "deposit",
        "msg",
        "W",
        "V",
        "deposit (one Aztec tx)",
        "The account sends the deposit. The tokens leave the primary balance.",
      ),
      step(
        "read",
        "msg",
        "C",
        "V",
        "read vault (each 10 s)",
        "The card service sees the new balance at its next read.",
      ),
      step(
        "funded",
        "ret",
        "V",
        "W",
        "vault balance",
        "The card view shows the new card balance.",
        "ok",
      ),
    ],
  },
  {
    key: "transactions",
    title: "Card view and transaction details",
    lanes: ["W", "A", "M", "R", "C", "V"],
    steps: [
      step(
        "authorize",
        "msg",
        "M",
        "R",
        "authorize 40.00",
        "A merchant asks for 40 dollars. In the sandbox, /sandbox/simulate/authorize acts as the merchant.",
      ),
      step(
        "ask",
        "msg",
        "R",
        "C",
        "authorization webhook",
        "Reap asks the card service. The service compares the amount with the free balance of the vault.",
      ),
      step("approve", "ret", "C", "R", "approve", "The card service approves the purchase.", "ok"),
      step("hold", "msg", "C", "V", "signed record: hold", "The vault holds 40 dollars."),
      step(
        "list",
        "msg",
        "W",
        "A",
        "GET /cards/:id/transactions",
        "The card view shows the pending purchase at the top.",
      ),
      step("settle", "msg", "R", "C", "settlement webhook", "The merchant settles the purchase."),
      step(
        "pay",
        "msg",
        "C",
        "V",
        "signed record: pay",
        "The vault pays the held amount to the batcher. The enclave signs this payment.",
      ),
      step("refund", "msg", "R", "C", "refund webhook", "The merchant refunds 10 dollars."),
      step(
        "credit",
        "msg",
        "C",
        "V",
        "signed record: credit",
        "The vault keeps the refund as credit for later purchases.",
      ),
      step(
        "details",
        "msg",
        "W",
        "A",
        "GET /cards/:id/transactions/:tx",
        "The person opens the purchase.",
      ),
      step(
        "shown",
        "ret",
        "A",
        "W",
        "merchant, state, amount",
        "The details show the merchant, the state, the amount and the card digits.",
        "ok",
      ),
    ],
  },
  {
    key: "lock",
    title: "Lock and unlock the card",
    lanes: ["W", "A", "R", "M"],
    steps: [
      step("lock", "msg", "W", "A", "POST /cards/:id/lock", "The person turns on the lock."),
      step("freeze", "msg", "A", "R", "freeze card", "Reap freezes the card."),
      step(
        "locked",
        "ret",
        "A",
        "W",
        "200 {locked: true}",
        "The card view shows the card as locked.",
        "ok",
      ),
      step(
        "try",
        "msg",
        "M",
        "R",
        "authorize 10.00",
        "A merchant tries a purchase on the locked card.",
      ),
      step(
        "declined",
        "ret",
        "R",
        "M",
        "declined: card frozen",
        "Reap declines the purchase.",
        "no",
      ),
      step("unlock", "msg", "W", "A", "POST /cards/:id/unlock", "The person turns off the lock."),
      step("unfreeze", "msg", "A", "R", "unfreeze card", "Reap ends the freeze."),
      step("unlocked", "ret", "A", "W", "200 {locked: false}", "The card works again.", "ok"),
    ],
  },
  {
    key: "replace",
    title: "Replace the card",
    lanes: ["W", "A", "R", "C", "OV", "NV"],
    steps: [
      step(
        "replace",
        "msg",
        "W",
        "A",
        "POST /cards/:id/replace",
        "The person confirms 'Replace your card?'.",
      ),
      step("cancel", "msg", "A", "R", "cancel old card", "The API cancels the old card for good."),
      step("reissue", "msg", "A", "R", "issue card (request key)", "The API issues the new card."),
      step(
        "new-card",
        "ret",
        "A",
        "W",
        "201 new card",
        "The wallet shows 'Your new card is ready'.",
      ),
      step(
        "register",
        "msg",
        "W",
        "C",
        "make + register new vault",
        "The wallet makes the vault of the new card and registers it, as in the setup.",
      ),
      step(
        "request",
        "msg",
        "W",
        "OV",
        "withdraw request",
        "The person moves the free funds out of the old vault. A hold stays there.",
      ),
      step(
        "delay",
        "note",
        "OV",
        undefined,
        "withdraw delay (5 min)",
        "The old vault releases funds only after the withdraw delay.",
      ),
      step(
        "withdraw",
        "msg",
        "W",
        "OV",
        "withdraw",
        "After the delay, the funds return to the primary balance.",
      ),
      step("deposit", "msg", "W", "NV", "deposit", "The funds reach the new vault."),
      step(
        "refund",
        "msg",
        "R",
        "C",
        "refund webhook (old card)",
        "Later, a merchant refunds a purchase of the old card.",
      ),
      step(
        "credit",
        "msg",
        "C",
        "OV",
        "signed record: credit",
        "The service still serves the old vault, so the refund reaches it.",
        "ok",
      ),
    ],
  },
]

export function flowOf(key: string): SequenceFlow {
  const flow = FLOWS.find((f) => f.key === key)
  if (!flow)
    throw new Error(`No card flow "${key}". The flows are: ${FLOWS.map((f) => f.key).join(", ")}.`)
  return flow
}
