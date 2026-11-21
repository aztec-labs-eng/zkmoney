/**
 * Dev `/dev/mock/<area>/<name>`: a production screen opened where a demo page's mock starts it, on
 * the Page's fake reads and seeded records. `/dev/mock/<area>` links every mock. The demo seed reads
 * the same URL at boot, so a move to another mock builds a new page for it.
 */
import { createContext, useContext, type ReactNode } from "react"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { ChainIdentity } from "@obsidion/core/types"
import { useLinkClickHandler, useParams } from "react-router-dom"
import { showReportableError } from "../errors/errorModal"
import { useSession } from "../session/session"
import { useOpened } from "../ui/useScreenFlow"
import { DepositScreen } from "../features/deposit/DepositScreen/DepositScreen"
import { WithdrawMethodScreen } from "../features/withdraw/WithdrawMethodScreen/WithdrawMethodScreen"
import { RequestLandingScreen } from "../features/requests/RequestLandingScreen"
import { claimChosenName } from "../features/onboarding/oxideOnboarding"
import { decodeDoublerInline, decodeLongShotInline } from "@obsidion/sdk"
import { DoublerLinkView } from "../features/doubler/DoublerLinkView/DoublerLinkView"
import { NewDoublerScreen } from "../features/doubler/NewDoublerScreen/NewDoublerScreen"
import { GamesTab } from "./GamesTab/GamesTab"
import { decodeRedEnvelopeInline } from "@obsidion/sdk"
import { EnvelopeLinkView } from "../features/redEnvelope/EnvelopeLinkView/EnvelopeLinkView"
import { NewEnvelopeScreen } from "../features/redEnvelope/NewEnvelopeScreen/NewEnvelopeScreen"
import { FlipRequestScreen } from "../features/flipRequest/FlipRequestScreen/FlipRequestScreen"
import { NewFlipRequestScreen } from "../features/flipRequest/NewFlipRequestScreen/NewFlipRequestScreen"
import { decodeHotPotatoInline } from "@obsidion/sdk"
import { HotPotatoLinkView } from "../features/doubler/hotPotato/HotPotatoLinkView/HotPotatoLinkView"
import { NewHotPotatoScreen } from "../features/doubler/hotPotato/NewHotPotatoScreen/NewHotPotatoScreen"
import { LongShotLinkView } from "../features/longShot/LongShotLinkView/LongShotLinkView"
import { NewLongShotScreen } from "../features/longShot/NewLongShotScreen/NewLongShotScreen"
import { GameLinkFrame } from "./LinkRoute/LinkRoute"
import copy from "./devRoutes.copy"

export type MockArea =
  | "deposit"
  | "withdraw"
  | "pay"
  | "doubler"
  | "game"
  | "envelope"
  | "envelope-new"
  | "flip-request"
  | "potato"
  | "potatoes"
  | "long-shot"
  | "long-shot-game"

/** A mock's list entry, and the reportable error a failure mock raises as it opens. */
interface MockListing {
  group: string
  about: string
  error?: { context: string; text: string }
}

const SEND = "Send from wallet (Ethereum)"
const BRIDGE = "Bridge in"
const PAY = "Pay a request"

