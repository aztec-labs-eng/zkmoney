/**
 * `/request#<fragment>` — the payer's entry to a payment-request link.
 * The page sits outside AccountGate so the SIPA QR paints before PXE is up;
 * the accountless right pane nests the existing claim wizard behind that gate.
 *
 * With a local identity the packet validates (legacy links tolerated) and the
 * flow hands off to the existing contact send screen with the request in
 * router state. Without one it renders the accountless surface: a SIPA
 * deposit-QR payment panel (left) beside the existing claim wizard (right).
 * An embedded `sipaAddress` is the payee directly; without one the tag CCIP-resolves to one.
 * No XMTP signal is sent (no account) — the requester's wallet joins the claimed deposit to
 * the minted row by address instead.
 */
import { useEffect, useMemo, useRef, useState } from "react"
import { Outlet, useLocation, useNavigate } from "react-router-dom"
import { createPublicClient, formatUnits, type Address, type PublicClient } from "viem"
import { createNode } from "@obsidion/sdk"
import { decodeRequestInline, type RequestInlinePacket } from "@obsidion/front-core"
import {
  AuroraBackground,
  Card,
  PrimaryGradientButton,
  ScreenNavBar,
  Spinner,
} from "@obsidion/web-ds"
import { renderSVG } from "uqr"
import { getConfig, l1Transport } from "../../config/env"
import { getOxideTuple } from "../../config/oxideTuple"
import { fireEvent, requestAmountBucket } from "../../lib/analytics"
import { useCopy } from "../../ui/hooks"
import { loadOnboardedIdentity } from "../identity/walletIdentity"
import { resolveTagForCommit } from "../contacts/registryResolution"
import { resolveAccountlessRequest, type AccountlessResolveResult } from "./accountlessRequest"
import { requestAmountDisplay, validateRequestPacket, type RequestLinkProblem } from "./requestLink"
import { buildErc20TransferUriWithoutAmount } from "./eip681"

const PROBLEM_COPY: Record<RequestLinkProblem, string> = {
  expired: "This payment request has expired.",
  wrongNetwork: "This payment request is for a different network.",
  wrongToken: "This payment request is for a token this wallet doesn't support.",
  legacyUnverifiable:
    "This link is from an older app version and can't be paid from the web without an account — sign up, or open it in the zk.money app.",
}

async function fetchRollupAddress(): Promise<string> {
  const config = getConfig()
  const { rollupAddress } = await createNode(
    config.nodeUrl,
    config.nodeApiKey,
  ).getL1ContractAddresses()
  return rollupAddress.toString()
}

export function RequestLandingScreen() {
  const location = useLocation()
  const fragment = location.hash.replace(/^#/, "")
  const packet = useMemo(() => {
    try {
      return decodeRequestInline(fragment)
    } catch {
      return null
    }
  }, [fragment])
  // Synchronous branch: localStorage identity + MSK breadcrumb, no gate needed.
  const hasIdentity = !!loadOnboardedIdentity()

  if (!packet) {
    return (
      <div className="ww-flow">
        <ScreenNavBar title="Payment request" />
        <Card style={{ marginTop: 24 }}>
          <div style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}>
            This payment-request link could not be read.
          </div>
        </Card>
      </div>
    )
  }
  return hasIdentity ? <SignedInRequest packet={packet} /> : <AccountlessRequest packet={packet} />
}

/** Validate, then hand off to the existing contact send flow with the request in router state. */
function SignedInRequest({ packet }: { packet: RequestInlinePacket }) {
  const navigate = useNavigate()
  const [problem, setProblem] = useState<RequestLinkProblem | null>(null)
  const [error, setError] = useState<string>()

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const [rollupAddress, tuple] = await Promise.all([
          fetchRollupAddress(),
          getOxideTuple(getConfig()),
        ])
        if (cancelled) return
        const found = validateRequestPacket(packet, {
          rollupAddress,
          l2Token: tuple.l2Token,
          requireTokenAddress: false,
        })
        if (found) {
          setProblem(found)
          return
        }
        const amountDisplay = requestAmountDisplay(packet)
        navigate(`/contacts/${encodeURIComponent(packet.requesterTag)}/send`, {
          replace: true,
          state: {
            request: {
              id: packet.requestId,
              tag: packet.requesterTag,
              amount: amountDisplay ? Number(amountDisplay) : 0,
              source: "link",
              requesterAddress: packet.requesterAddress,
              note: packet.note,
            },
          },
        })
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [packet, navigate])

  return (
    <div className="ww-flow">
      <ScreenNavBar title="Payment request" />
      {problem || error ? (
        <Card style={{ marginTop: 24 }}>
          <div style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}>
            {problem ? PROBLEM_COPY[problem] : error}
          </div>
        </Card>
      ) : (
        <div style={{ display: "flex", justifyContent: "center", padding: "48px 0" }}>
          <Spinner />
        </div>
      )}
    </div>
  )
}

