import { useEffect, useMemo, useState } from "react"
import { loadConfig, type AppConfig } from "./lib/config"
import { parseSubdomainTag } from "./lib/subdomain"
import { validateTag } from "./lib/tag"
import { resolveDepositAddress } from "./lib/gatewayClient"
import { parseConnectLink, type ConnectLink } from "./lib/connectPacket"
import { resolveConnect } from "./lib/resolveConnect"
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
  pathname: string
  hash: string
  resolve: typeof resolveDepositAddress
  resolveConnect: typeof resolveConnect
}

function buildDefaultDeps(): AppDeps {
  return {
    config: loadConfig(import.meta.env as unknown as Record<string, string | undefined>),
    hostname: window.location.hostname,
    pathname: window.location.pathname,
    hash: window.location.hash,
    resolve: resolveDepositAddress,
    resolveConnect,
  }
}

/**
 * Drop the decryption key from the URL bar + session history once it has done
 * its job. The key only ever lives in the fragment (never sent to any server);
 * this keeps it out of shoulder-surfing range and browser history too.
 */
function stripFragment() {
  try {
    window.history.replaceState(null, "", window.location.pathname + window.location.search)
  } catch {
    // History API unavailable — cosmetic hardening only, never fatal.
  }
}

type SuccessData = {
  depositAddress: `0x${string}`
  token: `0x${string}`
  chainId: number
  /** True when the address came out of the link's encrypted packet (D8 hint). */
  addressFromLink?: boolean
}

type View =
  | { kind: "loading"; handle: string | null }
  | { kind: "success"; handle: string | null; data: SuccessData }
  | { kind: "not_found"; handle: string | null }
  | { kind: "used" }
  | { kind: "download"; message: string }
  | { kind: "error"; handle: string | null; configError?: boolean }

/**
 * What this page load is doing, decided once from the URL:
 *
 *   - `request`  — a `/request#…` payment-request link. DORMANT: the sharer
 *     side doesn't mint these yet (XMTP request-money workstream); until it
 *     ships, the page shows a graceful "opens in the app" state instead of
 *     decrypting (plan D7 — intentional, not unfinished).
 *   - `gateway`  — a resolvable `{name}` subdomain, with or without a
 *     `/connect#…` packet. A named contact link deliberately IGNORES the
 *     packet and asks the gateway for a fresh per-visit address (plan D2 —
 *     unlinkability beats the packet's reusable embedded address).
 *   - `connect`  — a name-less `/connect#…` link: the packet is the only
 *     payable identity, so fetch + decrypt it. (A subdomain label that fails
 *     validateTag also lands here — there's no resolvable name to fall back
 *     to, so it's treated name-less, per the plan's review hardening.)
 *   - `none`     — no name, no packet: not receiving.
 */
type Mode =
  | { kind: "request" }
  | { kind: "gateway"; tag: string }
  | { kind: "connect"; link: ConnectLink }
  | { kind: "none" }

export function App({ deps }: { deps?: AppDeps } = {}) {
  // Resolve deps + parse the URL once. A config failure (misconfigured
  // deploy) surfaces as a non-retriable error rather than a white screen.
  const init = useMemo(() => {
    try {
      const d = deps ?? buildDefaultDeps()
      const parsed = parseSubdomainTag(d.hostname, d.config.baseDomain)
      const tag = parsed && validateTag(parsed).valid ? parsed : null
      const link = parseConnectLink(d.pathname, d.hash)

      let mode: Mode
      if (link?.isRequest) mode = { kind: "request" }
      else if (tag) mode = { kind: "gateway", tag }
      else if (link) mode = { kind: "connect", link }
      else mode = { kind: "none" }

      // `link` is captured here, so the URL fragment is never needed again —
      // the strip effect below can drop it for EVERY link-bearing mode.
      return { ok: true as const, deps: d, mode, hadConnectLink: link !== null }
    } catch {
      return { ok: false as const }
    }
  }, [deps])

  // Drop the decryption key from the URL/history as soon as the link is
  // parsed — on every mode and outcome (named gateway, dormant /request,
  // error, used), not just a successful decrypt. The handle+key live in
  // `init`, so retry keeps working after the strip.
  useEffect(() => {
    if (init.ok && init.hadConnectLink) stripFragment()
  }, [init])

  const [view, setView] = useState<View>(() => {
    if (!init.ok) return { kind: "error", handle: "", configError: true }
    switch (init.mode.kind) {
      case "request":
        return {
          kind: "download",
          message: "This payment request opens in the Obsidion app. Get the app to view and pay it.",
        }
      case "gateway":
        return { kind: "loading", handle: init.mode.tag }
      case "connect":
        return { kind: "loading", handle: null }
      case "none":
        return { kind: "not_found", handle: null }
    }
  })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!init.ok) return
    const { deps: d, mode } = init
    const { config } = d
    let cancelled = false

    if (mode.kind === "gateway") {
      const tag = mode.tag
      setView({ kind: "loading", handle: tag })

      d.resolve({ gatewayUrl: config.gatewayUrl, tag }).then((r) => {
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
    } else if (mode.kind === "connect") {
      setView({ kind: "loading", handle: null })

      d.resolveConnect({
        paylinkUrl: config.paylinkStorageUrl,
        handle: mode.link.handle,
        key: mode.link.key,
        // Mode selection guarantees both of these for the connect arm (a
        // request link became mode "request"; a valid tag became "gateway"),
        // but derive them anyway so the invariants live in one place.
        hasName: false,
        isRequest: mode.link.isRequest,
        network: config.network,
      }).then((r) => {
        if (cancelled) return
        if (r.kind === "embedded") {
          setView({
            kind: "success",
            handle: null, // R6: never surface the paylink handle as an identity
            data: {
              depositAddress: r.stealthAddress,
              token: config.tokenAddress,
              chainId: config.chainId,
              addressFromLink: true,
            },
          })
        } else if (r.kind === "used") {
          setView({ kind: "used" })
        } else if (r.kind === "error") {
          setView({ kind: "error", handle: null })
        } else {
          // "download" — a valid packet with nothing payable on the web. The
          // only other kind, "gateway", is unreachable with hasName: false
          // (both the classifier and resolveConnect produce it only for named
          // links) and degrades identically if that invariant ever breaks.
          setView({
            kind: "download",
            message: "This link opens in the Obsidion app. Get the app to connect privately.",
          })
        }
      })
    }

    return () => {
      cancelled = true
    }
  }, [init, attempt])

  return (
    <main className="page">
      <h1 className="brand">zk.money</h1>

      {view.kind === "loading" &&
        (view.handle !== null ? (
          <section className="state">
            <p className="handle">@{view.handle}.zk.money</p>
            <p className="muted">Generating a private payment address…</p>
          </section>
        ) : (
          <section className="state">
            <p className="muted">Opening payment link…</p>
          </section>
        ))}

      {view.kind === "success" && (
        <ReceiveCard
          handle={view.handle ?? undefined}
          depositAddress={view.data.depositAddress}
          token={view.data.token}
          chainId={view.data.chainId}
          addressFromLink={view.data.addressFromLink}
        />
      )}

      {view.kind === "not_found" && <NotFound handle={view.handle} />}

      {view.kind === "used" && (
        <ErrorState
          title="Link already used or expired"
          message="Each payment link works once. Ask for a fresh link, or get Obsidion to receive directly."
        />
      )}

      {view.kind === "download" && (
        <section className="state">
          <p className="handle">Open in the app</p>
          <p className="muted">{view.message}</p>
        </section>
      )}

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
