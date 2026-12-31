import type { ComponentType } from "react"
import Svg, { Circle, G, Path, Rect, type CommonPathProps } from "react-native-svg"
import { icons, phoneIcons, redesignIcons, type IconGlyph, type IconShape } from "../core/src/icons"

/**
 * The glyphs the app draws, by the names its screens use: the redesign's, where its artboards draw one, then the web
 * wallet's phone set and the design system's `Icon` glyphs. All are `@obsidion/design-core`'s.
 */
const glyphs = {
  "arrow-down": redesignIcons["arrow-down"],
  "arrow-down-left": redesignIcons["arrow-down-left"],
  "arrow-up-right": redesignIcons["arrow-up-right"],
  "arrow-line-right": redesignIcons["arrow-line-right"],
  "arrow-down-left-bold": redesignIcons["arrow-down-left-bold"],
  "arrow-up-right-bold": redesignIcons["arrow-up-right-bold"],
  "arrow-up": icons["arrow-up"],
  "chevron-right": redesignIcons["caret-right"],
  "chevron-left": redesignIcons["caret-left"],
  "chevron-down": icons["chevron-down"],
  "chevron-up": icons["chevron-up"],
  "close": redesignIcons.x,
  "x-bold": redesignIcons["x-bold"],
  "circle-notch": redesignIcons["circle-notch-bold"],
  "logout": redesignIcons["sign-out"],
  "home": redesignIcons.house,
  "grid": redesignIcons["dots-nine"],
  "search-field": redesignIcons["magnifying-glass"],
  "share-forward": redesignIcons["share-network"],
  "qr-code": redesignIcons["qr-code"],
  "copy": redesignIcons.copy,
  "link": redesignIcons.link,
  "history-clock": redesignIcons["clock-counter-clockwise"],
  "wallet": redesignIcons.wallet,
  "bank": icons.bank,
  "buildings": icons.buildings,
  "gold-bars": icons["gold-bars"],
  "chart-line-up": redesignIcons["chart-line-up"],
  "coins": redesignIcons.coins,
  "shield-check": redesignIcons["shield-check"],
  "eye": phoneIcons.eye,
  "settings": phoneIcons.settings,
  "eye-off": icons["eye-off"],
  "person": redesignIcons.user,
  "users": redesignIcons.users,
  "check": redesignIcons["check-bold"],
  "clock": icons.clock,
  "clock-outline": icons["clock-outline"],
  "clock-line": redesignIcons.clock,
  "arrow-down-circle": icons["arrow-down-circle"],
  "arrow-circle-up": redesignIcons["arrow-circle-up"],
  "arrows-down-up": redesignIcons["arrows-down-up"],
  "equalizer-line": redesignIcons["equalizer-line"],
  "at": icons.at,
  "plus": icons.plus,
  "minus": icons.minus,
  "plus-bold": redesignIcons["plus-bold"],
  "plus-line": redesignIcons.plus,
  "download": icons.download,
  "share-box": icons["share-box"],
  "reply": icons.reply,
  "forward": icons.forward,
  "reply-slash": icons["reply-slash"],
  "double-check": icons["double-check"],
  "pencil": icons.pencil,
  "more": icons.ellipsis,
  "chat-bubble": icons["chat-bubble"],
  "trash": icons.trash,
  "user-follow": icons["user-follow"],
  "user-unfollow": icons["user-unfollow"],
  "alert": icons["alert-triangle"],
  "alert-line": redesignIcons.warning,
  "alert-circle": redesignIcons["warning-circle"],
  "info": icons["info-circle"],
  "info-outline": redesignIcons.info,
  "key": icons.key,
  "key-line": redesignIcons.key,
  "lock-key": redesignIcons["lock-key"],
  "fingerprint": icons.fingerprint,
  "hourglass": icons.hourglass,
  "hourglass-line": redesignIcons.hourglass,
  "scan": icons.scan,
  "bell": phoneIcons.bell,
  "moon": icons.moon,
  "trend-up": redesignIcons["trend-up"],
  "arrow-clockwise": redesignIcons["arrow-clockwise"],
  "wifi-slash": redesignIcons["wifi-slash"],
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
