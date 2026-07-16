import { useEffect, useMemo, useState } from "react"
import { isAddress } from "viem"

type NetworkInfo = {
  id: string
  name: string
  chainId: number
  mode: "mint" | "transfer"
  tokenSymbol: string
  tokenAddress: string
  amount: string
  requireAuth: boolean
  cooldownSeconds: number
  explorerBaseUrl: string
}

type FaucetConfig = {
  authConfigured: boolean
  allowedDomains: string[]
  networks: NetworkInfo[]
}

type Me = {
  email: string
  name: string | null
  picture: string | null
  emailVerified: boolean
  whitelisted: boolean
}

type Status =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "success"; txHash: string; explorerUrl: string; resolvedAddress: string }
  | { kind: "error"; message: string }

type Resolution =
  | { kind: "idle" }
  | { kind: "pending"; name: string }
  | { kind: "resolved"; name: string; address: string }
  | { kind: "unresolved"; name: string }

const AUTH_ERRORS: Record<string, string> = {
  access_denied: "Google sign-in was cancelled.",
  missing_code: "Google sign-in failed. Please try again.",
  state_mismatch: "Sign-in session expired. Please try again.",
  exchange_failed: "Could not complete Google sign-in. Please try again.",
  invalid_token: "Google returned an invalid token. Please try again.",
  not_configured: "Google sign-in is not configured on this deployment.",
}

function looksLikeEns(input: string): boolean {
  return (
    !input.toLowerCase().startsWith("0x") &&
    input.length >= 3 &&
    input.length <= 253 &&
    !/\s/.test(input) &&
    input.includes(".") &&
    !input.startsWith(".") &&
    !input.endsWith(".")
  )
}

