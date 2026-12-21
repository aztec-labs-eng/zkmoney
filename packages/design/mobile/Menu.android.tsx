import {
  Box,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuPopup,
  Host,
  RNHostView,
  SelectableDropdownMenuItem,
  Text,
  useMaterialColors,
} from "@expo/ui/jetpack-compose"
import { useState } from "react"
import { Pressable, View } from "react-native"
import type { MenuProps } from "./Menu"
import { pressable } from "./pressable"

/**
 * The menu on Android: Material's dropdown menu under its button. Back and a tap outside close it.
 * A choice's current action has Material's selected row.
 */
export function Menu({ label, actions, children }: MenuProps) {
  const { error } = useMaterialColors()
  const [open, setOpen] = useState(false)
  return (
    <Host matchContents>
      <Box>
        <RNHostView matchContents>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={label}
            onPress={() => setOpen(true)}
            style={({ pressed }) => pressed && pressable.pressed}
          >
            <View pointerEvents="none" importantForAccessibility="no-hide-descendants">
              {children}
            </View>
          </Pressable>
        </RNHostView>
        <DropdownMenuPopup
          expanded={open}
          onDismissRequest={() => setOpen(false)}
          // A clipped popup loses the status bar's offset and drifts off its button.
          properties={{ clippingEnabled: false }}
        >
          <DropdownMenuGroup>
            {actions.map((action, index) => {
              const shape = { index, count: actions.length }
              const onClick = () => {
                setOpen(false)
                if (!action.selected) action.onPress()
              }
              return action.selected === undefined ? (
                <DropdownMenuItem
                  key={index}
                  shape={shape}
                  elementColors={action.destructive ? { textColor: error } : undefined}
                  onClick={onClick}
                >
                  <DropdownMenuItem.Text>
                    <Text>{action.label}</Text>
                  </DropdownMenuItem.Text>
                  {action.detail !== undefined && (
                    <DropdownMenuItem.SupportingText>
                      <Text>{action.detail}</Text>
                    </DropdownMenuItem.SupportingText>
                  )}
                </DropdownMenuItem>
              ) : (
                <SelectableDropdownMenuItem
                  key={index}
                  shapes={shape}
                  selected={action.selected}
                  onClick={onClick}
                >
                  <SelectableDropdownMenuItem.Text>
                    <Text>{action.label}</Text>
                  </SelectableDropdownMenuItem.Text>
                  {action.detail !== undefined && (
                    <SelectableDropdownMenuItem.SupportingText>
                      <Text>{action.detail}</Text>
                    </SelectableDropdownMenuItem.SupportingText>
                  )}
                </SelectableDropdownMenuItem>
              )
            })}
          </DropdownMenuGroup>
        </DropdownMenuPopup>
      </Box>
    </Host>
  )
}