const DEPOSIT_MOCKS = {
  "landing-empty": { group: "Landing", about: "New address only, no saved wallets" },
  "landing-saved": { group: "Landing", about: "New address and two saved wallets" },
  "landing-held": {
    group: "Landing",
    about: "Deposits paused: a browser-wallet send may still land",
  },
  "picker": { group: "Flow steps", about: "Network and coin picker, the bridge chain preselected" },
  "method": {
    group: "Flow steps",
    about: "Address or wallet (try ?network=base: address is Ethereum only)",
  },
  "privacy": { group: "Flow steps", about: "Privacy notice with minimum, fee and limit" },
  "about-limits": { group: "Flow steps", about: "About limits sheet over the privacy step" },
  "about-capacity": {
    group: "Flow steps",
    about: "About network capacity sheet over the privacy step",
  },
  "address-creating": { group: "Deposit address", about: "Creating your address" },
  "address-capped": {
    group: "Deposit address",
    about: "Creating, held by addresses still publishing",
  },
  "address": { group: "Deposit address", about: "Address and QR to copy" },
  "address-waiting": { group: "Deposit address", about: "Copied, waiting for the deposit" },
  "address-read-error": {
    group: "Deposit address",
    about: "Waiting, the last balance read failed",
  },
  "address-spotted": { group: "Deposit address", about: "500 USDC spotted" },
  "address-arrived": { group: "Deposit address", about: "Arrived in the private funds" },
  "address-over-limit": { group: "Deposit address", about: "Spotted over the deposit limit" },
  "send-eth": { group: SEND, about: "Amount: 500 USDC from MetaMask" },
  "send-eth-over-limit": { group: SEND, about: "Amount over the deposit limit" },
  "send-eth-fee-changed": { group: SEND, about: "Review: the fee changed before sending" },
  "send-eth-review": { group: SEND, about: "Review, ready to send" },
  "send-eth-approving": { group: SEND, about: "Approve the transfer in your wallet" },
  "send-eth-switching": { group: SEND, about: "Switch to Ethereum in your wallet" },
  "send-eth-failed": {
    group: SEND,
    about: "The transfer failed: error over the review",
    error: {
      context: "deposit:send",
      text: "The transfer reverted on Ethereum: transfer amount exceeds balance.",
    },
  },
  "waiting-eth": { group: SEND, about: "Sent, confirming on Ethereum" },
  "arrived-eth": { group: SEND, about: "Confirmed, arriving in the private funds" },
  "landed-eth": { group: SEND, about: "In the private funds" },
  "sent-journey": { group: SEND, about: "Sent, confirms at 4s, arrives at 10s" },
  "deposit-failed": { group: SEND, about: "Failed deposit: status with an Activity link" },
  "deposit-recoverable": { group: SEND, about: "Recoverable deposit: detail sheet with Recover" },
  "bridge-in": { group: BRIDGE, about: "Amount: 500 USDC on Base" },
  "bridge-review": { group: BRIDGE, about: "Review before approving" },
  "bridging-approving": { group: BRIDGE, about: "Approve the bridge in your wallet" },
  "bridging-failed": {
    group: BRIDGE,
    about: "The bridge call failed: error over the review",
    error: { context: "deposit:bridge-in", text: "The bridge transaction reverted on Base." },
  },
  "bridging": { group: BRIDGE, about: "Bridging: the coin flips with its chain" },
  "bridged": { group: BRIDGE, about: "Filled on Ethereum, arriving in the private funds" },
  "bridge-arrived": { group: BRIDGE, about: "In the private funds" },
  "bridge-journey": { group: BRIDGE, about: "Plays bridging → arriving → arrived" },
  "bridge-refunded": { group: BRIDGE, about: "Refunded on the origin chain" },
  "bridge-expired": { group: BRIDGE, about: "Expired before it filled" },
  "bridge-not-sent": { group: BRIDGE, about: "The bridge call never went through" },
  "switch-account": { group: BRIDGE, about: "Saved Ledger is not the connected account" },
} satisfies Record<string, MockListing>

