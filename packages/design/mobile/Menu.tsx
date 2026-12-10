import {
  Button,
  Host,
  Menu as SystemMenu,
  RNHostView,
  Text,
  Toggle,
  type ButtonProps,
} from "@expo/ui/swift-ui"
import { accessibilityLabel, glassEffect } from "@expo/ui/swift-ui/modifiers"
import type { ReactElement } from "react"
import { View } from "react-native"

export interface MenuAction {
  /**
   * The SF Symbol iOS shows beside a label without `detail`. Android's menu shows no icon, as its
   * own menus do.
   */
  icon?: NonNullable<ButtonProps["systemImage"]>
  label: string
  /** A second line under the label, such as a vault's yearly rate. */
  detail?: string
  /**
   * The action is one of the menu's choices, and `true` marks the current one: iOS checks it and
   * Android fills its row. Picking the current one again runs nothing.
   */
  selected?: boolean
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
 * does a tap outside it. Actions with `selected` make it a choice of one, as the vault picker's.
 */
export function Menu({ label, actions, children, glass }: MenuProps) {
  // The menu takes its touch natively, which a sheet's scroll view reads as a tap on nothing and
  // drops the keyboard for. This view takes the touch on React Native's side, so a menu over a
  // field leaves the keyboard up.
  return (
    <View onStartShouldSetResponder={() => true}>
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
          {actions.map((action, index) => {
            // Two texts make a title and its subtitle in a system menu.
            const lines = action.detail !== undefined && [
              <Text key="label">{action.label}</Text>,
              <Text key="detail">{action.detail}</Text>,
            ]
            return action.selected === undefined ? (
              <Button
                key={index}
                label={lines ? undefined : action.label}
                systemImage={action.icon}
                role={action.destructive ? "destructive" : undefined}
                onPress={action.onPress}
              >
                {lines || undefined}
              </Button>
            ) : (
              <Toggle
                key={index}
                label={lines ? undefined : action.label}
                systemImage={action.icon}
                isOn={action.selected}
                onIsOnChange={(on) => {
                  if (on) action.onPress()
                }}
              >
                {lines || undefined}
              </Toggle>
            )
          })}
        </SystemMenu>
      </Host>
    </View>
  )
}
