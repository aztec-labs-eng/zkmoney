/**
 * Dev `/dev/mock/<area>/<name>`: a production screen opened where a demo page's mock starts it, on
 * the Page's fake reads and seeded records. `/dev/mock/<area>` links every mock. The demo seed reads
 * the same URL at boot, so a move to another mock builds a new page for it.
 *
 * `/dev/mock/onboarding` only links the sign-up mocks, which open on /claim under `?mock=`.
 */
import { createContext, useContext, type ReactNode } from "react"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { WalletError } from "@obsidion/core/errors"
import type { ChainIdentity } from "@obsidion/core/types"
import { Link, useLinkClickHandler, useParams } from "react-router-dom"
import { useDemoMode } from "../dev/demoFlag"
import { useSession } from "../session/session"
import { useOpened } from "../ui/parts/useScreenFlow"
import { DepositScreen } from "../ui/deposit/DepositScreen/DepositScreen"
import { WithdrawMethodScreen } from "../ui/withdraw/WithdrawMethodScreen/WithdrawMethodScreen"
import { RequestLandingScreen } from "../ui/requests/RequestLandingScreen/RequestLandingScreen"
import { SplitLandingScreen } from "../ui/splits/SplitLandingScreen/SplitLandingScreen"
import { HomeScreen } from "../ui/home/HomeScreen/HomeScreen"
import { onboardingMockLinks } from "./onboardingMockLinks"
import { decodeDoublerInline } from "@obsidion/sdk"
import { DoublerLinkView } from "../ui/doubler/DoublerLinkView/DoublerLinkView"
import { NewDoublerScreen } from "../ui/doubler/NewDoublerScreen/NewDoublerScreen"
import { GamesScreen } from "../ui/doubler/GamesScreen/GamesScreen"
import { GameLinkFrame } from "./LinkRoute/LinkRoute"
import copy from "./devRoutes.copy"

export type MockArea = "deposit" | "withdraw" | "pay" | "home" | "doubler" | "game"

/** A mock's list entry, and the reportable error a failure mock raises as it opens. */
interface MockListing {
  group: string
  about: string
  error?: { context: string; text: string }
}

const SEND = "Send from wallet (Ethereum)"
const BRIDGE = "Bridge in"
const PAY = "Pay a request"
const SPLIT = "Pay a split"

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
  "address-withheld": {
    group: "Deposit address",
    about: "Withheld until its broadcast lands: a passkey that stores nothing",
  },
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
  "pay-ways": { group: PAY, about: "Names a bank account and Revolut: Other ways to pay" },
  "pay-unresolved": { group: PAY, about: "A payment may already be on its way: Pay again" },
  "pay-bridge-amount": { group: PAY, about: "Bridge amount: $26 from Base" },
  "pay-bridge-review": { group: PAY, about: "Review before approving" },
  "pay-bridge-approving": { group: PAY, about: "Approve the bridge in your wallet" },
  "pay-bridge-pending": { group: PAY, about: "Paying the requester: bridging" },
  "pay-bridge-filled": { group: PAY, about: "On its way to the requester" },
  "pay-bridge-failed": { group: PAY, about: "The bridge didn't go through: Try again" },
  "pay-bridge-expired": { group: PAY, about: "Expired before it filled: Try again" },
  "pay-bridge-refunded": { group: PAY, about: "Refunded on the origin chain: Try again" },
  "split": { group: SPLIT, about: "Same amounts, an open place, two paid (try ?tag=)" },
  "split-own": { group: SPLIT, about: "Own amounts, no open place: ask to be added" },
  "split-nameless": { group: SPLIT, about: "Nobody named: three open places, one paid" },
  "split-settled": { group: SPLIT, about: "Everyone has paid their share" },
  "split-mine": { group: SPLIT, about: "Signed in, with a share in your name: Home pays it" },
} satisfies Record<string, MockListing>

const LOADING = "Banners with a loader"

const HOME_MOCKS = {
  "ticket-sent": { group: LOADING, about: "A paylink's ticket is on its way to the address" },
  "deposit-detected": { group: LOADING, about: "The deposit reached the address" },
  "claiming": { group: LOADING, about: "Funds are in, the name is being claimed" },
} satisfies Record<string, MockListing>

const PASSKEY = "Passkey"
const BACKUP = "Backup passkey"
const CLAIM = "Claim and deposit"