const WITHDRAW_MOCKS = {
  "landing": { group: "Landing", about: "Banners and New address, no saved wallets" },
  "landing-saved": { group: "Landing", about: "Two saved wallets with privacy rings" },
  "landing-no-bridge": { group: "Landing", about: "No bridge routes" },
  "address": { group: "Address", about: "Empty field" },
  "address-fresh": { group: "Address", about: "Resolved, High privacy" },
  "address-used": { group: "Address", about: "Has transactions, Medium privacy" },
  "address-exposed": { group: "Address", about: "Linked deposit, Exposed" },
  "address-ens": { group: "Address", about: "rainbow.eth resolved" },
  "address-screened": {
    group: "Address",
    about: "Screening refuses the address: its message in red, Continue off",
  },
  "address-screen-error": {
    group: "Address",
    about: "Screening didn't answer: Couldn't verify, Retry, Continue off",
  },
  "address-timeout": {
    group: "Address",
    about: "The address read timed out: Couldn't verify, Retry, Continue on",
  },
  "address-checking": { group: "Address", about: "Reads still running" },
  "etherfi": { group: "ether.fi", about: "Empty field, the three steps" },
  "etherfi-saved": { group: "ether.fi", about: "The saved ether.fi Cash address with Change" },
  "etherfi-confirmed": { group: "ether.fi", about: "Address confirmed" },
  "etherfi-account": {
    group: "ether.fi",
    about: "Cash account with no Ethereum deposit yet: confirm it",
  },
  "etherfi-rejected": { group: "ether.fi", about: "Not an ether.fi address: Continue off" },
  "etherfi-unknown": { group: "ether.fi", about: "The check didn't finish: Continue on" },
  "amount": { group: "Amount", about: "Ethereum, DAI, empty" },
  "amount-typed": { group: "Amount", about: "500 DAI typed, the quote in" },
  "amount-swap": { group: "Amount", about: "500 DAI to USDC on Ethereum" },
  "amount-bridge": { group: "Amount", about: "500 DAI to USDC on Base, bridge quote in" },
  "amount-etherfi": {
    group: "Amount",
    about: "ether.fi Cash address: USDC or USDT only",
  },
  "amount-max": { group: "Amount", about: "MAX: the whole balance, every fee inside it" },
  "amount-to-typed": {
    group: "Amount",
    about: "100 USDC typed in To: From solves to what yields it",
  },
  "amount-fee-floor": {
    group: "Amount",
    about: "0.30 DAI, under the $0.50 fee: To 0, Continue off, a press names the fee",
  },
  "amount-fast-checking": {
    group: "Amount",
    about: "The speed offer still loading: both cards disabled, checking",
  },
  "amount-fast-none": {
    group: "Amount",
    about: "Zero tip: Fast not available, Standard about 30 min",
  },
  "amount-eta-none": {
    group: "Amount",
    about: "The speed read fails: Fast not available, Standard with no ETA",
  },
  "picker": { group: "Amount", about: "Network and coin picker over the amount" },
  "amount-over-balance": { group: "Amount", about: "2,000 DAI over a 1,240.50 balance" },
  "gas": { group: "Gas", about: "No ETH on the address, $5 default" },
  "gas-has-eth": { group: "Gas", about: "The address holds ETH, None preselected" },
  "gas-short": {
    group: "Gas",
    about: "A 503 DAI balance covers $1 of gas but not $5: $1 preselected",
  },
  "review": { group: "Review", about: "Ethereum, USDC, $5 gas, Fast" },
  "review-dai": { group: "Review", about: "DAI direct, Standard" },
  "review-bridge": { group: "Review", about: "USDC on Base, no gas" },
  "review-fee-changed": { group: "Review", about: "Review: the fee changed before confirming" },
  "status-building": { group: "Status", about: "Building the proof: the keep-open banner" },
  "status-passkey": {
    group: "Status",
    about: "The passkey prompt is up: the Confirm with your passkey chip",
  },
  "status-proving": { group: "Status", about: "Proving: the keep-open banner" },
  "status-submitting": { group: "Status", about: "Sending the proof: the keep-open banner" },
  "status-l2-mined": { group: "Status", about: "Mined on L2: releasing to Ethereum" },
  "status-awaiting-proven": {
    group: "Status",
    about: "Waiting for the proof: releasing to Ethereum",
  },
  "status-finalizing": { group: "Status", about: "Releasing to Ethereum" },
  "status-swapping": { group: "Status", about: "Swapping to USDC: releasing to Ethereum" },
  "withdraw-journey": {
    group: "Status",
    about: "Plays withdrawing (passkey, then proof) → releasing → done",
  },
  "status-bridging": { group: "Status", about: "Bridging: releasing to Base" },
  "done": { group: "Done", about: "USDC on Ethereum with $5 of gas" },
  "done-bridge": { group: "Done", about: "USDC on Base" },
  "done-dai": { group: "Done", about: "DAI on Ethereum" },
  "failed": { group: "Done", about: "The withdrawal didn't complete" },
  "recoverable": { group: "Done", about: "The swap didn't complete" },
} satisfies Record<string, MockListing>

const PAY_MOCKS = {
  "pay-sheet": {
    group: PAY,
    about: "The pay flow: network and coin, then the address or a wallet",
  },
  "pay-unresolved": { group: PAY, about: "A payment may already be on its way: Pay again" },
  "pay-bridge-amount": { group: PAY, about: "Bridge amount: $26 from Base" },
  "pay-bridge-review": { group: PAY, about: "Review before approving" },
  "pay-bridge-approving": { group: PAY, about: "Approve the bridge in your wallet" },
  "pay-bridge-pending": { group: PAY, about: "Paying the requester: bridging" },
  "pay-bridge-filled": { group: PAY, about: "On its way to the requester" },
  "pay-bridge-failed": { group: PAY, about: "The bridge didn't go through: Try again" },
  "pay-bridge-expired": { group: PAY, about: "Expired before it filled: Try again" },
  "pay-bridge-refunded": { group: PAY, about: "Refunded on the origin chain: Try again" },
} satisfies Record<string, MockListing>