function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`
}

function GoogleLogo() {
  return (
    <svg className="google-btn__logo" viewBox="0 0 48 48" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  )
}

export function App() {
  const [config, setConfig] = useState<FaucetConfig | null>(null)
  const [configError, setConfigError] = useState<string | null>(null)
  const [me, setMe] = useState<Me | null>(null)
  const [networkId, setNetworkId] = useState<string | null>(null)
  const [recipient, setRecipient] = useState("")
  const [status, setStatus] = useState<Status>({ kind: "idle" })
  const [authError, setAuthError] = useState<string | null>(null)
  const [resolution, setResolution] = useState<Resolution>({ kind: "idle" })

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const code = params.get("auth_error")
    if (code) {
      setAuthError(AUTH_ERRORS[code] ?? "Google sign-in failed.")
      window.history.replaceState(null, "", window.location.pathname)
    }
    fetch("/api/config")
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data: FaucetConfig = await res.json()
        setConfig(data)
        setNetworkId(data.networks[0]?.id ?? null)
      })
      .catch(() => setConfigError("Failed to load faucet configuration."))
    fetch("/api/auth/me")
      .then(async (res) => {
        if (res.ok) setMe(await res.json())
      })
      .catch(() => {})
  }, [])

  const network = useMemo(
    () => config?.networks.find((n) => n.id === networkId) ?? null,
    [config, networkId],
  )

  const trimmed = recipient.trim()

  // Preview which address an ENS name resolves to (debounced; the drip
  // endpoint re-resolves authoritatively on submit).
  useEffect(() => {
    if (!looksLikeEns(trimmed)) {
      setResolution({ kind: "idle" })
      return
    }
    const name = trimmed
    setResolution({ kind: "pending", name })
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/resolve?name=${encodeURIComponent(name)}`, {
          signal: controller.signal,
        })
        const data = await res.json().catch(() => ({}))
        if (controller.signal.aborted) return
        if (res.ok && typeof data.address === "string") {
          setResolution({ kind: "resolved", name, address: data.address })
        } else {
          setResolution({ kind: "unresolved", name })
        }
      } catch {
        // network hiccup: show nothing rather than a false "does not resolve"
        if (!controller.signal.aborted) setResolution({ kind: "idle" })
      }
    }, 400)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [trimmed])
  const recipientValid = trimmed.length > 0 && (isAddress(trimmed) || looksLikeEns(trimmed))
  const inFlight = status.kind === "pending"
  const needsSignIn = Boolean(network?.requireAuth) && !me
  const blockedByWhitelist = Boolean(network?.requireAuth) && me !== null && !me.whitelisted
  const canSubmit =
    recipientValid && !inFlight && network !== null && !needsSignIn && !blockedByWhitelist

  function resetStatus() {
    if (status.kind !== "idle" && status.kind !== "pending") setStatus({ kind: "idle" })
  }

  function onRecipientChange(next: string) {
    setRecipient(next)
    resetStatus()
  }

  function onSelectNetwork(id: string) {
    setNetworkId(id)
    resetStatus()
  }

  async function onSignOut() {
    try {
      await fetch("/api/auth/logout", { method: "POST" })
    } catch {
      // clearing local state is enough; the cookie expires on its own
    }
    setMe(null)
  }

  async function onSubmit() {
    if (!canSubmit || !network) return
    setStatus({ kind: "pending" })
    try {
      const res = await fetch("/api/drip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ network: network.id, recipient: trimmed }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setStatus({ kind: "error", message: data.error ?? `Request failed (HTTP ${res.status})` })
        return
      }
      setStatus({
        kind: "success",
        txHash: data.txHash,
        explorerUrl: data.explorerUrl,
        resolvedAddress: data.resolvedAddress,
      })
    } catch (err) {
      setStatus({ kind: "error", message: err instanceof Error ? err.message : "Network error" })
    }
  }

  const actionLabel = network
    ? `${network.mode === "mint" ? "Mint" : "Send"} ${network.amount} ${network.tokenSymbol}`
    : "Loading…"

  return (
    <div className="page">
      <header className="header">
        <a className="header__wordmark" href="/">
          zk.money<span> Faucet</span>
        </a>
      </header>
      <div className="page__column">
        <div className="card">
          {authError && <p className="banner">{authError}</p>}
          {configError && <p className="banner">{configError}</p>}

          <section className="profile">
            <div className="profile__avatar" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none">
                <path
                  d="M12 3.25c3.4 4.1 6 7.53 6 10.55A6.1 6.1 0 0 1 12 20a6.1 6.1 0 0 1-6-6.2c0-3.02 2.6-6.45 6-10.55z"
                  fill="#fff"
                />
              </svg>
            </div>
            <div className="profile__identity">
              <h1 className="profile__name">Token Faucet</h1>
              {network && (
                <p className="profile__username">
                  {network.mode === "mint"
                    ? `Mints test ${network.tokenSymbol} on ${network.name}`
                    : `Sends ${network.tokenSymbol} from the team pool on ${network.name}`}
                </p>
              )}
            </div>
          </section>

          {config && (
            <div className="field">
              <span className="field__label" id="network-label">
                Network
              </span>
              <div className="network-chips" role="tablist" aria-labelledby="network-label">
                {config.networks.map((n) => (
                  <button
                    key={n.id}
                    role="tab"
                    aria-selected={n.id === networkId}
                    className={`network-chip${n.id === networkId ? " network-chip--active" : ""}`}
                    type="button"
                    onClick={() => onSelectNetwork(n.id)}
                  >
                    <span className="network-chip__name">{n.name}</span>
                    <span className="network-chip__token">
                      {n.amount} {n.tokenSymbol}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {network && (
            <section className="amount-hero">
              <div className="amount-hero__row">
                <span>{network.amount}</span>
                <span className="amount-hero__symbol">{network.tokenSymbol}</span>
              </div>
            </section>
          )}

          <div className="field">
            <label className="field__label" htmlFor="recipient">
              Recipient address or ENS name
            </label>
            <input
              id="recipient"
              className="note-input note-input--mono"
              type="text"
              placeholder="0x… or name.eth"
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              value={recipient}
              onChange={(e) => onRecipientChange(e.target.value)}
            />
            {trimmed.length > 0 && !recipientValid && (
              <p className="invalid">Enter a valid Ethereum address or ENS name.</p>
            )}
            {resolution.kind === "pending" && <p className="resolve-note">Resolving…</p>}
            {resolution.kind === "resolved" && (
              <p className="resolve-note">
                Resolves to <span className="resolve-note__address">{resolution.address}</span>
              </p>
            )}
            {resolution.kind === "unresolved" && (
              <p className="invalid">{resolution.name} does not resolve to an address.</p>
            )}
          </div>

          {network?.requireAuth && !me && (
            <div className="auth">
              {config?.authConfigured === false ? (
                <p className="warn">Google sign-in is not configured on this deployment.</p>
              ) : (
                <>
                  <a className="google-btn" href="/api/auth/login">
                    <GoogleLogo />
                    Sign in with Google
                  </a>
                  {config && config.allowedDomains.length > 0 && (
                    <p className="auth__hint">
                      Use a Google account on: {config.allowedDomains.join(", ")}
                    </p>
                  )}
                </>
              )}
            </div>
          )}

          {me && (
            <div className="account">
              {me.picture ? (
                <img
                  className="account__avatar"
                  src={me.picture}
                  alt=""
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="account__avatar account__avatar--initial">
                  {me.email[0]?.toUpperCase()}
                </div>
              )}
              <div className="account__identity">
                {me.name && <span className="account__name">{me.name}</span>}
                <span className="account__email">{me.email}</span>
              </div>
              <button className="account__signout" type="button" onClick={onSignOut}>
                Sign out
              </button>
            </div>
          )}

          {blockedByWhitelist && network && (
            <p className="warn">
              {me?.emailVerified === false
                ? "This Google account's email is not verified."
                : `This Google account's domain isn't allowed to use the ${network.name} faucet.`}
            </p>
          )}

          <button className="action-button" type="button" onClick={onSubmit} disabled={!canSubmit}>
            {inFlight ? "Sending…" : actionLabel}
          </button>

          {status.kind === "success" && network && (
            <p className="result success">
              {network.mode === "mint" ? "Minted" : "Sent"} {network.amount} {network.tokenSymbol}{" "}
              to{" "}
              {looksLikeEns(trimmed)
                ? `${trimmed} (${shortAddress(status.resolvedAddress)})`
                : shortAddress(status.resolvedAddress)}
              .{" "}
              <a href={status.explorerUrl} target="_blank" rel="noreferrer">
                View on Etherscan
              </a>
            </p>
          )}
          {status.kind === "error" && <p className="result error">{status.message}</p>}
        </div>
      </div>
    </div>
  )
}
