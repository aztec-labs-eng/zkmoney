import { useState } from "react"
import { isAddress } from "viem"

type Status =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "success"; txHash: string; explorerUrl: string }
  | { kind: "error"; message: string }

export function App() {
  const [address, setAddress] = useState("")
  const [status, setStatus] = useState<Status>({ kind: "idle" })

  const valid = isAddress(address)
  const inFlight = status.kind === "pending"

  function onAddressChange(next: string) {
    setAddress(next)
    // Reset any prior result so stale success/error never sits under a new input.
    if (status.kind !== "idle") setStatus({ kind: "idle" })
  }

  async function onMint() {
    if (!valid || inFlight) return
    setStatus({ kind: "pending" })
    try {
      const res = await fetch("/api/mint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setStatus({ kind: "error", message: data.error ?? `Request failed (HTTP ${res.status})` })
        return
      }
      setStatus({ kind: "success", txHash: data.txHash, explorerUrl: data.explorerUrl })
    } catch (err) {
      setStatus({ kind: "error", message: err instanceof Error ? err.message : "Network error" })
    }
  }

  return (
    <main className="card">
      <h1>Sepolia USDC Faucet</h1>
      <p className="subtitle">Mint 1000 test USDC to an L1 address on Sepolia.</p>

      <label className="field">
        <span className="hint">
          Paste your wallet EOA address (the one you sign with) — not a contract or deposit
          address.
        </span>
        <input
          className="address-input"
          value={address}
          onChange={(e) => onAddressChange(e.target.value)}
          placeholder="0x…"
          spellCheck={false}
          autoComplete="off"
        />
      </label>
      {address.length > 0 && !valid && <p className="invalid">Invalid address.</p>}

      <button className="mint-button" onClick={onMint} disabled={!valid || inFlight}>
        {inFlight ? "Minting…" : "Mint 1000 USDC"}
      </button>

      {status.kind === "success" && (
        <p className="result success">
          Minted.{" "}
          <a href={status.explorerUrl} target="_blank" rel="noreferrer">
            View on Etherscan
          </a>
        </p>
      )}
      {status.kind === "error" && <p className="result error">{status.message}</p>}
    </main>
  )
}
