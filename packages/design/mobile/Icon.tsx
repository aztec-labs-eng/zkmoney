import type { ComponentType } from "react"
import Svg, { Circle, G, Path, Rect, type CommonPathProps } from "react-native-svg"
import { icons, phoneIcons, type IconGlyph, type IconShape } from "../core/src/icons"

/**
 * The glyphs the app draws, by the names its screens use: the web wallet's phone set, and the design
 * system's `Icon` glyphs where the phone set has none. Both are `@obsidion/design-core`'s.
 */
const glyphs = {
  "arrow-down": phoneIcons["arrow-down"],
  "arrow-left": phoneIcons["arrow-left"],
  "chevron-right": phoneIcons["chevron-right"],
  "send": phoneIcons.send,
  "menu": phoneIcons.menu,
  "x": phoneIcons.x,
  "logout": phoneIcons.logout,
  "home": phoneIcons.home,
  "search-field": phoneIcons["search-field"],
  "share-forward": phoneIcons["share-forward"],
  "qr-code": phoneIcons["qr-code"],
  "payments-arrows": phoneIcons["payments-arrows"],
  "copy": phoneIcons.copy,
  "link": icons.link,
  "clock": icons.clock,
  "clock-outline": icons["clock-outline"],
  "arrow-down-circle": icons["arrow-down-circle"],
  "history-clock": icons["history-clock"],
  "share-box": icons["share-box"],
  "reply": icons.reply,
  "forward": icons.forward,
  "reply-slash": icons["reply-slash"],
  "double-check": icons["double-check"],
  "pencil": icons.pencil,
  "trash": icons.trash,
  "person": icons.person,
  "user-follow": icons["user-follow"],
  "user-unfollow": icons["user-unfollow"],
  "check": icons.check,
  "chevron-left": icons["chevron-left"],
  "close": icons.x,
} satisfies Record<string, IconGlyph>

export type IconName = keyof typeof glyphs

const elements: Record<IconShape[0], ComponentType<Record<string, unknown>>> = {
  path: Path,
  circle: Circle,
  rect: Rect,
  g: G,
}

interface ShapeProps {
  shape: IconShape
  paint: CommonPathProps
  color: string
}

/**
 * An element of a glyph drawn as SVG shapes. A shape takes the glyph's paint unless it sets its own,
 * and `currentColor` is the icon's color.
 */
function Shape({ shape: [tag, attributes, children], paint, color }: ShapeProps) {
  const Element = elements[tag]
  const own = Object.fromEntries(
    Object.entries(attributes).map(([name, value]) => [
      name,
      value === "currentColor" ? color : value,
    ]),
  )
  return (
    <Element {...(tag === "g" ? {} : paint)} {...own}>
      {children?.map((child, key) => (
        <Shape key={key} shape={child} paint={paint} color={color} />
      ))}
    </Element>
  )
}

export function Icon({ name, size, color }: { name: IconName; size: number; color: string }) {
  const glyph: IconGlyph = glyphs[name]
  const paint: CommonPathProps = glyph.stroke
    ? {
        fill: "none",
        stroke: color,
        strokeWidth: 2,
        strokeLinecap: "round",
        strokeLinejoin: "round",
      }
    : { fill: color, fillRule: glyph.evenodd ? "evenodd" : undefined }
  return (
    <Svg width={size} height={size} viewBox={glyph.viewBox ?? "0 0 24 24"}>
      {glyph.paths?.map((d) => (
        <Path key={d} d={d} {...paint} />
      ))}
      {glyph.shapes?.map((shape, key) => (
        <Shape key={key} shape={shape} paint={paint} color={color} />
      ))}
    </Svg>
  )
}