const ONBOARDING_MOCKS = {
  "terms": { group: PASSKEY, about: "The card the passkey starts from" },
  "create": { group: PASSKEY, about: "The same card with the passkey step open" },
  "creating": { group: PASSKEY, about: "The passkey being made" },
  "passkey": { group: PASSKEY, about: "Laptop sheet: where the passkey lives" },
  "refused": { group: PASSKEY, about: "A passkey this computer refused" },
  "ready": { group: BACKUP, about: "Your passkey is ready, synced" },
  "ready-poor": { group: BACKUP, about: "Your passkey is ready, on a single device" },
  "backup": { group: BACKUP, about: "Backup picker" },
  "backup-adding": { group: BACKUP, about: "Backup picker while the backup is made" },
  "backup-refused": { group: BACKUP, about: "A backup in the sign-up passkey's own manager" },
  "backup-too-long": {
    group: BACKUP,
    about: "A backup whose credential id no backup key can carry",
  },
  "backup-provider": { group: BACKUP, about: "A backup in a manager zk.money doesn't admit" },
  "account-ready": { group: BACKUP, about: "Your account is ready, with both passkeys" },
  "draft": { group: BACKUP, about: "Home's drawn tag with the passkey made and Add backup" },
  "draft-verified": {
    group: BACKUP,
    about: "The same Home after a past user's wallet checked out",
  },
  "draft-activating": { group: BACKUP, about: "Activate's sheet while the account is made" },
  "claim": { group: CLAIM, about: "The claim" },
  "claiming": { group: CLAIM, about: "The claim running" },
  "funded": { group: CLAIM, about: "The deposit arrived" },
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
  "over-cap-lost": {
    group: DOUBLER,
    about: "Play is off and the last flip lost: any signed-in visitor settles it",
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

export type OnboardingMockName = keyof typeof ONBOARDING_MOCKS

export type DepositMockName = keyof typeof DEPOSIT_MOCKS
export type WithdrawMockName = keyof typeof WITHDRAW_MOCKS
export type PayMockName = keyof typeof PAY_MOCKS
export type HomeMockName = keyof typeof HOME_MOCKS
export type DoublerMockName = keyof typeof DOUBLER_MOCKS
export type GameMockName = keyof typeof GAME_MOCKS

const LISTS: Record<MockArea, Record<string, MockListing>> = {
  deposit: DEPOSIT_MOCKS,
  withdraw: WITHDRAW_MOCKS,
  pay: PAY_MOCKS,
  home: HOME_MOCKS,
  doubler: DOUBLER_MOCKS,
  game: GAME_MOCKS,
}

/** The mock a dev URL opens; undefined for any other URL. */
export function devMockRoute(
  pathname: string,
  search: string,
): { area: MockArea; name: string; query: URLSearchParams } | undefined {
  const match = /^\/dev\/mock\/(deposit|withdraw|pay|home|doubler|game)\/([^/]+)\/?$/.exec(pathname)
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
  useOpened(
    () =>
      error && page.platform.errors.report(new WalletError("tx.failed", error.text), error.context),
  )
  if (!name) return <MockList area={area} />
  const { screens } = page
  if (!screens) return <p className="ww-move-landing">{copy.notSeeded}</p>
  if (area === "deposit") return <DepositScreen start={screens.deposit} />
  if (area === "withdraw") return <WithdrawMethodScreen start={screens.withdraw} />
  if (area === "home") return <HomeScreen />
  if (area === "game" && (name === "games" || name === "empty")) return <GamesScreen />
  if (area === "game")
    return (
      <>
        <GamesScreen />
        <NewDoublerScreen />
      </>
    )
  if (area === "doubler" && screens.doubler)
    return (
      <GameLinkFrame>
        <DoublerLinkView link={decodeDoublerInline(screens.doubler)} fragment={screens.doubler} />
      </GameLinkFrame>
    )
  if (screens.split)
    return (
      <SplitLandingScreen
        node={node}
        chainIdentity={screens.split.chainIdentity}
        seed={screens.split.seed}
        account={!!screens.split.account}
        reports={screens.split.reports}
      />
    )
  return (
    <RequestLandingScreen
      node={node}
      chainIdentity={chainIdentity}
      start={screens.pay}
      reports={screens.payReports}
    />
  )
}

/** A link to every mock of `area`. */
function MockList({ area }: { area: MockArea }) {
  return (
    <MockGroups
      title={copy.title[area]}
      hint={copy.hint[area]}
      list={LISTS[area]}
      links={(name) => <MockLink to={`/dev/mock/${area}/${name}`}>{name}</MockLink>}
    />
  )
}

/**
 * `/dev/mock/onboarding`: a link to every sign-up mock. In the onboarding demo a link moves in-app
 * and the sign-up screen mounts on the mock its URL names. `draft` and `draft-verified` are seeded at boot, and a page
 * outside that demo has no seed, so those load afresh.
 */
export function OnboardingMockList() {
  const links = onboardingMockLinks(Object.keys(ONBOARDING_MOCKS) as OnboardingMockName[])
  const seeded = useDemoMode().scenario() === "onboarding"
  const style = { color: "var(--accent-gold)", marginRight: 10 }
  return (
    <div style={{ padding: 24 }}>
      <MockGroups
        title={copy.title.onboarding}
        hint={copy.onboardingHint}
        list={ONBOARDING_MOCKS}
        links={(name) =>
          links[name as OnboardingMockName].map(({ label, href }) =>
            seeded && !name.startsWith("draft") ? (
              <Link key={href} to={href} style={style}>
                {label}
              </Link>
            ) : (
              <a key={href} href={href} style={style}>
                {label}
              </a>
            ),
          )
        }
      />
    </div>
  )
}

/** A list's mocks under their groups, each with its links. */
function MockGroups({
  title,
  hint,
  list,
  links,
}: {
  title: string
  hint: string
  list: Record<string, MockListing>
  links: (name: string) => ReactNode
}) {
  const groups = Object.entries(list).reduce<Record<string, [string, MockListing][]>>(
    (acc, entry) => ({ ...acc, [entry[1].group]: [...(acc[entry[1].group] ?? []), entry] }),
    {},
  )
  return (
    <div className="ww-move-landing" style={{ gap: 16 }}>
      <h1>{title}</h1>
      {hint && <p style={{ color: "var(--text-secondary)" }}>{hint}</p>}
      {Object.entries(groups).map(([group, entries]) => (
        <section key={group}>
          <h2 style={{ fontSize: 16, margin: "8px 0" }}>{group}</h2>
          <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.8 }}>
            {entries.map(([name, def]) => (
              <li key={name}>
                {links(name)} <span style={{ color: "var(--text-secondary)" }}>· {def.about}</span>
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