const DOUBLER = "Doubler"

const DOUBLER_MOCKS = {
  "pot": { group: DOUBLER, about: "A $40 pot, 47h left: Play opens heads or tails" },
  "won": { group: DOUBLER, about: "Play, flip, and win (?wait=<s> sets the flip's wait)" },
  "lost": { group: DOUBLER, about: "Play, flip, and lose: the pot doubles" },
  "beaten": { group: DOUBLER, about: "Someone flips first: the new pot is offered" },
  "pending-mine": { group: DOUBLER, about: "This wallet's flip in the air" },
  "pending-other": {
    group: DOUBLER,
    about: "Another player's flip: its side shows once its round is out",
  },
  "expired": { group: DOUBLER, about: "Nobody played for 48h" },
  "admin": { group: DOUBLER, about: "Your game: its treasury shows, and a withdrawal lands" },
  "admin-failed": { group: DOUBLER, about: "Your game: the treasury withdrawal fails" },
  "history": { group: DOUBLER, about: "Six past flips under the pot, two of them yours" },
  "empty": { group: DOUBLER, about: "A win emptied the treasury: no pot is open" },
  "empty-admin": { group: DOUBLER, about: "Your game, its treasury empty: no pot is open" },
  "over-cap": {
    group: DOUBLER,
    about: "A win would pay past the token's transfer limit: play is off",
  },
  "doubler-won": { group: DOUBLER, about: "Doubler: play and win, then hold or withdraw the pot" },
  "doubler-lost": { group: DOUBLER, about: "Doubler: play and lose: the pot doubles" },
  "doubler-held": { group: DOUBLER, about: "Doubler: you hold the pot; the withdrawal lands" },
  "doubler-held-fails": {
    group: DOUBLER,
    about: "Doubler: you hold the pot; the withdrawal fails",
  },
  "doubler-other": { group: DOUBLER, about: "Doubler: another player holds the pot" },
} satisfies Record<string, MockListing>

const GAME_MOCKS = {
  open: { group: DOUBLER, about: "Set up a game and open it (?wait=<s> sets the open's wait)" },
  failed: { group: DOUBLER, about: "Set up a game: the open fails" },
  games: { group: DOUBLER, about: "Your games, one made with an older version" },
  empty: { group: DOUBLER, about: "No games yet" },
} satisfies Record<string, MockListing>

const ENVELOPE = "Red envelope"
const ENVELOPE_SENDER = "Your envelope"

const ENVELOPE_MOCKS = {
  "closed": {
    group: ENVELOPE,
    about: "3 of 8 opened: Open claims a share (?wait=<s> sets its round's wait)",
  },
  "visitor": { group: ENVELOPE, about: "Nobody signed in: sign up to open a share" },
  "opening": { group: ENVELOPE, about: "This wallet's claim waits for its drand round" },
  "reveal": {
    group: ENVELOPE,
    about: "The claim's round is out: the settle reveals the luckiest share",
  },
  "best": { group: ENVELOPE, about: "This wallet's share is the best so far" },
  "opened": { group: ENVELOPE, about: "This wallet's share, not the best" },
  "too-late": { group: ENVELOPE, about: "Every share was taken before this wallet opened one" },
  "came-late": { group: ENVELOPE, about: "This wallet's claim came after the last share" },
  "expired": { group: ENVELOPE, about: "The deadline passed: anyone sends the rest back" },
  "expired-waiting": {
    group: ENVELOPE,
    about: "The deadline passed: the rest goes back after the grace",
  },
  "refunded": { group: ENVELOPE, about: "The unclaimed rest went back to the sender" },
  "group": { group: ENVELOPE, about: "All 8 shares opened, this wallet's fourth" },
  "claim-failed": { group: ENVELOPE, about: "Open: the claim fails" },
  "on-its-way": {
    group: ENVELOPE,
    about: "The envelope's open lands in 20s: it shows once it has",
  },
  "read-failed": { group: ENVELOPE, about: "Reading the envelope fails: Show details reports it" },
  "sender": { group: ENVELOPE_SENDER, about: "Your envelope, 5 of 8 opened: its link to share" },
  "sender-expired": { group: ENVELOPE_SENDER, about: "Your envelope closed: get the rest back" },
} satisfies Record<string, MockListing>

