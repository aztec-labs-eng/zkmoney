import { useRef, useState } from "react"
import { WalletError } from "@obsidion/core/errors"
import { showReportableError } from "../../../errors/errorModal"
import { StyledQr } from "../../parts/StyledQr"
import { useDomEffect } from "../../parts/useDomEffect"
import { CODE_LOGO } from "../ReceiveCodeFace"
import { fmt } from "../../../lib/fmt"
import copy from "@obsidion/wallet-features/receive/PrintedCard/PrintedCard.copy"
import receiveCodeCopy from "@obsidion/wallet-features/receive/receiveCode.copy"

/** The printed code's host: it opens the pay page, and wallets resolve it through ENS. */
export const printedCodeHost = (tag: string) => `${tag}.zk.money`

const blurb = (tag: string) => fmt(copy.blurb, { host: printedCodeHost(tag) })

async function dataUrl(src: string): Promise<string> {
  const blob = await (await fetch(src)).blob()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = reject
    img.src = src
  })
}

function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = []
  let line = ""
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word
    if (line && ctx.measureText(next).width > width) {
      lines.push(line)
      line = word
    } else line = next
  }
  return [...lines, line]
}

/** Draws the card to a PNG. An SVG drawn as an image loads nothing external, so the logo goes inline. */
async function cardPng(qr: SVGSVGElement, tag: string): Promise<Blob> {
  const logo = await dataUrl(CODE_LOGO)
  const xml = new XMLSerializer()
    .serializeToString(qr)
    .replace(`href="${CODE_LOGO}"`, `href="${logo}"`)
  const code = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`)
  const canvas = document.createElement("canvas")
  canvas.width = 1200
  canvas.height = 1700
  const ctx = canvas.getContext("2d")
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
  if (!ctx) throw new Error("no canvas")
  const font = getComputedStyle(document.body).fontFamily
  const text = (s: string, y: number, size: number, weight = 700, color = "#141413") => {
    ctx.font = `${weight} ${size}px ${font}`
    ctx.fillStyle = color
    ctx.fillText(s, 600, y)
  }
  ctx.fillStyle = "#fff"
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.textAlign = "center"
  text(copy.brand, 110, 44)
  text(receiveCodeCopy.scanToPay, 220, 80)
  ctx.drawImage(code, 200, 290, 800, 800)
  text(`@${tag}`, 1200, 72)
  text(printedCodeHost(tag), 1275, 44, 500, "#6b6b6b")
  ctx.font = `500 36px ${font}`
  wrap(ctx, blurb(tag), 960).forEach((line, i) => text(line, 1390 + i * 50, 36, 500, "#141413"))
  return new Promise((resolve, reject) =>
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("no image"))), "image/png"),
  )
}

/**
 * The printed card: the tag's own host, so it never expires. Kept off screen; printing shows only it.
 */
export function PrintedCard({ tag }: { tag: string }) {
  return (
    <div className="ww-print-card ww-print-card--offscreen" aria-hidden>
      <span className="ww-print-card__brand">{copy.brand}</span>
      <span className="ww-print-card__title">{receiveCodeCopy.scanToPay}</span>
      <StyledQr
        value={`https://${printedCodeHost(tag)}`}
        icon={CODE_LOGO}
        size={220}
        label={copy.label}
      />
      <b className="ww-print-card__tag">@{tag}</b>
      <span className="ww-print-card__host">{printedCodeHost(tag)}</span>
      <p>{blurb(tag)}</p>
    </div>
  )
}

/** Downloads the printed card for `tag` as a PNG. A card it can't make opens the error sheet. */
export function useSaveCard(tag: string) {
  const [saving, setSaving] = useState(false)
  /** The last saved card: its URL lives until the next save replaces it or the screen goes. */
  const [saved, setSaved] = useState<string>()
  useDomEffect(() => (saved ? () => URL.revokeObjectURL(saved) : undefined), [saved])
  /** The screen has gone, so a card that finishes rendering after it is revoked at once. */
  const closed = useRef(false)
  useDomEffect(() => {
    closed.current = false
    return () => {
      closed.current = true
    }
  }, [])
  const save = async () => {
    const qr = document.querySelector<SVGSVGElement>(".ww-print-card svg")
    if (!qr || saving) return
    setSaving(true)
    try {
      const url = URL.createObjectURL(await cardPng(qr, tag))
      const a = document.createElement("a")
      a.href = url
      a.download = `${tag}-zk-money.png`
      a.click()
      if (closed.current) URL.revokeObjectURL(url)
      else setSaved(url)
    } catch (err) {
      showReportableError(
        new WalletError("receive.cardUnsaved", undefined, { cause: err }),
        "receive:save-card",
      )
    } finally {
      setSaving(false)
    }
  }
  return { saving, save }
}