type PanelState =
  | { kind: "loading" }
  | { kind: "problem"; problem: RequestLinkProblem }
  | { kind: "resolved"; result: AccountlessResolveResult }
  | { kind: "error"; message: string; retryable: boolean }

/** No-account surface: SIPA deposit QR panel (left) + the /claim wizard (right). */
function AccountlessRequest({ packet }: { packet: RequestInlinePacket }) {
  const { copied, copy } = useCopy()
  const embeddedSipa = packet.sipaAddress
  const [state, setState] = useState<PanelState>({ kind: "loading" })
  const [l1, setL1] = useState<{ token: Address; chainId: number }>()
  const [attempt, setAttempt] = useState(0)
  // Single-flight: racing two CCIP resolves would fork the flow across two addresses.
  const inFlight = useRef(false)

  const decimals = packet.tokenDecimals ?? 6
  const symbol = packet.tokenSymbol ?? "zkUSD"
  const amountDisplay = requestAmountDisplay(packet)

  // The signed-in path reports its open from the contact send screen; this covers the
  // accountless surface (usually a no-op — a visitor with no account granted no consent).
  useEffect(() => {
    fireEvent("request_opened", {
      source: "link",
      amount_bucket: requestAmountBucket(amountDisplay ? Number(amountDisplay) : 0),
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only funnel entry
  }, [])
  const sipaAddress = state.kind === "resolved" ? state.result.sipaAddress : embeddedSipa
  const tagWarning = state.kind === "resolved" ? state.result.tagWarning : undefined
  // An any-amount link is fully payable from the fragment once the token is known. A fixed-amount
  // one is not: its URI must carry amount + deposit fee, so it waits for the fee read. Either way
  // the QR only ever encodes a token/chain-scoped EIP-681 URI, never a bare address.
  const earlyUri =
    embeddedSipa && l1 && packet.amountAtomic === 0n
      ? buildErc20TransferUriWithoutAmount({
          token: l1.token,
          chainId: l1.chainId,
          to: embeddedSipa as Address,
        })
      : undefined
  const paymentUri = state.kind === "resolved" ? state.result.paymentUri : earlyUri

  useEffect(() => {
    if (inFlight.current) return
    inFlight.current = true
    let cancelled = false
    ;(async () => {
      try {
        const config = getConfig()
        const [rollupAddress, tuple] = await Promise.all([
          fetchRollupAddress(),
          getOxideTuple(config),
        ])
        if (cancelled) return
        const problem = validateRequestPacket(packet, {
          rollupAddress,
          l2Token: tuple.l2Token,
          requireTokenAddress: true,
        })
        if (problem) {
          setState({ kind: "problem", problem })
          return
        }
        setL1({ token: tuple.token as Address, chainId: config.l1ChainId })
        const publicClient = createPublicClient({
          chain: config.l1Chain,
          transport: l1Transport(config),
        }) as PublicClient
        const result = await resolveAccountlessRequest(packet, {
          tuple,
          publicClient,
          resolveRequester: resolveTagForCommit,
          chainId: config.l1ChainId,
          network: config.network,
        })
        if (!cancelled) setState({ kind: "resolved", result })
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        // Registry identity failures are final; network/resolve failures retry.
        const retryable = !message.includes("no longer")
        if (!cancelled) setState({ kind: "error", message, retryable })
      } finally {
        inFlight.current = false
      }
    })()
    return () => {
      cancelled = true
    }
  }, [packet, attempt])

  const feeDisplay = (fee: bigint) => `${formatUnits(fee, decimals)} ${symbol}`
  const showQr = !!paymentUri && state.kind !== "problem"
  const preparing = state.kind === "loading" && !showQr

  return (
    <div className="ww-onboard ww-onboard--request">
      <div className="ww-onboard__brand">
        <AuroraBackground style={{ position: "absolute", inset: 0 }} />
        <div className="ww-onboard__brand-inner">
          <div>
            <div style={{ color: "var(--text-secondary)", fontSize: 14, marginBottom: 4 }}>
              Payment request from
            </div>
            <div style={{ fontSize: 24, fontWeight: 700 }}>@{packet.requesterTag}.zk.money</div>
            <div style={{ fontSize: 40, fontWeight: 700, marginTop: 12 }}>
              {amountDisplay ? `${amountDisplay} ${symbol}` : "Any amount"}
            </div>
            {packet.note && (
              <div style={{ color: "var(--text-secondary)", fontSize: 14, marginTop: 8 }}>
                “{packet.note}”
              </div>
            )}
            {packet.expiresAt && (
              <div style={{ color: "var(--text-secondary)", fontSize: 13, marginTop: 4 }}>
                Expires {new Date(packet.expiresAt).toLocaleDateString()}
              </div>
            )}
          </div>

          {preparing && (
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <Spinner />
              <div style={{ color: "var(--text-secondary)", fontSize: 14 }}>
                {embeddedSipa
                  ? "Preparing a one-time payment address"
                  : "Preparing a one-time payment address — this can take up to a minute"}
              </div>
            </div>
          )}

          {state.kind === "problem" && (
            <div style={{ color: "var(--text-secondary)", fontSize: 15 }}>
              {PROBLEM_COPY[state.problem]}
            </div>
          )}

          {state.kind === "error" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 360 }}>
              <div style={{ color: "var(--accent-pink)", fontSize: 14 }}>{state.message}</div>
              {state.retryable && (
                <PrimaryGradientButton title="Try again" onClick={() => setAttempt((n) => n + 1)} />
              )}
            </div>
          )}

          {/* The @tag is the identity on screen but the link supplies the address — a mismatch has
              to outrank the QR, not sit under it. */}
          {tagWarning && (
            <div
              role="alert"
              style={{
                border: "1px solid var(--accent-pink)",
                borderRadius: 10,
                color: "var(--accent-pink)",
                fontSize: 14,
                maxWidth: 400,
                padding: "10px 12px",
              }}
            >
              {tagWarning} — check with them before sending.
            </div>
          )}

          {showQr && (
            <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 400 }}>
              <div
                aria-label="Payment QR code"
                style={{
                  width: 240,
                  height: 240,
                  borderRadius: 12,
                  overflow: "hidden",
                  background: "#fff",
                }}
                dangerouslySetInnerHTML={{ __html: renderSVG(paymentUri) }}
              />
              <button
                onClick={() => sipaAddress && void copy(sipaAddress)}
                style={{
                  background: "none",
                  border: "1px solid var(--border-hairline)",
                  borderRadius: 10,
                  color: "var(--text-primary)",
                  cursor: "pointer",
                  fontFamily: "monospace",
                  fontSize: 12,
                  padding: "10px 12px",
                  textAlign: "left",
                  wordBreak: "break-all",
                }}
                title="Copy address"
              >
                {copied ? "Copied" : sipaAddress}
              </button>
              {state.kind === "resolved" && (
                <div style={{ color: "var(--text-secondary)", fontSize: 13 }}>
                  {amountDisplay
                    ? `Send ${formatUnits(
                        state.result.grossAtomic,
                        decimals,
                      )} ${symbol} — the requested ${amountDisplay} plus the ${feeDisplay(
                        state.result.feeAtomic,
                      )} network deposit fee.`
                    : `Send any amount above ${feeDisplay(
                        state.result.feeAtomic,
                      )} — that much is kept as the deposit fee, and anything at or below it is lost.`}
                  {amountDisplay && state.result.feeAtomic >= packet.amountAtomic && (
                    <> Note: the deposit fee exceeds the requested amount.</>
                  )}
                </div>
              )}
              <div style={{ color: "var(--text-secondary)", fontSize: 12 }}>
                One-time address — send once, from any Ethereum wallet. This leg is public on
                Ethereum
                {embeddedSipa
                  ? ", and the requester sees the request marked paid once their wallet picks up the deposit."
                  : ", and the requester won't see this request marked as paid automatically."}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="ww-onboard__pane">
        <AuroraBackground style={{ position: "absolute", inset: 0 }} />
        <div className="ww-onboard-card">
          <Outlet />
        </div>
      </div>
    </div>
  )
}
