import type { ChapterContent } from "./types"

/** The journey. Copy is grounded in shipped product copy and DESIGN.md — see
 * src/content/claims.ts for the claim-by-claim audit trail. */
export const CHAPTERS: ChapterContent[] = [
  {
    id: "money-is-personal",
    nav: "Personal",
    kicker: "Discover zk.money",
    heading: "Money is personal.",
    paragraphs: [
      "Rent split with a friend. A gift that's nobody's business. The paycheck that buys your time back.",
      "Every payment is a piece of your life.",
    ],
    beats: ["So why does moving money onchain mean publishing it?"],
    sceneDescription:
      "A single sealed note of light — this journey's picture of one payment — forms at the center of a dark canvas and gently breathes.",
    length: 2.6,
  },
  {
    id: "a-payment-tells-a-story",
    nav: "Exposure",
    heading: "On a public chain, a payment tells a story.",
    paragraphs: [
      "On most blockchains, every transfer is broadcast to everyone, forever: who paid, who got paid, how much, and when.",
      "Follow one payment and a map appears — your salary, your rent, your friends, your habits.",
    ],
    beats: ["That's not a payments network. That's a public record of your relationships."],
    detail: {
      title: "What a transparent ledger actually shows",
      body: [
        "Addresses, amounts, and timestamps are public by design. Analytics tools cluster addresses into identities and link them to exchanges, merchants, and people.",
        "Nothing needs to be hacked — the data is simply there, for anyone, permanently.",
      ],
    },
    sceneDescription:
      "The note opens and travels along a public rail. A graph of connected accounts blooms around it — amounts, timestamps, and relationship lines multiplying until the payment is surrounded by an exposed web.",
    length: 3.2,
  },
  {
    id: "privacy-is-normal",
    nav: "Privacy",
    heading: "Privacy isn't hiding. It's normal.",
    paragraphs: [
      "You don't announce your salary at dinner. Your landlord doesn't see your medical bills. That's not secrecy — that's how money already works everywhere else.",
      "Privacy is choosing what to reveal, and to whom.",
    ],
    beats: [
      "zk.money makes that the default for onchain money. “Only you and the sender can see a transaction. Not the blockchain. Not us.”",
    ],
    sceneDescription:
      "The exposed web folds back in on itself. The note closes and seals, keeping its contents — amount and participants — inside, while the canvas calms.",
    length: 2.8,
  },
  {
    id: "proof-without-display",
    nav: "Proof",
    kicker: "Zero knowledge",
    heading: "Prove what matters. Keep the rest private.",
    paragraphs: [
      "Every zk.money payment is checked by mathematics, not by an audience.",
      "Your phone generates a zero-knowledge proof — evidence that a payment is valid which reveals nothing else. The network verifies the proof, not your life.",
    ],
    detail: {
      title: "How the proof is made",
      body: [
        "zk.money runs a full Aztec private execution environment on your phone. Transactions execute and prove locally — your keys and private state never leave the device.",
        "Aztec verifies each proof and settles to Ethereum. Validity is public; contents are not.",
      ],
    },
    sceneDescription:
      "The sealed note projects a precise geometric lattice of light outward — a proof that observers can verify. Verification pulses sweep the lattice and confirm it, while the note's interior stays shielded.",
    length: 3.4,
  },
  {
    id: "yours-means-yours",
    nav: "Ownership",
    heading: "Your money stays yours.",
    paragraphs: [
      "zk.money is self-custody without the homework. Your account is created with a passkey — Face ID, not a seed phrase. Nothing to write down.",
      "Keys live with you. No company holds your balance, and no operator can move it.",
    ],
    beats: [
      "Self-custody is real responsibility: your passkey is the key. It backs up with your passkey provider, and losing every copy means losing access.",
    ],
    detail: {
      title: "Keys, honestly",
      body: [
        "Your passkey's cryptographic secret derives the account's master key on-device. It's backed up by your passkey provider — iCloud Keychain and other supported managers — so a new phone can restore access.",
        "No recovery email and no support desk can move your funds. Neither can we.",
      ],
    },
    sceneDescription:
      "An orbit ring closes around the note and locks to a key point of light — the passkey. A thin tether runs from the note to a marker labeled 'you', and stays attached as the scene moves.",
    length: 2.8,
  },
  {
    id: "send-to-a-person",
    nav: "Tags",
    heading: "Send to a person, not an address.",
    paragraphs: [
      "0x7a3f…9c21 is not a person. alice.zk.money is.",
      "Every account gets a human tag. Anyone can send to it — and the amount, and who paid whom, stay between the two of you.",
    ],
    beats: ["Your @tag is public, but not your money."],
    detail: {
      title: "What a tag reveals",
      body: [
        "Tags are registered onchain, so a tag is intentionally public — like a username. What stays private is the activity: balances, amounts, and who transacts with whom.",
        "The registry stores only a one-way hash of the name, and payments to a tag can't be browsed by outsiders.",
      ],
    },
    sceneDescription:
      "A long raw hexadecimal address collapses, character by character, into the human name alice.zk.money with an avatar. The note travels from 'you' to Alice; outside observers see the delivery happen but the amount stays sealed.",
    length: 3.0,
  },
  {
    id: "money-by-link",
    nav: "Links",
    heading: "Money that travels by message.",
    paragraphs: [
      "No tag? Send a link. zk.money folds a payment into a link you can drop into any chat.",
      "The payment rides inside the link itself — servers never see it. If it's never claimed, you reclaim the money after the link expires.",
    ],
    beats: [
      "Add email protection, and only the right inbox can claim it — proven with a zero-knowledge check of their sign-in, not a database.",
    ],
    detail: {
      title: "Payment links, precisely",
      body: [
        "Funds wait in an escrow contract on Aztec until they're claimed in the app. The claim secret lives in the link's #fragment, which browsers never send to servers.",
        "Links expire on a schedule you pick (7–60 days); after expiry you can reclaim unclaimed funds. Requests work the other way: share a link that asks to be paid.",
      ],
    },
    sceneDescription:
      "The note folds itself into a compact capsule that slides into a chat message bubble and is delivered. On the receiving side the capsule unfolds back into a sealed note. A faint timer ring shows the expiry, and an unclaimed capsule returns to its sender.",
    length: 3.2,
  },
  {
    id: "from-ethereum",
    nav: "Bridge",
    heading: "Step in from Ethereum. Step back out.",
    paragraphs: [
      "Moving money in shouldn't publish who you are. Each deposit gets a fresh, one-time Ethereum address — used once, then never again.",
      "Send from MetaMask, Coinbase, or any Ethereum wallet. On the public side it's an ordinary transfer; the address can't be linked to your @tag.",
    ],
    beats: ["And the door swings both ways: withdraw from zk.money to any Ethereum address."],
    detail: {
      title: "One-time addresses, honestly",
      body: [
        "A fresh deposit address is derived for every deposit and swept into Aztec automatically; your phone claims the funds with no gas and no extra steps. A small flat fee is shown before you send.",
        "Observers still see that a deposit of some amount happened on Ethereum — what stays hidden is who received it. Deposits are cryptographically bound to you, and remain recoverable even if operators stop cooperating.",
      ],
    },
    sceneDescription:
      "An Ethereum gateway appears at one side. A fresh address materializes as glowing characters, the note passes through it into the private side, and the used address dissolves. A second, reversed path shows a withdrawal leaving toward Ethereum.",
    length: 3.2,
  },
  {
    id: "cannot-hold-your-money",
    nav: "Trust",
    heading: "Services can go down. They can't take your money.",
    paragraphs: [
      "zk.money is built so the people operating it have as little power as possible. Operated services can delay or refuse service — none of them can move, redirect, or take your funds.",
      "Every step is bound by cryptography: a payment can only go where you signed it to go.",
    ],
    beats: [
      "And an independent layer — Oxide — double-checks the bridge: attested hardware re-verifies every operation, and anyone can finalize a withdrawal. No single gatekeeper.",
    ],
    detail: {
      title: "The trust model, honestly",
      body: [
        "Your keys are created and used on your device; no backend ever holds them.",
        "Aztec enforces validity with zero-knowledge proofs and settles to Ethereum.",
        "Oxide is an independent verification layer for the bridge: code running in attested enclaves independently re-checks operations — value conservation, no double spends — before co-signing. Stealing pooled funds would require breaking the ZK circuits and the enclave layer at once.",
        "Honest limits: operators and relayers see service metadata (like deposit timing) and can delay or censor. Availability depends on someone running infrastructure — but the critical roles are permissionless, and your funds stay cryptographically bound to you throughout.",
      ],
    },
    sceneDescription:
      "The scene stacks into layers: you and your key, the app, operated services, the Oxide verification layer, Aztec, and Ethereum settlement. A grasping pulse from the services layer reaches for the note and is deflected; a 'delay' ripple slows the note but never detaches it from its tether to you.",
    length: 3.4,
  },
  {
    id: "feels-normal",
    nav: "Together",
    heading: "The point isn't the cryptography. It's that you stop noticing it.",
    paragraphs: [
      "Open the app, pick a person, send. Proofs are generated, fees are sponsored, addresses rotate — all beneath a payments app that feels like the ones you already know.",
      "The first private spending account.",
    ],
    sceneDescription:
      "Several tagged avatars appear and sealed notes fly between them in easy arcs — sends, links, deposits, withdrawals — while the machinery from earlier chapters recedes into faint constellation lines in the background.",
    length: 3.0,
  },
  {
    id: "finale",
    nav: "Begin",
    heading: "Move money without putting it on display.",
    paragraphs: [
      "Private, self-custodied, person-to-person electronic money — built to feel like a normal payments app.",
    ],
    sceneDescription:
      "The journey resolves: the note settles at the center one last time, calm and sealed, above the invitation to try zk.money and an index of everything the product does today.",
    length: 1,
  },
]

export const CHAPTER_IDS = CHAPTERS.map((c) => c.id)
