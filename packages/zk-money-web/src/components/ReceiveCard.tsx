import { useEffect, useRef, useState } from "react"
import { QRCodeSVG } from "qrcode.react"
import type { Address } from "viem"
import { buildErc20TransferUriWithoutAmount } from "../lib/eip681"

/**
 * The success state: recipient handle (when there is one), the fresh
 * stealth-address QR (EIP-681, amount-less), and a copy-address control.
 * Receive-only — renders nothing about the recipient's L2 address, XMTP
 * handle, or app connection (plan R10/R6).
 *
 * `handle` is absent for a name-less `/connect#…` link: the recipient has no
 * subdomain, and the paylink handle must never be surfaced as an identity.
 * `addressFromLink` marks an address read from the link's encrypted packet
 * (rather than minted by the gateway) — the hint names that property honestly;
 * the AEAD path is not weaker than the gateway path (plan D8).
 */
export function ReceiveCard({
  handle,
  depositAddress,
  token,
  chainId,
  addressFromLink,
}: {
  handle?: string
  depositAddress: Address
  token: Address
  chainId: number
  addressFromLink?: boolean
}) {
  const uri = buildErc20TransferUriWithoutAmount({ token, chainId, to: depositAddress })
  const [copied, setCopied] = useState<"idle" | "ok" | "fail">("idle")
  const copiedTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(copiedTimer.current), [])

  async function copy() {
    try {
      await navigator.clipboard.writeText(depositAddress)
      setCopied("ok")
      window.clearTimeout(copiedTimer.current)
      copiedTimer.current = window.setTimeout(() => setCopied("idle"), 2000)
    } catch {
      setCopied("fail")
    }
  }

  return (
    <section className="receive-card">
      {handle !== undefined && <p className="handle">@{handle}.zk.money</p>}
      <p className="tagline">private payments</p>

      {addressFromLink && (
        <p className="muted small" data-testid="from-link-hint">
          Address provided by this link.
        </p>
      )}

      {/* aria-label doubles as the test hook for the encoded URI. */}
      <div className="qr" data-testid="stealth-qr" aria-label={uri}>
        <QRCodeSVG value={uri} size={232} marginSize={2} />
      </div>

      {/* Always selectable so a clipboard denial still has a manual path. */}
      <code className="address" data-testid="stealth-address">
        {depositAddress}
      </code>

      <button type="button" onClick={copy}>
        {copied === "ok" ? "Copied" : "Copy address"}
      </button>

      {copied === "fail" && (
        <p className="copy-hint" role="alert">
          Couldn&rsquo;t copy automatically — select the address above and copy it manually.
        </p>
      )}

      <p className="note">
        Send the bridged token on this chain. Very small amounts below the network minimum
        may not arrive. Funds land privately in their Obsidion wallet.
      </p>
    </section>
  )
}
