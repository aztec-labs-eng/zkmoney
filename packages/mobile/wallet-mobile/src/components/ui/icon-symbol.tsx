// Fallback for using MaterialIcons on Android and web.

import Icon from "react-native-vector-icons/MaterialIcons"
import { OpaqueColorValue, type StyleProp, type TextStyle } from "react-native"

// Define types locally (expo-symbols not needed for Material Icons fallback)
type SymbolWeight =
  | "thin"
  | "light"
  | "regular"
  | "medium"
  | "semibold"
  | "bold"
  | "heavy"
  | "black"
type SymbolViewProps = { name: string }

type IconMapping = Record<SymbolViewProps["name"], string>
type IconSymbolName = keyof typeof MAPPING

/**
 * Add your SF Symbols to Material Icons mappings here.
 * - see Material Icons in the [Icons Directory](https://icons.expo.fyi).
 * - see SF Symbols in the [SF Symbols](https://developer.apple.com/sf-symbols/) app.
 */
const MAPPING = {
  "house.fill": "home",
  "paperplane.fill": "send",
  "person.fill": "person",
  "clock.fill": "schedule",
  "chevron.left.forwardslash.chevron.right": "code",
  "chevron.right": "chevron-right",
} as IconMapping

/**
 * An icon component that uses native SF Symbols on iOS, and Material Icons on Android and web.
 * This ensures a consistent look across platforms, and optimal resource usage.
 * Icon `name`s are based on SF Symbols and require manual mapping to Material Icons.
 */
export function IconSymbol({
  name,
  size = 24,
  color,
  style,
}: {
  name: IconSymbolName
  size?: number
  color: string | OpaqueColorValue
  style?: StyleProp<TextStyle>
  weight?: SymbolWeight
}) {
  return <Icon color={color} size={size} name={MAPPING[name]} style={style as any} />
}
