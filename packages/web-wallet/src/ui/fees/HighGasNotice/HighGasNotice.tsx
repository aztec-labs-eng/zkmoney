import type { QueryState } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { formatGwei, parseGwei } from "viem"
import { fmt } from "../../../lib/fmt"
import { Warning } from "../../parts/Warning"
import { useSession } from "../../../session/session"
import copy from "@obsidion/wallet-features/fees/HighGasNotice.copy"

const HIGH_GAS = parseGwei("1")

const answer = <T,>(s: QueryState<T>) => (s.status === "ready" ? s.value : undefined)

/** Warns while L1 gas is high, since deposits, withdrawals and L2 fees all pay for it. */
export function HighGasNotice() {
  const session = useSession()
  const gasPrice = useStore(session.page.highFees.gasPrice, answer)
  // Under the unavailable banner, sit 20px below it instead of a full section gap.
  const belowL2Notice = useStore(session.page.highFees.aboveCap, answer) === true
  if (gasPrice === undefined || gasPrice <= HIGH_GAS) return null
  return (
    <Warning
      title={fmt(copy.gas.title, { gwei: Number(formatGwei(gasPrice)).toFixed(1) })}
      style={{ marginTop: belowL2Notice ? -44 : -16, marginBottom: -16 }}
    >
      {copy.gas.body}
    </Warning>
  )
}

/** Says the app is unavailable while Aztec fees are above what the ClaimFPC sponsors. */
export function HighL2FeeNotice() {
  const above = useStore(useSession().page.highFees.aboveCap, answer)
  if (!above) return null
  return (
    <Warning tone="error" title={copy.l2Fees.title} style={{ marginTop: -16, marginBottom: 24 }}>
      {copy.l2Fees.body}
    </Warning>
  )
}