const ENVELOPE_NEW_MOCKS = {
  new: {
    group: ENVELOPE,
    about: "Set up an envelope and fund it (?wait=<s> sets the open's wait)",
  },
  failed: { group: ENVELOPE, about: "Set up an envelope: the open fails" },
  list: { group: ENVELOPE, about: "Your envelopes, one made with an older version" },
  empty: { group: ENVELOPE, about: "No envelopes yet" },
} satisfies Record<string, MockListing>

const PAYER = "Paying someone's request"
const REQUESTER = "Your request"
const FLIP_GAMES = "Games page"

const FLIP_REQUEST_MOCKS = {
  "offer": { group: PAYER, about: "Pay $20 or flip for $40: a flip lands tails (?wait=<s>)" },
  "offer-heads": { group: PAYER, about: "Pay or flip: a flip lands heads, you pay $40" },
  "flip-failed": { group: PAYER, about: "The flip fails after the passkey: error on the sheet" },
  "in-the-air": { group: PAYER, about: "Your flip in the air, lands tails" },
  "settled-tails": { group: PAYER, about: "Your flip landed tails: you pay nothing" },
  "settled-heads": { group: PAYER, about: "Your flip landed heads: you paid $40" },
  "not-opted-in": { group: PAYER, about: "The requester never opened the flip: pay only" },
  "watcher": { group: PAYER, about: "Someone else flipped: the coin lands heads" },
  "opening": { group: REQUESTER, about: "Opening your request for a flip" },
  "waiting": { group: REQUESTER, about: "Waiting for them to pay or flip: share the link" },
  "their-flip": { group: REQUESTER, about: "They flipped: heads, you collect $40" },
  "their-flip-tails": { group: REQUESTER, about: "They flipped: tails, nobody pays" },
  "collected": { group: REQUESTER, about: "Their flip landed heads: you got $40" },
  "nobody-paid": { group: REQUESTER, about: "Their flip landed tails: nobody pays" },
  "new": { group: FLIP_GAMES, about: "Set up a flip request and open it" },
  "new-failed": { group: FLIP_GAMES, about: "Set up a flip request: the open fails" },
  "games": {
    group: FLIP_GAMES,
    about: "Your flip requests in each state, one of an older version",
  },
} satisfies Record<string, MockListing>

const POTATO = "Hot potato"

const POTATO_MOCKS = {
  "cold": {
    group: POTATO,
    about: "A $10 pot nobody has grabbed: the clock waits for the first grab",
  },
  "cold-opener": { group: POTATO, about: "Your game, nobody has grabbed it: you can cancel" },
  "ticking": {
    group: POTATO,
    about: "Someone holds it, 7:42 left: grab it (?wait=<s> sets the grab's wait)",
  },
  "mine": { group: POTATO, about: "You hold it, 4:10 left" },
  "last-seconds": { group: POTATO, about: "Someone holds it, 41 s left: the warning shows" },
  "landing": {
    group: POTATO,
    about: "A grab just landed: the clock restarts once its block is in",
  },
  "beaten": { group: POTATO, about: "Someone grabs first: the new price shows" },
  "ran-out": { group: POTATO, about: "Time's up, someone else held it: settle" },
  "ran-out-mine": {
    group: POTATO,
    about: "Time's up and you held it: settle, then the winnings move home",
  },
  "won": { group: POTATO, about: "Someone settled for you: move your winnings" },
  "settled": { group: POTATO, about: "Game over, someone else won" },
  "cancelled": { group: POTATO, about: "The opener cancelled before anyone grabbed" },
} satisfies Record<string, MockListing>

const POTATO_GAME_MOCKS = {
  "new": {
    group: POTATO,
    about: "Set up a hot potato and open it (?wait=<s> sets the open's wait)",
  },
  "new-failed": { group: POTATO, about: "Set up a hot potato: the open fails" },
  "games": { group: POTATO, about: "Your hot potatoes, one made with an older version" },
} satisfies Record<string, MockListing>

