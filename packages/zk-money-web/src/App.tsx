import { useEffect, useMemo, useState } from "react"
import { loadConfig, type AppConfig } from "./lib/config"
import { parseSubdomainTag } from "./lib/subdomain"
import { validateTag } from "./lib/tag"
import { resolveDepositAddress } from "./lib/gatewayClient"
import { ReceiveCard } from "./components/ReceiveCard"
import { NotFound } from "./components/NotFound"
import { ErrorState } from "./components/ErrorState"
import { DownloadCta } from "./components/DownloadCta"

/**
 * Dependencies the page needs to run. Injected in tests; built from
 * `import.meta.env` + `window.location` in production.
 */
export interface AppDeps {
  config: AppConfig
  hostname: string
  resolve: typeof resolveDepositAddress
}

function buildDefaultDeps(): AppDeps {
  return {
    config: loadConfig(import.meta.env as unknown as Record<string, string | undefined>),
    hostname: window.location.hostname,
    resolve: resolveDepositAddress,
  }
}

type SuccessData = { depositAddress: `0x${string}`; token: `0x${string}`; chainId: number }

type View =
  | { kind: "loading"; handle: string }
  | { kind: "success"; handle: string; data: SuccessData }
  | { kind: "not_found"; handle: string | null }
  | { kind: "error"; handle: string; configError?: boolean }

export function App({ deps }: { deps?: AppDeps } = {}) {
  // Resolve deps + parse the tag once. A config failure (misconfigured deploy)
  // surfaces as a non-retriable error rather than a white screen.
  const init = useMemo(() => {
    try {
      const d = deps ?? buildDefaultDeps()
      const parsed = parseSubdomainTag(d.hostname, d.config.baseDomain)
      const tag = parsed && validateTag(parsed).valid ? parsed : null
      return { ok: true as const, deps: d, tag }
    } catch {
      return { ok: false as const }
    }
  }, [deps])

  const [view, setView] = useState<View>(() => {
    if (!init.ok) return { kind: "error", handle: "", configError: true }
    if (!init.tag) return { kind: "not_found", handle: null }
    return { kind: "loading", handle: init.tag }
  })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!init.ok || !init.tag) return
    const tag = init.tag
    const { config, resolve } = init.deps
    let cancelled = false
    setView({ kind: "loading", handle: tag })

    resolve({ gatewayUrl: config.gatewayUrl, tag }).then((r) => {
      if (cancelled) return
      if (r.kind === "ok") {
        // Token + chainId for the EIP-681 QR come from config (the gateway
        // returns only the address). FUTURE: both come from on-chain ENS
        // CCIP-Read resolution — see lib/gatewayClient.ts.
        setView({
          kind: "success",
          handle: tag,
          data: { depositAddress: r.depositAddress, token: config.tokenAddress, chainId: config.chainId },
        })
      } else if (r.kind === "not_found") {
        setView({ kind: "not_found", handle: tag })
      } else {
        setView({ kind: "error", handle: tag })
      }
    })

    return () => {
      cancelled = true
    }
  }, [init, attempt])

  return (
    <main className="page">
      <h1 className="brand">zk.money</h1>

      {view.kind === "loading" && (
        <section className="state">
          <p className="handle">@{view.handle}.zk.money</p>
          <p className="muted">Generating a private payment address…</p>
        </section>
      )}

      {view.kind === "success" && (
        <ReceiveCard
          handle={view.handle}
          depositAddress={view.data.depositAddress}
          token={view.data.token}
          chainId={view.data.chainId}
        />
      )}

      {view.kind === "not_found" && <NotFound handle={view.handle} />}

      {view.kind === "error" &&
        (view.configError ? (
          <ErrorState title="Configuration error" message="This page is misconfigured." />
        ) : (
          <ErrorState onRetry={() => setAttempt((n) => n + 1)} />
        ))}

      <DownloadCta />
    </main>
  )
}
