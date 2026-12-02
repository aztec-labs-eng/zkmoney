import { Button, Host, Menu as SystemMenu, RNHostView, type ButtonProps } from "@expo/ui/swift-ui"
import { accessibilityLabel, glassEffect } from "@expo/ui/swift-ui/modifiers"
import type { ReactElement } from "react"
import { View } from "react-native"

export interface MenuAction {
  /** The SF Symbol iOS shows beside the label. Android's menu shows the label alone, as its own menus do. */
  icon: NonNullable<ButtonProps["systemImage"]>
  label: string
  /** Drawn in the system's destructive red, as Log out is. */
  destructive?: boolean
  onPress(): void
}

export interface MenuProps {
  /** What VoiceOver and TalkBack call the button that opens the menu. */
  label: string
  /** In order, each named by its label. */
  actions: readonly MenuAction[]
  /** The button's face, which takes no press of its own, such as an `Avatar` without `onPress`. */
  children: ReactElement
  /**
   * From iOS 26 the button is a circle of Liquid Glass that answers the touch, and `children` show through it, so
   * give them no fill of their own there, as `Avatar`'s `glass` does. Earlier iOS and Android draw no glass.
   */
  glass?: boolean
}

/**
 * The system's own menu, which a tap on `children` opens next to it: a UIMenu on iOS, which grows
 * out of its button, and Material's dropdown menu on Android. Picking an action closes it, and so
 * does a tap outside it.
 */
export function Menu({ label, actions, children, glass }: MenuProps) {
  return (
    <Host matchContents ignoreSafeArea="all">
      <SystemMenu
        label={
          <RNHostView matchContents>
            <View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              {children}
            </View>
          </RNHostView>
        }
        modifiers={[
          accessibilityLabel(label),
          ...(glass
            ? [glassEffect({ glass: { variant: "regular", interactive: true }, shape: "circle" })]
            : []),
        ]}
      >
        {actions.map((action) => (
          <Button
            key={action.label}
            label={action.label}
            systemImage={action.icon}
            role={action.destructive ? "destructive" : undefined}
            onPress={action.onPress}
          />
        ))}
      </SystemMenu>
    </Host>
  )
}
