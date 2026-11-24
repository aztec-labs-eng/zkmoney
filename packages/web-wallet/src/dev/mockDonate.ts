/**
 * Dev `/dev/mock/donate/<name>`: the donate page's states for a SEAL link on fakes: its total, the
 * withdrawal fee and the balance.
 */
import { parseUnits } from "viem"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { encodeLinkFragment, LinkKind, type DonationLink } from "@obsidion/sdk"
import type { DonateMockName } from "../app/devRoutes"
import type { DonateState } from "../features/donate/DonateScreen/donateTransition"
import type { DemoMock } from "./demoMock"

export const DONATE_LINK: DonationLink = {
  recipient: "0x12f61AB980C463C3eCf53fAD0611eA385d15B866",
  title: "SEAL",
  terms:
    "https://initiatives.thedao.fund/initiative/seal-intel-scaling-blockchain-threat-intelligence-enhancing",
}
const CODE = encodeLinkFragment(
  LinkKind.Donation,
  Uint8Array.from({ length: 16 }, (_, i) => i + 1),
)
const RAISED = { total: parseUnits("12480", 18), count: 214 }
/** The executor's fee: with the relayer tip, the network fee comes to $0.50. */
const FEE = parseUnits("0.5", 18) - WITHDRAW_RELAYER_TIP

interface MockDef {
  visitor?: boolean
  choosing?: boolean
  amount?: number
  state?: Partial<DonateState>
  /** Whole dollars of private balance. */
  balance?: number
}

export const DONATE_MOCKS: Record<DonateMockName, MockDef> = {
  "visitor": { visitor: true },
  "visitor-choose": { visitor: true, choosing: true },
  "page": {},
  "page-other": { state: { choice: { kind: "other", text: "250" } } },
  "page-over": { state: { choice: { kind: "other", text: "9000" } } },
  "page-short": { balance: 20 },
  "confirm": { state: { confirming: true } },
  "sending": { state: { stage: "proving" } },
  "done": { state: { donated: 50 } },
  "failed": { state: { failed: true } },
}

/** The mock named `name`; undefined for no such mock. */
export function donateMock(name: string): DemoMock | undefined {
  const def = DONATE_MOCKS[name as DonateMockName]
  if (!def) return undefined
  return {
    connected: false,
    ...(def.balance !== undefined ? { balance: parseUnits(String(def.balance), 18) } : {}),
    loaders: {
      donationTotal: async () => RAISED,
      donationLink: async () => DONATE_LINK,
      swapQuote: {
        simulate: () => Promise.reject(new WalletError("unknown", "mock: no swap on a donation")),
        executor: async () => ({ fee: FEE }),
      },
    },
    seed: async () => ({
      donate: {
        link: DONATE_LINK,
        code: CODE,
        amount: def.amount,
        state: def.state,
        visitor: def.visitor,
        choosing: def.choosing,
      },
    }),
  }
}
