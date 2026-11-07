/**
 * Dev-only `/pay/<tag>?mock=<view>[&network=<slug|chainId>][&coin=<symbol>]`: opens the pay page's
 * deposit flow, or its bridge screens, for a $25 request with fake data: the resolved
 * address, a connected wallet, the bridge quotes and the bridge's status. `?mock=list` links every
 * view. Demo mode only (`?demo=onboarding` once per tab), whose fakes keep the rest off the network.
 *
 * The sheets read the seed when they mount; closing one ends it. Nothing is saved: a payment's
 * status lives in its sheet. `import.meta.env.DEV` is a build-time literal at every call site.
 */
import { Link } from "react-router-dom"
import { parseUnits } from "viem"
import type { BridgeInProvider, RequestInlinePacket } from "@obsidion/front-core"
import { buildErc20TransferUri } from "../features/requests/eip681"
import type { AccountlessResolveResult } from "../features/requests/accountlessRequest"
import { isDemoMode } from "./demoFlag"
import { DEMO_L1_TOKEN } from "./fakeL1Rpc"
import {
  chainFor,
  decimalsOf,
  mockBridgeIn,
  mockBridgeRecord,
  mockState,
  SIPA,
  type BridgeStatus,
  type DepositSeed,
  type MockConfig,
  type MockPage,
} from "./mockDeposit"

const REQUESTED = parseUnits("25", 18)
const FEE = parseUnits("1", 18)
/** The request's $26 gross lands from about 26.03 on the origin chain at the fake bridge's 0.1%. */
const BRIDGED = { input: "26.03", output: "26", fee: "0.03" }

export interface PaySeed {
  /** A payment from this browser may still land. */
  unresolved?: boolean
  bridge?: DepositSeed["bridge"]
  /** The network and coin the flow starts on. */
  origin?: { chainId: number; symbol: string }
}

export interface PayMock {
  name: string
  packet: RequestInlinePacket
  result: AccountlessResolveResult
  /** The fake wallet starts connected. */
  connected: boolean
  /** Unset once a sheet closes, and on `list`. */
  seed?: PaySeed
}

interface MockDef {
  about: string
  bridge?: { step: "amount" | "progress" | "status"; sending?: boolean; status?: BridgeStatus }
  unresolved?: boolean
}

const MOCKS: Record<string, MockDef> = {
  "pay-sheet": { about: "The pay flow: network and coin, then the address or a wallet" },
  "pay-unresolved": {
    about: "A payment may already be on its way: Pay again",
    unresolved: true,
  },
  "pay-bridge-amount": { about: "Bridge amount: $26 from Base", bridge: { step: "amount" } },
  "pay-bridge-review": { about: "Review before approving", bridge: { step: "progress" } },
  "pay-bridge-approving": {
    about: "Approve the bridge in your wallet",
    bridge: { step: "progress", sending: true },
  },
  "pay-bridge-pending": {
    about: "Paying @<tag>: bridging",
    bridge: { step: "status", status: "pending" },
  },
  "pay-bridge-filled": {
    about: "On its way to @<tag>",
    bridge: { step: "status", status: "filled" },
  },
  "pay-bridge-failed": {
    about: "The bridge didn't go through: Try again",
    bridge: { step: "status", status: "failed" },
  },
  "pay-bridge-expired": {
    about: "Expired before it filled: Try again",
    bridge: { step: "status", status: "expired" },
  },
  "pay-bridge-refunded": {
    about: "Refunded on the origin chain: Try again",
    bridge: { step: "status", status: "refunded" },
  },
}

interface PayMockState {
  parsed?: { at: string; mock: PayMock | undefined }
  ended: boolean
  provider?: BridgeInProvider
}

const payState = (page: MockPage) => mockState<PayMockState>(page, "pay", () => ({ ended: false }))

