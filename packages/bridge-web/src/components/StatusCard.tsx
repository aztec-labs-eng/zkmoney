import { useEffect, useState } from "react"
import type { Address, Hex } from "viem"
import { ETHEREUM, type SourceChain } from "../config/chains"
import type { TokenSymbol } from "../config/tokens"
import { fetchCctpMessageStatus } from "../lib/cctp"
import { env } from "../lib/env"
import { formatAmount } from "../lib/limits"
import type { Rail } from "../lib/route"

interface Props {
  chain: SourceChain
  token: TokenSymbol
  rail: Rail
  txHash: Hex
  recipient: Address
  expectedOut: bigint
  onReset: () => void
}

type Stage = "sent" | "relaying" | "landed"

/**
 * Replaces the bar after the send. Polls the rail's own status endpoint until the funds have
 * landed on Ethereum; the sweep into zk.money itself is the wallet's to show.
 */
export function StatusCard({ chain, token, rail, txHash, recipient, expectedOut, onReset }: Props) {
  const [stage, setStage] = useState<Stage>(rail === "direct" ? "landed" : "sent")
  const [note] = useState<string | null>(null)

  useEffect(() => {
    if (rail === "direct") return
    let cancelled = false
    let timer: number | undefined
    const tick = async () => {
      try {
        const status = await fetchCctpMessageStatus(chain.cctpDomain!, txHash)
        if (status === "complete") setStage("landed")
        else if (status) setStage("relaying")
      } catch {
        // Transient; next tick retries.
      }
      if (!cancelled) timer = window.setTimeout(tick, 8000)
    }
    void tick()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [chain, rail, txHash])

  const steps: { label: string; done: boolean }[] = [
    { label: `Sent on ${chain.name}`, done: true },
    ...(rail === "direct"
      ? []
      : [{ label: "Circle attested and minted on Ethereum", done: stage === "landed" }]),
    { label: `${formatAmount(expectedOut, token)}+ ${token} on Ethereum`, done: stage === "landed" },
    { label: "Relayer sweeps it into zk.money", done: false },
  ]

  return (
    <section className="status" aria-live="polite">
      <ol className="status-steps">
        {steps.map((s) => (
          <li key={s.label} className={s.done ? "done" : stage === "relaying" && !s.done ? "active" : ""}>
            <span className="dot" aria-hidden />
            {s.label}
          </li>
        ))}
      </ol>
      {note && <p className="status-note">{note}</p>}
      <p className="status-links">
        <a href={`${chain.explorer}/tx/${txHash}`} target="_blank" rel="noreferrer">
          Source transaction
        </a>
        <a href={`${ETHEREUM.explorer}/address/${recipient}`} target="_blank" rel="noreferrer">
          Deposit address
        </a>
        <a href={env.walletUrl} target="_blank" rel="noreferrer">
          Open zk.money
        </a>
      </p>
      <p className="status-hint">
        zk.money shows the deposit in Activity and credits it once the Ethereum message settles, a few
        minutes after it lands.
      </p>
      <button type="button" className="ghost" onClick={onReset}>
        Bridge more
      </button>
    </section>
  )
}
