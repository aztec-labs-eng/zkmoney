// The account's own deposit addresses, as the app's Add funds screens read them.
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  depositAmounts,
  depositArrivalMinutes,
  depositArrivalSeconds,
  derived,
  loadArrivalGrid,
  loadDepositDisplayFacts,
  loadDepositTokens,
  settlementOf,
  type ReadonlyStore,
  type Session,
  type SipaDeposit,
} from "@obsidion/front-core/headless"
import { usdFigure } from "@obsidion/wallet-features/format"
import { formatUnits } from "viem"
import type {
  DepositOffer,
  DepositStage,
  DepositToken,
  EngineDeposit,
  RecordsView,
} from "../protocol"

const ARRIVING: readonly SipaDeposit["phase"][] = ["funding", "funded", "sweeping", "pendingClaim"]
const STUCK: readonly SipaDeposit["phase"][] = ["failed", "recoverable", "recovered"]

/** A record that swaps into its row token holds that token's amounts; a past payment its own. */
export const recordDecimals = (record: SipaDeposit) =>
  record.rowToken ? DEFAULT_DECIMALS : record.tokenDecimals ?? DEFAULT_DECIMALS

/** Where a deposit to the address stands. Funds seen on L1 before any sweep are arriving. */
export function depositStage(record: SipaDeposit): DepositStage {
  if (record.phase === "claimed") return "added"
  if (STUCK.includes(record.phase)) return "stuck"
  return ARRIVING.includes(record.phase) || depositAmounts(record).grossAtomic > 0n
    ? "arriving"
    : "waiting"
}

export function engineDeposit(record: SipaDeposit): EngineDeposit {
  const amounts = depositAmounts(record, recordDecimals(record))
  return {
    address: record.sipaAddress.toLowerCase(),
    stage: depositStage(record),
    ...(amounts.grossAtomic > 0n && { sent: usdFigure(amounts.grossDisplay) }),
    ...(amounts.feeKnown && {
      fee: usdFigure(amounts.feeDisplay),
      credited: usdFigure(amounts.netDisplay),
    }),
  }
}

export interface AccountDeposits {
  tokens(): Promise<DepositToken[]>
  address(token: string): Promise<DepositOffer>
  list: ReadonlyStore<RecordsView<EngineDeposit>>
}

export function openDeposits(session: Session, tag: string): AccountDeposits {
  const { page, sipaAddresses, sipaPipeline } = session
  if (!sipaAddresses || !sipaPipeline)
    throw new WalletError("invariant", "the Session hands out no deposit address")
  return {
    async tokens() {
      const { offered } = await loadDepositTokens(page)
      return offered.map(({ address, symbol, decimals }) => ({ address, symbol, decimals }))
    },
    async address(token) {
      const tokens = await loadDepositTokens(page)
      const picked = tokens.offered.find((t) => t.address.toLowerCase() === token.toLowerCase())
      if (!picked) throw new WalletError("invariant", `no deposit takes ${token}`)
      const row = settlementOf(tokens, picked)
      const [{ address }, facts, grid] = await Promise.all([
        sipaAddresses.depositAddress(tag),
        loadDepositDisplayFacts(page, picked),
        session.wallet.ready().then((wallet) => loadArrivalGrid(wallet.node)),
      ])
      const seconds = depositArrivalSeconds({ nowSeconds: page.now() / 1000, ...grid })
      return {
        address,
        fee: usdFigure(facts.fee),
        max: usdFigure(formatUnits(facts.txAmountCap, row.decimals)),
        minutes: depositArrivalMinutes(seconds),
      }
    },
    // Subscribed through the pipeline's `observedAt`, so the check reads L1 while the app watches.
    list: derived(
      [session.sipaDeposits.view, sipaPipeline.observedAt] as const,
      ({ records, loaded, failed }) => ({
        records: records.filter((r) => r.slot).map(engineDeposit),
        loaded,
        failed,
      }),
    ),
  }
}
