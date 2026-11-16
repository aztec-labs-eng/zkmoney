import { createElement, type CSSProperties, type ReactNode } from "react"
import { icons, resolveIconName, type IconName, type IconShape } from "@obsidion/design-core/icons"

export { resolveIconName, type IconName }

export interface IconProps {
  /** Canonical name (e.g. "clock") or an SF Symbol name (e.g. "clock.fill"). */
  name: IconName | string
  /** Height in px (width scales with the glyph's aspect ratio). Default 20. */
  size?: number
  /** Color; defaults to currentColor. */
  color?: string
  /** Stroke width for line icons. Default 2. */
  strokeWidth?: number
  className?: string
  style?: CSSProperties
}

const draw = (shapes: readonly IconShape[]): ReactNode[] =>
  shapes.map(([tag, attributes, children], key) =>
    createElement(tag, { key, ...attributes }, children && draw(children)),
  )

/**
 * Vector icon set, drawn from `@obsidion/design-core`'s glyphs: custom glyphs use traced path data; generic
 * glyphs are drawn on a 24x24 grid. Color inherits from text color unless `color` is set.
 */
export function Icon({ name, size = 20, color, strokeWidth = 2, className, style }: IconProps) {
  const key = resolveIconName(String(name))
  const def = key ? icons[key] : undefined
  if (!def) return null
  const viewBox = "viewBox" in def ? def.viewBox : "0 0 24 24"
  const [, , vw, vh] = viewBox.split(" ").map(Number)
  const width = Math.round(size * (vw! / vh!) * 100) / 100
  const stroke = "stroke" in def && def.stroke
  return (
    <svg
      viewBox={viewBox}
      width={width}
      height={size}
      fill={stroke ? "none" : "currentColor"}
      stroke={stroke ? "currentColor" : "none"}
      strokeWidth={stroke ? strokeWidth : undefined}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={color ? { color, ...style } : style}
      aria-hidden
    >
      {"paths" in def ? def.paths.map((d, key) => <path key={key} d={d} />) : draw(def.shapes)}
    </svg>
  )
}
