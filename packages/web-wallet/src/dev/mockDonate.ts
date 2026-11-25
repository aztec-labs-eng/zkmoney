/** Dev `/dev/mock/donate/<name>`: the donate page's states for a SEAL link on faked reads. */
import { bytesToHex, parseUnits } from "viem"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { encodeLinkFragment, LinkKind, randomLinkKey, type DonationLink } from "@obsidion/sdk"
import type { DonateState } from "@obsidion/wallet-features/flows/donate/donateTransition"
import { saveDonationTxHash } from "@obsidion/wallet-features/flows/donate/donationLinkCreation"
import type { Session } from "@obsidion/front-core"
import type { DonateMockName } from "../app/devRoutes"
import type { DemoMock } from "./demoMock"

const LINK: DonationLink = {
  recipient: "0x12f61AB980C463C3eCf53fAD0611eA385d15B866",
  title: "SEAL",
  terms:
    "https://initiatives.thedao.fund/initiative/seal-intel-scaling-blockchain-threat-intelligence-enhancing",
}
const CODE = encodeLinkFragment(
  LinkKind.Donation,
  Uint8Array.from({ length: 16 }, (_, i) => i + 1),
)
const dai = (dollars: string) => parseUnits(dollars, 18)
const RAISED = { total: dai("12480"), count: 214 }
/** The executor's fee: with the relayer tip, the network fee comes to $0.50. */
const FEE = dai("0.5") - WITHDRAW_RELAYER_TIP

const MOCKS: Record<
  DonateMockName,
  { visitor?: boolean; state?: Partial<DonateState>; balance?: bigint; creator?: boolean }
> = {
  "visitor": { visitor: true },
  "visitor-choose": { visitor: true, state: { confirming: true } },
  "page": {},
  "page-other": { state: { choice: { kind: "other", text: "250", atomic: dai("250") } } },
  "page-over": { state: { choice: { kind: "other", text: "9000", atomic: dai("9000") } } },
  "page-short": { balance: dai("20") },
  "confirm": { state: { confirming: true } },
  "sending": { state: { stage: "proving" } },
  "done": { state: { donated: dai("50") } },
  "failed": { state: { failure: { code: "unknown" } } },
  "creator": { creator: true },
}

/** Three saved links: one announced, one on its way, and one whose announce never went out. */
async function seedCreator({ donationLinks, operations, page, db }: Session) {
  if (!donationLinks) throw new WalletError("invariant", "mock: no account session")
  const links = [
    { title: "SEAL", end: "settled" },
    { title: "Community fund", end: "sent" },
    { title: "Night shelter", end: undefined },
  ] as const
  for (const [i, { title, end }] of links.entries()) {
    const key = randomLinkKey()
    const operationId = `donation-link_mock-${i}`
    const createdAt = page.now() - i * 60_000
    const link = {
      seed: bytesToHex(key.seed),
      secretKey: bytesToHex(key.secretKey),
      recipient: LINK.recipient,
      title,
      operationId,
      createdAt,
    }
    await donationLinks.add(link)
    if (!end) continue
    await operations.begin({ operationId, flow: "donation-link", summary: title }, createdAt)
    const txHash = `0x${String(i + 1).padStart(64, "0")}`
    await saveDonationTxHash({ db, operations, links: donationLinks }, link)(txHash)
    if (end === "settled")
      await operations.apply(operationId, { type: "settled", txHash, at: createdAt })
    operations.release(operationId)
  }
}

/** The mock named `name`; undefined for no such mock. */
export function donateMock(name: string): DemoMock | undefined {
  const def = MOCKS[name as DonateMockName]
  if (!def) return undefined
  return {
    connected: false,
    ...(def.balance ? { balance: def.balance } : {}),
    loaders: {
      donationTotal: async () => RAISED,
      donationLink: async () => LINK,
      swapQuote: {
        simulate: () => Promise.reject(new WalletError("unknown", "mock: no swap on a donation")),
        executor: async () => ({ fee: FEE }),
      },
    },
    seed: async (session) => {
      if (def.creator) await seedCreator(session)
      return {
        donate: { code: CODE, state: def.state, visitor: def.visitor, creator: def.creator },
      }
    },
  }
}
