import type {
  ActivityItem,
  DepositToken,
  EngineDeposit,
  EngineInvestLine,
  RequestLinkShare,
  ShortLinkStatus,
} from "@obsidion/mobile-engine/protocol"
import type { WalletAccount } from "../engineClient/engineClient.ts"
import { copy } from "./receive.copy.ts"

/** A deposit the activity lists from when it reaches Ethereum, before the balance holds it. */
const onTheWay = (item: ActivityItem) => item.kind === "deposit" && item.pending

/** A request no one has paid, or a split whose shares no one has, which brings no funds. */
const unpaid = (item: ActivityItem) =>
  (item.kind === "request" && !item.paid) || item.kind === "split"

/** The Wallet, Savings or Invest holds money. */
const holdsMoney = ({ balance, savings, invest }: WalletAccount) =>
  [balance, savings?.balance, invest?.total].some((held) => !!held && BigInt(held.atomic) > 0n)

/**
 * The account has had no money yet: nothing in the Wallet, Savings or Invest, and an activity read
 * in full that lists nothing but deposits still on their way and requests no one has paid. A new
 * account's @tag registers with its first deposit, so until that deposit lands Receive waits for it,
 * and Accounts' setup card follows it. With no deposit listed, the $0 must be read in full too, and
 * the @tag not registered: a registered one had its first deposit, though the activity may still
 * miss it, or the move that took it to Savings, after a log-in. A deposit on its way keeps the
 * balance's read open until it lands.
 */
export function unfunded(account: WalletAccount | undefined) {
  if (!account?.balance || !account.activity?.complete || holdsMoney(account)) return false
  const items = account.activity.items.filter((item) => !unpaid(item))
  if (items.length) return items.every(onTheWay)
  return account.balance.complete && !!(account.registering || account.unregistered)
}

/**
 * The account has money, or has moved some: the Wallet, Savings or Invest holds any, or its
 * activity lists anything but a deposit still on its way or a request no one has paid.
 */
export function funded(account: WalletAccount | undefined) {
  if (!account) return false
  return (
    holdsMoney(account) ||
    !!account.activity?.items.some((item) => !onTheWay(item) && !unpaid(item))
  )
}

/**
 * The account has had no money yet, as Accounts' setup card and Receive read it: `unfunded`, once
 * its past money is read back, or, for the account a sign-up opened, anything short of `funded`. A
 * new account has had no money, so its card shows from Accounts' first frame while the reads that
 * prove its $0 still run: its activity reads in full only once the scan of its history reaches the
 * chain's head.
 */
export function noMoneyYet(account: WalletAccount | undefined, signedUp: boolean) {
  const read = !account?.balance?.rebuilding
  return (read && unfunded(account)) || (signedUp && !!account && !funded(account))
}

/**
 * The address of the account a sign-up opened, while it shows no money: `held` is the one kept so
 * far. The page posts the account a sign-up opened while the app's sign-up still runs, before it
 * replies. It ends once a read shows money, and once the page holds no account, as after a log out
 * or a page iOS or Android ended, so an account that opens again waits for its reads.
 */
export function signedUpAccount(
  held: string | undefined,
  account: WalletAccount | undefined,
  signingUp: boolean,
): string | undefined {
  if (!account || funded(account)) return undefined
  if (signingUp) return account.address
  return held === account.address ? held : undefined
}

/**
 * Where the account's deposit on its way stands, if one is: still moving, or added and not yet in
 * the balance. Before the first money, Accounts' setup card follows it.
 */
export function onItsWay(deposits: readonly EngineDeposit[] | undefined) {
  const moving = deposits?.find(({ stage }) => stage === "arriving" || stage === "added")
  return moving?.stage as "arriving" | "added" | undefined
}

/**
 * The build offers Add money's Connect wallet path. Off unless `EXPO_PUBLIC_CONNECT_WALLET=true` at
 * build time, and then Add money offers the deposit address alone.
 */
export const CONNECT_WALLET = process.env.EXPO_PUBLIC_CONNECT_WALLET === "true"

/** What the deposit address page shows. Before the first copy, the address to copy. */
export type DepositView = "copy" | EngineDeposit["stage"]

export function depositView(copied: boolean, deposit: EngineDeposit | undefined): DepositView {
  const stage = deposit?.stage ?? "waiting"
  return stage === "waiting" && !copied ? "copy" : stage
}

/**
 * The build lets Add money's network change. Off unless `EXPO_PUBLIC_OTHER_NETWORKS=true` at build
 * time, and then Ethereum is the only network.
 */
