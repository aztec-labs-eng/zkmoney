import { CanvasTexture } from "three"

/** Soft round sprite for Points/glow materials (procedural, no assets). */
export function glowSprite(color: string, hardness = 0): CanvasTexture {
  const size = 128
  const c = document.createElement("canvas")
  c.width = c.height = size
  const ctx = c.getContext("2d")!
  const g = ctx.createRadialGradient(size / 2, size / 2, (size / 2) * hardness, size / 2, size / 2, size / 2)
  g.addColorStop(0, color)
  g.addColorStop(1, "rgba(0,0,0,0)")
  ctx.fillStyle = g
  ctx.fillRect(0, 0, size, size)
  return new CanvasTexture(c)
}
