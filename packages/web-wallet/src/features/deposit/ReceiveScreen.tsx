import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { useAztecContext } from "@obsidion/front-core"
import { Network } from "@obsidion/sdk"
import { L1_CHAIN_ID } from "@obsidion/core/constants"
import {
  AmountChipRow,
  Card,
  DoubleCheckIcon,
  GlassRowCard,
  Icon,
  PrimaryGradientButton,
  ScreenNavBar,
  Spinner,
  TextField,
  Toast,
} from "@obsidion/web-ds"
import { loadConfig } from "../../config/env"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { createSipaDepositGateway, type DepositAddress, type DepositStage } from "./sipaGateway"
import { useL1Wallet } from "./l1Wallet"

const STAGE_LABEL: Record<DepositStage, string> = {
  resolving: "Getting a fresh deposit address",
  connecting: "Connecting your wallet",
  minting: "Minting test tokens",
  sending: "Sending from your wallet",
  confirming: "Waiting for L1 confirmation",
  done: "Done",
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

const EXPECTED_L1_CHAIN: Record<string, number> = {
  [Network.MAINNET]: L1_CHAIN_ID.MAINNET,
  [Network.TESTNET]: L1_CHAIN_ID.SEPOLIA,
  [Network.SANDBOX]: L1_CHAIN_ID.LOCAL,
}

/** Map raw errors to something a user can act on (esp. the stale-identity resolve revert). */
function friendlyError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  if (/UserNotFound|User not found/i.test(msg)) {
    return "This @tag isn't registered on the current sandbox — your saved login is likely from a previous one. Clear site data and claim again."
  }
  return msg
}

/**
 * Receive funds via SIPA (Add funds): connect an L1 wallet and transfer the
 * deposit token to a freshly-resolved single-use address for THIS wallet's
 * `<tag>.<ensDomain>`. The deposit is discovered and credited automatically
 * (the Home sync loop). The resolved address is also shown for manual/other-
 * wallet sends.
 */
