import type { ReactNode } from "react"
import { ScrollView, StyleSheet, View } from "react-native"
import { radius, size, space } from "./tokens"
import { themedStyles } from "./theme"

export interface ViewfinderProps {
  /** What the square shows, such as the camera. Give it `StyleSheet.absoluteFill`. */
  children?: ReactNode
  /** The four corners a code lines up in, while the camera scans. */
  corners?: boolean
  /** What covers the square on a plain tile, such as why the camera is off. */
  cover?: ReactNode
}

/** The square a scanner's camera shows in, with the corners a code lines up in, or what covers it. */
export function Viewfinder({ children, corners, cover }: ViewfinderProps) {
  const styles = useStyles()
  return (
    <View style={styles.square}>
      {children}
      {corners && (
        <View style={styles.frame} pointerEvents="none">
          <View style={[styles.corner, styles.topLeft]} />
          <View style={[styles.corner, styles.topRight]} />
          <View style={[styles.corner, styles.bottomLeft]} />
          <View style={[styles.corner, styles.bottomRight]} />
        </View>
      )}
      {cover && (
        <ScrollView
          style={styles.cover}
          contentContainerStyle={styles.coverContent}
          alwaysBounceVertical={false}
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
        >
          {cover}
        </ScrollView>
      )}
    </View>
  )
}

const STROKE = 3

const useStyles = themedStyles(({ color }) => ({
  square: {
    width: "100%",
    aspectRatio: 1,
    borderRadius: radius[24],
    overflow: "hidden",
    backgroundColor: color.brandTile,
  },
  frame: { ...StyleSheet.absoluteFill, margin: space[40] },
  corner: {
    position: "absolute",
    width: size.viewfinderCorner,
    height: size.viewfinderCorner,
    borderColor: color.white,
  },
  topLeft: {
    top: 0,
    left: 0,
    borderTopWidth: STROKE,
    borderLeftWidth: STROKE,
    borderTopLeftRadius: radius[12],
  },
  topRight: {
    top: 0,
    right: 0,
    borderTopWidth: STROKE,
    borderRightWidth: STROKE,
    borderTopRightRadius: radius[12],
  },
  bottomLeft: {
    bottom: 0,
    left: 0,
    borderBottomWidth: STROKE,
    borderLeftWidth: STROKE,
    borderBottomLeftRadius: radius[12],
  },
  bottomRight: {
    bottom: 0,
    right: 0,
    borderBottomWidth: STROKE,
    borderRightWidth: STROKE,
    borderBottomRightRadius: radius[12],
  },
  cover: { ...StyleSheet.absoluteFill, backgroundColor: color.tile },
  coverContent: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: space[16],
    padding: space[24],
  },
}))
