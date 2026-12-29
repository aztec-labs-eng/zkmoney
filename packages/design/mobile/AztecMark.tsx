import { View } from "react-native"
import { SvgXml } from "react-native-svg"
import { aztecSymbol } from "../core/src/logos"
import { themedStyles } from "./theme"
import { radius, size } from "./tokens"

/** Aztec's symbol in its brand gradient, on a disc of the brand's ink. */
export function AztecMark({ size: side = size.stackMark }: { size?: number }) {
  const styles = useStyles()
  return (
    <View style={[styles.disc, { width: side, height: side }]}>
      <SvgXml xml={aztecSymbol} width={side / 2} height={side / 2} />
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  disc: {
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.full,
    backgroundColor: color.aztecMark,
  },
}))
