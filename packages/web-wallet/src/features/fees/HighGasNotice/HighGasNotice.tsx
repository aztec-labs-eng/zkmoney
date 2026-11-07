import { memoryStore, useResource, useStore, type QueryState } from "@obsidion/front-core"
import { formatGwei, parseGwei } from "viem"
import { fmt } from "../../../lib/fmt"
import { Warning } from "../../../ui/Warning"
import { useSession } from "../../../session/session"
import copy from "./HighGasNotice.copy"

const HIGH_GAS = parseGwei("1")
const UNREAD = memoryStore<QueryState<never>>({ status: "pending" }).readonly

const answer = <T,>(s: QueryState<T>) => (s.status === "ready" ? s.value : undefined)

/** Warns while L1 gas is high, since deposits, withdrawals and L2 fees all pay for it. */
export function HighGasNotice() {
  const gasPrice = useStore(useSession().page.highFees.gasPrice ?? UNREAD, answer)
  if (gasPrice === undefined || gasPrice <= HIGH_GAS) return null
  return (
    <Warning
      title={fmt(copy.gas.title, { gwei: Number(formatGwei(gasPrice)).toFixed(1) })}
      style={{ marginTop: -16, marginBottom: -16 }}
    >
      {copy.gas.body}
    </Warning>
  )
}

/** Says the app is unavailable while Aztec fees are above what the ClaimFPC sponsors. */
export function HighL2FeeNotice() {
  const { highFees } = useSession().page
  // eslint-disable-next-line local/held-service -- ZKM-1852
  const obsidionWallet = useResource(useSession().wallet)
  const above = useStore(obsidionWallet ? highFees.aboveCap(obsidionWallet) : UNREAD, answer)
  if (!above) return null
  return (
    <Warning tone="error" title={copy.l2Fees.title} style={{ marginTop: -16, marginBottom: 24 }}>
      {copy.l2Fees.body}
    </Warning>
  )
}
