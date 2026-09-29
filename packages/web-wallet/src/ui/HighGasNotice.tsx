import { useEffect, useState } from "react"
import { Network } from "@obsidion/sdk"
import { Icon } from "@obsidion/web-ds"
import { formatGwei, parseGwei } from "viem"
import { getConfig } from "../config/env"
import { l1PublicClient } from "../config/oxideTuple"
import "./teeSignerNotice.css"

const HIGH_GAS = parseGwei("1")
const POLL_MS = 60_000

/** Warns while L1 gas is high, since deposits, withdrawals and L2 fees all pay for it. */
export function HighGasNotice() {
  const [gasPrice, setGasPrice] = useState<bigint | null>(null)
  useEffect(() => {
    const config = getConfig()
    // The sandbox L1's price says nothing about real fees.
    if (config.network === Network.SANDBOX) return
    const client = l1PublicClient(config)
    const poll = () => client.getGasPrice().then(setGasPrice, () => {})
    poll()
    const timer = setInterval(poll, POLL_MS)
    return () => clearInterval(timer)
  }, [])

  if (gasPrice === null || gasPrice <= HIGH_GAS) return null
  return (
    <div className="ww-tee-notice" role="status" style={{ marginTop: -16, marginBottom: 24 }}>
      <Icon name="alert-circle" size={18} color="var(--accent-gold)" />
      <span className="ww-tee-notice__text">
        Ethereum gas prices are high right now ({Number(formatGwei(gasPrice)).toFixed(1)} gwei).
        Deposits, withdrawals and fees may cost more than usual.
      </span>
    </div>
  )
}