export const OTHER_NETWORKS = process.env.EXPO_PUBLIC_OTHER_NETWORKS === "true"

/**
 * The networks Add money lists. Only Ethereum takes a deposit address: the rest add money through a
 * connected wallet.
 */
// ponytail: a fixed list; take the bridge's routes when Connect wallet lands.
export const NETWORKS = ["ethereum", "arbitrum", "base", "optimism", "polygon"] as const

export type Network = (typeof NETWORKS)[number]

/**
 * The test network the page's L1 is, by the network the page reports, or none on mainnet and in the
 * demo. Add money and Accounts' setup card name it where they would say Ethereum, and Add money
 * names its tokens as test tokens.
 */
export function testNetworkName(network: string | undefined): string | undefined {
  return network === "testnet" || network === "sandbox" ? copy.testNetworks[network] : undefined
}

/**
 * The tokens whose symbol or name holds the search, in either case. One whose symbol or name is the
 * search leads, as ETH does for "eth" and "ether", which USDT's name, Tether, holds too.
 */
export function searchTokens<T extends { symbol: string; name: string }>(
  tokens: T[],
  query: string,
) {
  const q = query.trim().toLowerCase()
  const other = (t: T) => Number(t.symbol.toLowerCase() !== q && t.name.toLowerCase() !== q)
  return tokens
    .filter((t) => `${t.symbol} ${t.name}`.toLowerCase().includes(q))
    .sort((a, b) => other(a) - other(b))
}

/** What Add money deposits on Ethereum: a token it takes, or the coin an investing asset takes. */
export type DepositRow = { key: string; symbol: string; name: string } & (
  | { token: DepositToken }
  | { line: EngineInvestLine }
)

/**
 * The rows Add money lists for the search: the tokens, then the investing assets' coins.
 * ponytail: the coins follow Wallet's, as the web's `orderAddMoneyTokens` lists ETH after USDC, USDT
 * and DAI. A Wallet coin outside those needs the engine to order the whole list, since
 * `orderAddMoneyTokens` runs in the page only.
 */
export function depositRows(
  tokens: readonly DepositToken[],
  invest: readonly EngineInvestLine[],
  query: string,
): DepositRow[] {
  return searchTokens(
    [
      ...tokens.map((token) => ({
        key: token.address,
        symbol: token.symbol,
        name: token.name,
        token,
      })),
      ...invest.flatMap((line) => (line.coin ? [{ key: line.id, ...line.coin, line }] : [])),
    ],
    query,
  )
}

/**
 * An address split as the web wallet's L1 addresses are, and as MetaMask splits them: the first 7
 * characters (with `0x`) and the last 5 stand out. A value too short to split is all `head`.
 */
export function addressParts(address: string) {
  if (address.length <= 12) return { head: address, middle: "", tail: "" }
  return { head: address.slice(0, 7), middle: address.slice(7, -5), tail: address.slice(-5) }
}

/**
 * The Activity item that says the request link `id` was paid: the paying transfer once it
 * succeeded, else the paid link.
 */
export function paidRequest(
  items: readonly ActivityItem[] | undefined,
  id: string | undefined,
): ActivityItem | undefined {
  if (id === undefined) return undefined
  return items?.find(
    (item) =>
      item.id === id &&
      ((item.kind === "transfer" && item.state === "success") ||
        (item.kind === "request" && item.paid)),
  )
}

/**
 * What a hand-out of the request link `made` gives, what Receive's code holds, and how its short
 * form's publish stands, from the page's `requestLink` while that follows the same link. The code
 * holds the link itself until its short form is published, as the web's does.
 */
export function requestLinkCode(
  made: { id: string; url: string } | undefined,
  share: RequestLinkShare | undefined,
): { url?: string; qrUrl?: string; status: ShortLinkStatus } {
  const short = made && share?.id === made.id ? share : undefined
  return {
    url: short?.url ?? made?.url,
    qrUrl: short?.qrUrl ?? made?.url,
    status: short?.status ?? "idle",
  }
}

/**
 * Whether Copy link's last copy, `copied`, is what a hand-out of `current` gives now: `current` is
 * the link Receive shows for what is typed. A failed publish leaves a fresh short link, so a copy of
 * the one before no longer counts.
 */
export const linkCopied = (
  current: { id: string; url: string } | undefined,
  share: RequestLinkShare | undefined,
  copied: string | undefined,
) => !!current && copied === requestLinkCode(current, share).url