export function ReceiveScreen() {
  const navigate = useNavigate()
  const config = loadConfig()
  const isSandbox = config.network === Network.SANDBOX
  // A string (not the object) so the resolve effect below doesn't re-fire every
  // render — loadWalletIdentity() returns a fresh object each call.
  const handle = loadWalletIdentity()?.handle
  const { obsidionWallet } = useAztecContext()
  const walletRef = useRef(obsidionWallet)
  walletRef.current = obsidionWallet
  const gateway = useMemo(() => createSipaDepositGateway(() => walletRef.current), [])
  const l1 = useL1Wallet({
    expectedChainId: EXPECTED_L1_CHAIN[config.network],
    rpcUrl: config.l1RpcUrl,
  })

  const [deposit, setDeposit] = useState<DepositAddress>()
  const [amount, setAmount] = useState("")
  const [mint, setMint] = useState(isSandbox)
  const [phase, setPhase] = useState<"form" | "depositing" | "sent">("form")
  const [stage, setStage] = useState<DepositStage>()
  const [error, setError] = useState<string>()
  const [copied, setCopied] = useState(false)

  const parsed = Number.parseFloat(amount)
  const validAmount = Number.isFinite(parsed) && parsed > 0

  const resolveAddress = useCallback(() => {
    if (!handle) return
    setError(undefined)
    gateway
      .depositAddress(handle)
      .then(setDeposit)
      .catch((e) => setError(friendlyError(e)))
  }, [gateway, handle])

  useEffect(resolveAddress, [resolveAddress])

  const runDeposit = async () => {
    if (!handle || !validAmount) return
    setPhase("depositing")
    setError(undefined)
    try {
      const res = await gateway.deposit({
        tag: handle,
        amountDisplay: parsed.toString(),
        mint,
        onStage: setStage,
      })
      setDeposit({ address: res.address, name: res.name })
      setPhase("sent")
    } catch (e) {
      setError(friendlyError(e))
      setPhase("form")
    }
  }

  const copy = async () => {
    if (!deposit) return
    await navigator.clipboard.writeText(deposit.address)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
      <ScreenNavBar
        title="Add funds"
        leadingIcon={phase === "sent" ? "close" : "back"}
        onLeading={() => navigate("/")}
      />

      {error && (
        <div style={{ marginTop: 16 }}>
          <Toast kind="error" message={error} onDismiss={() => setError(undefined)} />
        </div>
      )}

      {phase === "depositing" && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "40px 0" }}>
          <Spinner size={20} />
          <span style={{ fontSize: 15 }}>{stage ? STAGE_LABEL[stage] : "Working…"}</span>
        </div>
      )}

      {phase === "sent" && (
        <>
          <div style={{ textAlign: "center", padding: "40px 0 16px" }}>
            <DoubleCheckIcon size={40} />
            <h1 style={{ fontSize: 24, fontWeight: 700, margin: "16px 0 6px" }}>Deposit sent</h1>
            <p style={{ color: "var(--text-secondary)", fontSize: 14, lineHeight: 1.45, margin: 0 }}>
              It’ll appear in your balance shortly — the deposit is swept and claimed automatically.
            </p>
          </div>
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            <PrimaryGradientButton title="Back to wallet" onClick={() => navigate("/")} />
          </div>
        </>
      )}

      {phase === "form" && (
        <>
          <div style={{ textAlign: "center", padding: "20px 0 8px" }}>
            <h1 style={{ fontSize: 22, fontWeight: 700, margin: "0 0 8px" }}>Deposit from Ethereum</h1>
            <p style={{ color: "var(--text-secondary)", fontSize: 14, lineHeight: 1.45, margin: 0 }}>
              Connect an L1 wallet and send the deposit token — it lands in your private balance
              automatically, no gas or setup for you as the recipient.
            </p>
          </div>

          <div style={{ marginTop: 20, display: "flex", flexDirection: "column", gap: 12 }}>
            {!l1.account ? (
              <PrimaryGradientButton
                title={l1.connecting ? "Connecting…" : "Connect wallet"}
                isLoading={l1.connecting}
                onClick={l1.connect}
              />
            ) : (
              <GlassRowCard>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <Icon name="link" size={18} color="var(--text-secondary)" />
                  <span style={{ flex: 1, fontSize: 13, fontFamily: "monospace" }}>
                    {short(l1.account)}
                  </span>
                  <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                    {l1.wrongChain ? "wrong network" : `chain ${l1.chainId}`}
                  </span>
                  <span
                    role="button"
                    onClick={l1.switchAccount}
                    style={{ fontSize: 12, color: "var(--accent-green, #6c9)", cursor: "pointer" }}
                  >
                    Switch
                  </span>
                </div>
              </GlassRowCard>
            )}
            {l1.account && l1.wrongChain && (
              <PrimaryGradientButton
                title={l1.connecting ? "Switching…" : "Switch to the sandbox network"}
                buttonStyle="dark"
                isLoading={l1.connecting}
                onClick={l1.switchNetwork}
              />
            )}
            {l1.error && <Toast kind="error" message={l1.error} />}

            <TextField
              label="Amount"
              placeholder="0.00"
              inputMode="decimal"
              value={amount}
              onChange={setAmount}
            />
            <AmountChipRow
              values={[5, 10, 25, 50]}
              selectedValue={validAmount ? parsed : undefined}
              onSelect={(v) => setAmount(String(v))}
            />

            {isSandbox && (
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "var(--text-secondary)" }}>
                <input type="checkbox" checked={mint} onChange={(e) => setMint(e.target.checked)} />
                Mint test tokens first (sandbox faucet — connect the anvil deployer account)
              </label>
            )}
          </div>

          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            <PrimaryGradientButton
              title="Deposit"
              isDisabled={!l1.account || l1.wrongChain || !validAmount}
              onClick={runDeposit}
            />
          </div>

          <div style={{ borderTop: "1px solid var(--border, rgba(255,255,255,0.08))", paddingTop: 16 }}>
            <div style={{ color: "var(--text-secondary)", fontSize: 12, marginBottom: 8 }}>
              Or send manually to this single-use address
            </div>
            {deposit ? (
              <GlassRowCard>
                <div
                  style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}
                  onClick={copy}
                  role="button"
                >
                  <span
                    style={{
                      flex: 1,
                      minWidth: 0,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      fontSize: 13,
                      fontFamily: "monospace",
                    }}
                  >
                    {deposit.address}
                  </span>
                  <Icon name="copy" size={16} color={copied ? "var(--accent-green)" : "#fff"} />
                </div>
              </GlassRowCard>
            ) : (
              <div style={{ display: "flex", justifyContent: "center", padding: 12 }}>
                <Spinner size={16} />
              </div>
            )}
            <div style={{ color: "var(--text-secondary)", fontSize: 11, marginTop: 8 }}>
              {deposit ? `Resolved for ${deposit.name}. ` : ""}Single-use — reopen for a fresh one.
            </div>
          </div>
        </>
      )}
    </div>
  )
}
