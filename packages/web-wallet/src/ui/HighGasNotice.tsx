import { useStore } from "@obsidion/front-core"
import { formatGwei, parseGwei } from "viem"
import { Warning } from "./Warning"
import { useSession } from "../session/session"

const HIGH_GAS = parseGwei("1")

/** Warns while L1 gas is high, since deposits, withdrawals and L2 fees all pay for it. */
export function HighGasNotice() {
  const answer = useStore(useSession().l1GasPrice.read(undefined))
  const gasPrice = answer?.failed ? undefined : answer?.value

  if (gasPrice === undefined || gasPrice <= HIGH_GAS) return null
  return (
    <Warning
      title={`Ethereum gas is high (${Number(formatGwei(gasPrice)).toFixed(1)} gwei)`}
      style={{ marginTop: -16, marginBottom: -16 }}
    >
      Deposits and withdrawals may take longer than usual, and fees may be higher.
    </Warning>
  )
}

/** Says the app is unavailable while Aztec fees are above what the ClaimFPC sponsors. */
export function HighL2FeeNotice() {
  const answer = useStore(useSession().sponsoredFeeCap.read(undefined))
  if (answer?.failed || !answer?.value) return null
  return (
    <Warning
      tone="error"
      title="zk.money is unavailable while network fees are high"
      style={{ marginTop: -16, marginBottom: 24 }}
    >
      Aztec network fees are too high for transactions to go through. Your funds are safe, and full
      functionality will be available when network fees stabilize.
    </Warning>
  )
}