/** The mock `/pay/<tag>` was opened with; undefined anywhere else, and outside demo mode. */
export function mockPay(page: MockPage): PayMock | undefined {
  if (!import.meta.env.DEV || typeof window === "undefined" || !isDemoMode()) return undefined
  const tag = /^\/pay\/([^/]+)\/?$/.exec(window.location.pathname)?.[1]
  if (!tag) return undefined
  const state = payState(page)
  if (!state) return undefined
  const at = `${tag}${window.location.search}`
  if (state.parsed?.at !== at) {
    state.ended = false
    const mock = parse(decodeURIComponent(tag).toLowerCase(), window.location.search, page.config)
    state.parsed = { at, mock }
  }
  const { parsed } = state
  if (state.ended && parsed.mock?.seed) parsed.mock = { ...parsed.mock, seed: undefined }
  return parsed.mock
}

/** Closing a sheet ends the seed: the next open starts the real way, still on the fakes. */
export function endPayMock(page: MockPage): void {
  const state = payState(page)
  if (state) state.ended = true
}

function parse(tag: string, search: string, config: MockConfig): PayMock | undefined {
  const q = new URLSearchParams(search)
  const name = q.get("mock")
  const def = name && name !== "list" ? MOCKS[name] : undefined
  if (!name || (name !== "list" && !def)) return undefined
  const { l1ChainId } = config
  const packet: RequestInlinePacket = {
    requestId: `0x00${"5a".repeat(31)}`,
    requesterTag: tag,
    amountAtomic: REQUESTED,
    tokenSymbol: "DAI",
    tokenDecimals: 18,
    networkId: "",
  }
  const result: AccountlessResolveResult = {
    sipaAddress: SIPA,
    token: DEMO_L1_TOKEN,
    decimals: 18,
    feeAtomic: FEE,
    grossAtomic: REQUESTED + FEE,
    paymentUri: buildErc20TransferUri({
      token: DEMO_L1_TOKEN,
      chainId: l1ChainId,
      to: SIPA,
      rawAmount: REQUESTED + FEE,
    }),
    deployment: "active",
  }
  if (!def) return { name, packet, result, connected: false }
  const chainId = chainFor(q.get("network"), true, config)
  const symbol = q.get("coin")?.toUpperCase() ?? "USDC"
  const bridge = def.bridge && {
    step: def.bridge.step,
    sending: def.bridge.sending,
    record: def.bridge.status && mockBridgeRecord(chainId, symbol, def.bridge.status, BRIDGED),
    balance: parseUnits("1240", decimalsOf(symbol)),
    decimals: decimalsOf(symbol),
  }
  return {
    name,
    packet,
    result,
    connected: true,
    seed: { unresolved: def.unresolved, bridge, origin: bridge && { chainId, symbol } },
  }
}

/** The deposit mock's quotes; every status read finds the bridge still pending, so nothing reads
 *  an origin chain. */
export function mockPayBridgeIn(page: MockPage): BridgeInProvider {
  const state = payState(page)
  const provider: BridgeInProvider = state?.provider ?? {
    ...mockBridgeIn(page),
    status: async () => ({ status: "pending" }),
  }
  if (state) state.provider = provider
  return provider
}

/** `/pay/<tag>?mock=list`: a link to every mock. */
export function PayMockList({ tag }: { tag: string }) {
  return (
    <div className="ww-move-landing" style={{ gap: 16 }}>
      <h1>Pay mocks{/* // debt-check-ignore: dev mock list, never shipped */}</h1>
      <p style={{ color: "var(--text-secondary)" }}>
        A $25 request from @{tag}. Add <code>&amp;network=base|arbitrum|optimism</code> or{" "}
        <code>&amp;coin=USDT</code> to a bridge link.
      </p>
      <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.8 }}>
        {Object.entries(MOCKS).map(([name, def]) => (
          <li key={name}>
            <Link to={`/pay/${tag}?mock=${name}`} style={{ color: "var(--accent-gold)" }}>
              {name}
            </Link>{" "}
            <span style={{ color: "var(--text-secondary)" }}>
              · {def.about.replace("<tag>", tag)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
