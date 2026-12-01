import { Button, Host, RNHostView } from "@expo/ui/swift-ui"
import { accessibilityLabel, disabled as disable, glassEffect } from "@expo/ui/swift-ui/modifiers"
import type { ReactElement } from "react"
import { Platform, View } from "react-native"

/** iOS draws Liquid Glass from iOS 26. */
export const liquidGlass =
  Platform.OS === "ios" && Number.parseInt(String(Platform.Version), 10) >= 26

/** Liquid Glass that answers the touch: a circle, or a rounded square with `cornerRadius`. */
export function liquidGlassEffect(cornerRadius?: number) {
  const glass = { variant: "regular", interactive: true } as const
  return glassEffect(
    cornerRadius === undefined
      ? { glass, shape: "circle" }
      : { glass, shape: "roundedRectangle", cornerRadius },
  )
}

export interface GlassButtonProps {
  /** What VoiceOver calls the button. */
  label: string
  disabled?: boolean
  /** Without it, the glass is a circle. */
  cornerRadius?: number
  onPress?(): void
  /** The face that shows through the glass, which takes no press and no focus of its own. */
  children: ReactElement
}

/** A system button of Liquid Glass around `children`. Draw one only where `liquidGlass` holds. */
export function GlassButton({
  label,
  disabled,
  cornerRadius,
  onPress,
  children,
}: GlassButtonProps) {
  return (
    <Host matchContents ignoreSafeArea="all">
      <Button
        onPress={onPress}
        modifiers={[
          accessibilityLabel(label),
          disable(!!disabled),
          liquidGlassEffect(cornerRadius),
        ]}
      >
        <RNHostView matchContents>
          <View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            {children}
          </View>
        </RNHostView>
      </Button>
    </Host>
  )
}