export type PotatoMockName = keyof typeof POTATO_MOCKS
export type PotatoGameMockName = keyof typeof POTATO_GAME_MOCKS
const LONG_SHOT = "Long shot"

const LONG_SHOT_MOCKS = {
  "pot": { group: LONG_SHOT, about: "A $10 pot, 47h left: pick odds from 2x to 1,001x" },
  "won": { group: LONG_SHOT, about: "Play, spin, and win (?wait=<s> sets the shot's wait)" },
  "lost": { group: LONG_SHOT, about: "Play, spin, and lose: the pot grows by the stake" },
  "beaten": { group: LONG_SHOT, about: "Someone plays first: the same odds on the new pot" },
  "pending-mine": { group: LONG_SHOT, about: "This wallet's 100x shot in the air" },
  "pending-other": {
    group: LONG_SHOT,
    about: "Another player's shot: how it landed shows once its round is out",
  },
  "expired": { group: LONG_SHOT, about: "Nobody played for 48h" },
  "too-small": { group: LONG_SHOT, about: "A $2 pot: 1,000x is out of reach until $9.99" },
  "admin": { group: LONG_SHOT, about: "Your game: its treasury shows, and a withdrawal lands" },
  "history": { group: LONG_SHOT, about: "Six past shots under the pot, two of them yours" },
} satisfies Record<string, MockListing>

const LONG_SHOT_GAME_MOCKS = {
  open: { group: LONG_SHOT, about: "Set up a game and open it (?wait=<s> sets the open's wait)" },
  failed: { group: LONG_SHOT, about: "Set up a game: the open fails" },
  games: { group: LONG_SHOT, about: "Your games: Long shots beside a doubler" },
} satisfies Record<string, MockListing>

export type DepositMockName = keyof typeof DEPOSIT_MOCKS
export type WithdrawMockName = keyof typeof WITHDRAW_MOCKS
export type PayMockName = keyof typeof PAY_MOCKS
export type DoublerMockName = keyof typeof DOUBLER_MOCKS
export type GameMockName = keyof typeof GAME_MOCKS
export type EnvelopeMockName = keyof typeof ENVELOPE_MOCKS
export type EnvelopeNewMockName = keyof typeof ENVELOPE_NEW_MOCKS
export type FlipRequestMockName = keyof typeof FLIP_REQUEST_MOCKS
export type LongShotMockName = keyof typeof LONG_SHOT_MOCKS
export type LongShotGameMockName = keyof typeof LONG_SHOT_GAME_MOCKS

const LISTS: Record<MockArea, Record<string, MockListing>> = {
  "deposit": DEPOSIT_MOCKS,
  "withdraw": WITHDRAW_MOCKS,
  "pay": PAY_MOCKS,
  "doubler": DOUBLER_MOCKS,
  "game": GAME_MOCKS,
  "envelope": ENVELOPE_MOCKS,
  "envelope-new": ENVELOPE_NEW_MOCKS,
  "flip-request": FLIP_REQUEST_MOCKS,
  "potato": POTATO_MOCKS,
  "potatoes": POTATO_GAME_MOCKS,
  "long-shot": LONG_SHOT_MOCKS,
  "long-shot-game": LONG_SHOT_GAME_MOCKS,
}

/** The mock a dev URL opens; undefined for any other URL. */
export function devMockRoute(
  pathname: string,
  search: string,
): { area: MockArea; name: string; query: URLSearchParams } | undefined {
  const match =
    /^\/dev\/mock\/(deposit|withdraw|pay|doubler|game|envelope|envelope-new|flip-request|potato|potatoes|long-shot|long-shot-game)\/([^/]+)\/?$/.exec(
      pathname,
    )
  if (!match) return undefined
  return { area: match[1] as MockArea, name: match[2]!, query: new URLSearchParams(search) }
}

/** Builds the boot of the mock the location now names; a demo page's boot provides it. */
export const MockFollow = createContext<(() => void) | undefined>(undefined)

