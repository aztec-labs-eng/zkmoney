import { requireNativeView } from "expo"
import { useEffect, useState, type ComponentType, type RefObject } from "react"
import {
  findNodeHandle,
  type ScrollViewInstance,
  type StyleProp,
  type ViewStyle,
} from "react-native"

interface NativeProps {
  /** The React tag of the scroll view under the band. */
  scrollView: number | null
  soft: boolean
  pointerEvents: "none"
  style?: StyleProp<ViewStyle>
}

let Native: ComponentType<NativeProps> | undefined

/**
 * A band over the top edge of `scrollView` where UIKit draws its scroll edge effect, so the controls
 * floating over the band stay clear of the content that scrolls under it. With `soft`, the content
 * blurs and fades, with no fill and no line, and the band reads as the page. Otherwise UIKit takes
 * its automatic style, which the iOS 27 SDK resolves to the hard style: a band with a line along its
 * lower edge, as under a navigation bar. Before the page scrolls, it shows nothing. `style` places
 * the band. It draws nothing itself and takes no touches.
 *
 * The effect is iOS 26's (`UIScrollEdgeElementContainerInteraction`), so render this only there. The
 * native view exists on no other platform, and it loads on the first render.
 */
export function ScrollEdgeEffect({
  scrollView,
  soft = false,
  style,
}: {
  scrollView: RefObject<ScrollViewInstance | null>
  soft?: boolean
  style?: StyleProp<ViewStyle>
}) {
  const [tag, setTag] = useState<number | null>(null)
  useEffect(() => setTag(findNodeHandle(scrollView.current) ?? null), [scrollView])
  Native ??= requireNativeView<NativeProps>("ScrollEdgeEffect")
  return <Native scrollView={tag} soft={soft} pointerEvents="none" style={style} />
}
