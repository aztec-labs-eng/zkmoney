import { useState } from "react"
import { QRCodeSVG } from "qrcode.react"
import type { Address } from "viem"
import { buildErc20TransferUriWithoutAmount } from "../lib/eip681"

/**
 * The success state: recipient handle, the fresh stealth-address QR (EIP-681,
 * amount-less), and a copy-address control. Receive-only — renders nothing about
 * the recipient's L2 address, XMTP handle, or app connection (plan R10).
 */
export function ReceiveCard({
  handle,
  depositAddress,
  token,
  chainId,
}: {
  handle: string
  depositAddress: Address
  token: Address
  chainId: number
}) {
  const uri = buildErc20TransferUriWithoutAmount({ token, chainId, to: depositAddress })
  const [copied, setCopied] = useState<"idle" | "ok" | "fail">("idle")

  async function copy() {
    try {
      await navigator.clipboard.writeText(depositAddress)
      setCopied("ok")
      window.setTimeout(() => setCopied("idle"), 2000)
    } catch {
      setCopied("fail")
    }
  }

  return (
    <section className="receive-card">
      <p className="handle">@{handle}.zk.money</p>
      <p className="tagline">private payments</p>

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
