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
  pointerEvents: "none"
  style?: StyleProp<ViewStyle>
}

let Native: ComponentType<NativeProps> | undefined

/**
 * A band over the top edge of `scrollView` where UIKit draws its scroll edge effect, in the soft
 * style: the content that scrolls under the band blurs and fades, with no fill and no line, so the
 * controls floating over the band stay clear of it and the band reads as the page. Before the page
 * scrolls, it shows nothing, as under a navigation bar. `style` places the band. It draws nothing
 * itself and takes no touches.
 *
 * The effect is iOS 26's (`UIScrollEdgeElementContainerInteraction`), so render this only there. The
 * native view exists on no other platform, and it loads on the first render.
 */
export function ScrollEdgeEffect({
  scrollView,
  style,
}: {
  scrollView: RefObject<ScrollViewInstance | null>
  style?: StyleProp<ViewStyle>
}) {
  const [tag, setTag] = useState<number | null>(null)
  useEffect(() => setTag(findNodeHandle(scrollView.current) ?? null), [scrollView])
  Native ??= requireNativeView<NativeProps>("ScrollEdgeEffect")
  return <Native scrollView={tag} pointerEvents="none" style={style} />
}
