import { Image, StyleSheet, useWindowDimensions, View } from "react-native"

/** The shell's glow: shell.css's `.ww-shell__glow`, a 1280-point field cropped centered. */
const SHELL_GLOW = {
  width: 1280,
  height: 749,
  art: { left: -506, top: 71.4, width: 2374, height: 1322.6 },
}

/** The landing's field: `.ww-invite__gradient--landing`, placed as shares of the screen. */
const LANDING_GLOW = { left: -0.395, top: 0.186, width: 1.855, height: 1.59 }

/** The background glow of the shell's pages, or of the landing and sign-in. */
export function Backdrop({ kind }: { kind: "shell" | "landing" }) {
  const { width, height } = useWindowDimensions()
  if (kind === "landing") {
    return (
      <Image
        source={require("../../assets/landing-glow.webp")}
        resizeMode="stretch"
        style={{
          position: "absolute",
          opacity: 0.5,
          left: width * LANDING_GLOW.left,
          top: height * LANDING_GLOW.top,
          width: width * LANDING_GLOW.width,
          height: height * LANDING_GLOW.height,
        }}
      />
    )
  }
  return (
    <View
      pointerEvents="none"
      style={[
        styles.glow,
        {
          left: (width - SHELL_GLOW.width) / 2,
          width: SHELL_GLOW.width,
          height: SHELL_GLOW.height,
        },
      ]}
    >
      <Image
        source={require("../../assets/glow.webp")}
        resizeMode="stretch"
        style={[styles.glowArt, SHELL_GLOW.art]}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  glow: {
    position: "absolute",
    top: 0,
    overflow: "hidden",
    opacity: 0.5,
    transform: [{ scaleY: -1 }],
  },
  glowArt: { position: "absolute" },
})
