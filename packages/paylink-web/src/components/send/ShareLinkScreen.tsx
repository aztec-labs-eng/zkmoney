import { Copy, Share2, QrCode } from "lucide-react"
import { useState } from "react"
import type { PaylinkState } from "src/hooks/useCreatePaylink"
import { formatUnits } from "viem"

interface ShareLinkScreenProps {
  state: PaylinkState
  onReset: () => void
}

export default function ShareLinkScreen({ state, onReset }: ShareLinkScreenProps) {
  const [copied, setCopied] = useState(false)

  const amountDisplay = state.amountRaw ? formatUnits(state.amountRaw, 18) : "0"
  const currency = state.formData?.currency ?? "USDC"
  const reference = state.formData?.reference
  const protectionEnabled = state.formData?.protectionEnabled
  const bindTo = state.formData?.bindTo
  const bindValue = state.formData?.bindValue
  const expiration = state.formData?.expiration
  const paylinkUrl = state.paylinkUrl ?? ""

  // Truncate URL for display
  const displayUrl = paylinkUrl
    ? paylinkUrl.replace("https://", "").split("#")[0] + "(...)"
    : ""

  const now = new Date()
  const timestamp = `${now.getDate().toString().padStart(2, "0")}-${(now.getMonth() + 1).toString().padStart(2, "0")}-${now.getFullYear()} ${now.getHours().toString().padStart(2, "0")}:${now.getMinutes().toString().padStart(2, "0")}:${now.getSeconds().toString().padStart(2, "0")}`

  async function handleCopy() {
    if (!paylinkUrl) return
    try {
      await navigator.clipboard.writeText(paylinkUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // fallback: do nothing
    }
  }

  async function handleShare() {
    if (!paylinkUrl) return
    if (navigator.share) {
      try {
        await navigator.share({ url: paylinkUrl, title: "Payment Link" })
        return
      } catch {
        // user cancelled or not supported, fall through to copy
      }
    }
    await handleCopy()
  }

  return (
    <div className="flex flex-col gap-8 items-center px-6 pt-6 pb-8 flex-1 overflow-y-auto">
      {/* Hero: shield + amount */}
      <div className="flex flex-col gap-6 items-center w-full">
        <img
          src="/shield-hero.svg"
          alt=""
          className="w-[150px] h-[131px]"
        />
        <div className="flex items-end justify-center gap-2.5">
          <span className="font-semibold text-[48px] text-white leading-none">
            -${amountDisplay}
          </span>
          <span className="font-medium text-[14px] text-white tracking-[-0.154px] pb-2">
            {currency}
          </span>
        </div>
      </div>

      {/* Reference */}
      {reference && (
        <div className="flex flex-col gap-2 items-start w-full">
          <p className="text-secondary-text text-[12px] font-medium leading-[1.5] w-full text-center">
            Reference
          </p>
          <div className="bg-card-bg rounded-card p-3 w-full min-h-[48px] flex items-center">
            <p className="text-white text-[12px] font-medium leading-[1.5]">
              {reference}
            </p>
          </div>
        </div>
      )}

      {/* Protected Payment */}
      {protectionEnabled && (
        <div className="flex flex-col gap-2 items-start w-full">
          <p className="text-secondary-text text-[12px] font-medium leading-[1.5] w-full text-center">
            Protected Payment
          </p>
          <div className="bg-card-bg rounded-card p-3 flex flex-col gap-3 w-full text-white leading-[1.5]">
            <div className="flex items-center gap-2.5 w-full">
              <p className="flex-1 text-[12px] font-medium">
                Bind to {bindTo === "x-username" ? "X username" : "Email"}
              </p>
              <p className="text-[14px] font-semibold text-right">
                {bindTo === "x-username" ? `@${bindValue}` : bindValue}
              </p>
            </div>
            <div className="flex items-center gap-2.5 w-full">
              <p className="flex-1 text-[12px] font-medium">
                Expiration duration
              </p>
              <p className="text-[14px] font-semibold text-right">
                {expiration}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Share section */}
      <div className="flex flex-col gap-6 items-start w-full">
        <div className="flex flex-col gap-1 items-start w-full">
          <p className="text-secondary-text text-[12px] font-normal leading-[20px] text-center w-full">
            Share the code or link to pay
          </p>
          <div className="flex items-center justify-center gap-2.5 w-full">
            <p className="text-white text-[14px] font-bold leading-[1.5]">
              {displayUrl}
            </p>
            <QrCode size={18} className="text-white shrink-0" />
          </div>
        </div>

        <div className="flex gap-2 items-start w-full">
          <button
            onClick={handleCopy}
            className="flex-1 flex items-center justify-center gap-1 py-3 rounded-pill border border-[#a000ff] overflow-hidden"
          >
            <Copy size={24} className="text-white" />
            <span className="font-semibold text-[16px] text-white leading-6">
              {copied ? "Copied!" : "Copy link"}
            </span>
          </button>
          <button
            onClick={handleShare}
            className="flex-1 flex items-center justify-center gap-1 py-3 rounded-pill bg-cta-gradient overflow-hidden"
          >
            <Share2 size={24} className="text-white" />
            <span className="font-semibold text-[16px] text-white leading-6">
              Share
            </span>
          </button>
        </div>
      </div>

      {/* Payment tracking */}
      <div className="flex flex-col gap-2 items-start w-full">
        <p className="text-secondary-text text-[12px] font-medium leading-[1.5] w-full text-center">
          Payment tracking
        </p>
        <div className="bg-card-bg rounded-card p-3 flex flex-col gap-4 w-full">
          {/* Link created */}
          <div className="flex items-center gap-6 w-full">
            <div className="flex flex-col items-center self-stretch">
              <div className="w-0.5 flex-1 bg-white/40 rounded-full" />
            </div>
            <div className="flex-1 flex flex-col gap-1">
              <div className="flex items-center gap-2.5 py-1 w-full">
                <p className="flex-1 text-white text-[12px] font-medium leading-[1.5]">
                  Link created
                </p>
                <p className="text-secondary-text text-[12px] font-normal leading-[1.35] text-right">
                  {timestamp}
                </p>
              </div>
            </div>
          </div>
          {/* Payment claimed (pending) */}
          <div className="flex items-center gap-6 w-full">
            <div className="flex flex-col items-center self-stretch">
              <div className="w-0.5 flex-1 bg-white/20 rounded-full" />
            </div>
            <div className="flex-1 flex flex-col py-1">
              <p className="text-white/40 text-[12px] font-medium leading-[1.5]">
                Payment claimed
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
