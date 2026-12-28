import type { ReactNode } from "react"
import { Image, Text, View } from "react-native"
import { Avatar } from "./Avatar"
import { Icon, type IconName } from "./Icon"
import { radius, type } from "./tokens"
import { themedStyles, usePalette } from "./theme"

/** The web tile's side, which the art below is laid out on. */
const SIDE = 44

/** A tone and its glyph on the tile's corner, as a screen that blocks the app says why. */
export interface TileBadge {
  tone: "warn" | "bad" | "pending"
  icon: IconName
}

/**
 * The app's tile: "zk." over "money" on the glow, as the web wallet draws it, at `size` points.
 * With `account`, that @tag's initial on a disc at its foot's corner, ringed in the page's color.
 * With `badge`, its glyph on a disc of its tone's tint in the same place.
 */
export function BrandTile({
  size = SIDE,
  account,
  badge,
}: {
  size?: number
  account?: string
  badge?: TileBadge
}) {
  const styles = useStyles()
  const offset = (size - SIDE) / 2
  return (
    <View style={{ width: size, height: size }}>
      <View
        style={[styles.tile, { left: offset, top: offset, transform: [{ scale: size / SIDE }] }]}
      >
        <Image source={require("./assets/app-icon-glow.webp")} style={styles.art} />
        <Text allowFontScaling={false} style={[styles.text, { top: 13 }]}>
          zk.
        </Text>
        <Text allowFontScaling={false} style={[styles.text, { top: 21 }]}>
          money
        </Text>
      </View>
      {account ? (
        <Badge tile={size}>{(disc) => <Avatar name={account} size={disc} />}</Badge>
      ) : (
        badge && <Badge tile={size}>{(disc) => <ToneDisc {...badge} size={disc} />}</Badge>
      )}
    </View>
  )
}

/**
 * The disc on the tile: 44 points with a 4-point ring on the 120-point tile, its center 110 points
 * in from the tile's top left, so it overhangs the corner by 16, as Paper draws it.
 */
function Badge({ tile, children }: { tile: number; children(disc: number): ReactNode }) {
  const styles = useStyles()
  const disc = (tile * 44) / 120
  const ring = tile / 30
  const side = disc + ring * 2
  return (
    <View
      style={[
        styles.ring,
        { left: tile * 0.7, top: tile * 0.7, width: side, height: side, padding: ring },
      ]}
    >
      {children(disc)}
    </View>
  )
}

/** A tone's tint with its glyph in the tone's ink, half the disc's size. */
function ToneDisc({ tone, icon, size }: TileBadge & { size: number }) {
  const styles = useStyles()
  const { callout, tone: tones } = usePalette()
  const tint =
    tone === "pending" ? { fill: tones.pending.fill, ink: tones.pending.glyph } : callout[tone]
  return (
    <View style={[styles.disc, { width: size, height: size, backgroundColor: tint.fill }]}>
      <Icon name={icon} size={size / 2} color={tint.ink} />
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  tile: {
    position: "absolute",
    width: SIDE,
    height: SIDE,
    borderRadius: radius[8],
    overflow: "hidden",
    backgroundColor: color.brandTile,
  },
  art: { position: "absolute", left: -16, top: 26, width: 73, height: 34 },
  text: {
    position: "absolute",
    left: 6,
    fontFamily: type.wordmark.fontFamily,
    fontSize: 10.5,
    lineHeight: 10,
    letterSpacing: -0.25,
    color: color.brandText,
  },
  ring: { position: "absolute", borderRadius: radius.full, backgroundColor: color.canvas },
  disc: { borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
}))
