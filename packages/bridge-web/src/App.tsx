import { useEffect, useMemo, useState } from "react"
import type { Address, Hex } from "viem"
import { useAccount, useConnect, useDisconnect } from "wagmi"
import { BridgeBar } from "./components/BridgeBar"
import { ChainWheel } from "./components/ChainWheel"
import { StatusCard } from "./components/StatusCard"
import { SOURCE_CHAINS, type SourceChain } from "./config/chains"
import { type TokenSymbol } from "./config/tokens"
import { runBridge, type Phase } from "./lib/bridge"
import { env } from "./lib/env"
import { amountMessage, checkAmount } from "./lib/limits"
import { parseDestination } from "./lib/resolve"
import { offeredTokens, railFor, type Rail } from "./lib/route"

type Sent = { rail: Rail; txHash: Hex; recipient: Address; expectedOut: bigint }

export function App() {
  const [chain, setChain] = useState<SourceChain>(SOURCE_CHAINS[1])
  const [token, setToken] = useState<TokenSymbol>("USDC")
  const [amount, setAmount] = useState("")
  const [destination, setDestination] = useState("")
  const [phase, setPhase] = useState<Phase | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState<Sent | null>(null)

  const { address, chainId: connectedChainId, isConnected } = useAccount()
  const { connect, connectors, isPending: connecting, error: connectError } = useConnect()
  const { disconnect } = useDisconnect()

  // Keep the token valid for the chain.
  useEffect(() => {
    const offered = offeredTokens(chain)
    if (!offered.includes(token)) setToken(offered[0])
  }, [chain, token])

  const check = useMemo(() => checkAmount(amount, token), [amount, token])
  const rail = railFor(chain, token)
  const dest = parseDestination(destination, env.ensDomain)
  const destError =
    destination.trim() !== "" && !dest ? "Use your tag (letters, digits, dashes) or a 0x address." : null

  const busy = phase !== null && phase.step !== "sent"
  const canSubmit = isConnected && check.ok && !!dest && !destError && !!rail && !busy

  async function submit() {
    setError(null)
    if (!isConnected) {
      const injected = connectors.find((c) => c.id === "injected") ?? connectors[0]
      if (injected) connect({ connector: injected })
      return
    }
    if (!canSubmit || !check.ok || !address) return
    try {
      await runBridge(
        { chain, token, amount: check.raw, destination, account: address, connectedChainId },
        (p) => {
          setPhase(p)
          if (p.step === "sent") setSent({ rail: p.rail, txHash: p.txHash, recipient: p.recipient, expectedOut: p.expectedOut })
        },
      )
    } catch (e) {
      setError(friendly(e))
      setPhase(null)
    }
  }

  function reset() {
    setSent(null)
    setPhase(null)
    setAmount("")
    setDestination("")
    setError(null)
  }

  const buttonLabel = (() => {
    if (!isConnected) return connecting ? "Connecting…" : "Connect wallet"
    if (phase) {
      switch (phase.step) {
        case "resolving":
          return "Finding your deposit address…"
        case "quoting":
          return "Getting a quote…"
        case "switching":
          return `Switch to ${chain.name} in your wallet`
        case "approving":
          return `Approve ${token} in your wallet`
        case "sending":
          return "Confirm in your wallet"
        case "sent":
          return "Sent"
      }
    }
    if (connectedChainId !== chain.id) return `Bridge from ${chain.short} to zk.money`
    return rail === "direct" ? "Deposit to zk.money" : "Bridge to zk.money"
  })()

  return (
    <main className="page">
      <header className="top">
        {isConnected && address ? (
          <button type="button" className="ghost small" onClick={() => disconnect()}>
            {address.slice(0, 6)}…{address.slice(-4)} · disconnect
          </button>
        ) : null}
      </header>

      <div className="center">
      <h1 className="wordmark">
        <span className="brand">zk.money</span> <span className="thin">bridge</span>
      </h1>

      {sent ? (
        <StatusCard
          chain={chain}
          token={token}
          rail={sent.rail}
          txHash={sent.txHash}
          recipient={sent.recipient}
          expectedOut={sent.expectedOut}
          onReset={reset}
        />
      ) : (
        <>
          <BridgeBar
            chain={chain}
            token={token}
            amount={amount}
            destination={destination}
            disabled={busy}
            onToken={setToken}
            onAmount={setAmount}
            onDestination={setDestination}
            onSubmit={() => void submit()}
          />

          <ChainWheel selected={chain} onSelect={setChain} disabled={busy} />

          <button type="button" className="primary" disabled={isConnected && !canSubmit} onClick={() => void submit()}>
            {buttonLabel}
          </button>

          <p className="hint" role="status">
            {error ? (
              <span className="error">{error}</span>
            ) : connectError && !isConnected ? (
              <span className="error">{friendlyConnect(connectError)}</span>
            ) : amountMessage(check) ? (
              <span className="error">{amountMessage(check)}</span>
            ) : destError ? (
              <span className="error">{destError}</span>
            ) : null}
          </p>
        </>
      )}
      </div>

      <footer className="foot">
        <span>New deposit address every time. Max $2,500 per deposit.</span>
        <a href={`${env.walletUrl}/docs/deposit`} target="_blank" rel="noreferrer">
          How deposits work
        </a>
      </footer>
    </main>
  )
}

function friendlyConnect(e: Error): string {
  if (/ProviderNotFound|No provider|not found/i.test(e.message)) {
    return "No browser wallet found. Open this page in a browser with MetaMask or Rabby, or in your wallet app's browser."
  }
  return friendly(e)
}

function friendly(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  if (/User rejected|user rejected|denied/i.test(msg)) return "Cancelled in your wallet."
  if (/insufficient funds/i.test(msg)) return "Not enough funds for the transfer and gas."
  return msg.split("\n")[0].slice(0, 200)
}