/** The mock the route names, or the list of its area's mocks. */
export function DevMock({
  area,
  node,
  chainIdentity,
}: {
  area: MockArea
  node: AztecNode
  chainIdentity?: ChainIdentity
}) {
  const { name } = useParams()
  const { page } = useSession()
  const error = name ? LISTS[area][name]?.error : undefined
  useOpened(() => error && showReportableError(new Error(error.text), error.context))
  if (!name) return <MockList area={area} />
  const { screens } = page
  if (!screens) return <p className="ww-move-landing">{copy.notSeeded}</p>
  if (area === "deposit")
    return <DepositScreen claimName={claimChosenName} start={screens.deposit} />
  if (area === "withdraw") return <WithdrawMethodScreen start={screens.withdraw} />
  if (area === "game" && (name === "games" || name === "empty")) return <GamesTab />
  if (area === "game")
    return (
      <>
        <GamesTab />
        <NewDoublerScreen />
      </>
    )
  if (area === "envelope-new" && (name === "list" || name === "empty")) return <GamesTab />
  if (area === "envelope-new")
    return (
      <>
        <GamesTab />
        <NewEnvelopeScreen />
      </>
    )
  if (area === "envelope" && screens.envelope)
    return (
      <GameLinkFrame>
        <EnvelopeLinkView
          link={decodeRedEnvelopeInline(screens.envelope)}
          fragment={screens.envelope}
          visitor={name === "visitor"}
        />
      </GameLinkFrame>
    )
  if (area === "flip-request" && name === "games") return <GamesTab />
  if (area === "flip-request" && name.startsWith("new"))
    return (
      <>
        <GamesTab />
        <NewFlipRequestScreen />
      </>
    )
  if (area === "flip-request" && screens.flipRequest)
    return <FlipRequestScreen fragment={screens.flipRequest} />
  if (area === "doubler" && screens.doubler)
    return (
      <GameLinkFrame>
        <DoublerLinkView link={decodeDoublerInline(screens.doubler)} fragment={screens.doubler} />
      </GameLinkFrame>
    )
  if (area === "potatoes" && name === "games") return <GamesTab />
  if (area === "potatoes")
    return (
      <>
        <GamesTab />
        <NewHotPotatoScreen />
      </>
    )
  if (area === "potato" && screens.hotPotato)
    return (
      <HotPotatoLinkView
        link={decodeHotPotatoInline(screens.hotPotato)}
        fragment={screens.hotPotato}
      />
    )
  if (area === "long-shot-game" && name === "games") return <GamesTab />
  if (area === "long-shot-game")
    return (
      <>
        <GamesTab />
        <NewLongShotScreen />
      </>
    )
  if (area === "long-shot" && screens.longShot)
    return (
      <LongShotLinkView link={decodeLongShotInline(screens.longShot)} fragment={screens.longShot} />
    )
  return <RequestLandingScreen node={node} chainIdentity={chainIdentity} start={screens.pay} />
}

/** A link to every mock of `area`. */
function MockList({ area }: { area: MockArea }) {
  const groups = Object.entries(LISTS[area]).reduce<Record<string, [string, MockListing][]>>(
    (acc, entry) => ({ ...acc, [entry[1].group]: [...(acc[entry[1].group] ?? []), entry] }),
    {},
  )
  return (
    <div className="ww-move-landing" style={{ gap: 16 }}>
      <h1>{copy.title[area]}</h1>
      {copy.hint[area] && <p style={{ color: "var(--text-secondary)" }}>{copy.hint[area]}</p>}
      {Object.entries(groups).map(([group, entries]) => (
        <section key={group}>
          <h2 style={{ fontSize: 16, margin: "8px 0" }}>{group}</h2>
          <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.8 }}>
            {entries.map(([name, def]) => (
              <li key={name}>
                <MockLink to={`/dev/mock/${area}/${name}`}>{name}</MockLink>{" "}
                <span style={{ color: "var(--text-secondary)" }}>· {def.about}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

/** Moves in-app and builds the mock's page; with no demo boot to follow, loads the page afresh. */
function MockLink({ to, children }: { to: string; children: ReactNode }) {
  const follow = useContext(MockFollow)
  const navigate = useLinkClickHandler(to)
  return (
    <a
      href={to}
      style={{ color: "var(--accent-gold)" }}
      onClick={
        follow &&
        ((event) => {
          navigate(event)
          if (event.defaultPrevented) follow()
        })
      }
    >
      {children}
    </a>
  )
}
