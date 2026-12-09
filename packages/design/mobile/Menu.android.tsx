import {
  Box,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuPopup,
  Host,
  RNHostView,
  Text,
  useMaterialColors,
} from "@expo/ui/jetpack-compose"
import { useState } from "react"
import { Pressable, View } from "react-native"
import type { MenuProps } from "./Menu"
import { pressable } from "./pressable"

/**
 * The menu on Android: Material's dropdown menu under its button. Back and a tap outside close it.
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
            {actions.map((action, index) => (
              <DropdownMenuItem
                key={action.label}
                shape={{ index, count: actions.length }}
                elementColors={action.destructive ? { textColor: error } : undefined}
                onClick={() => {
                  setOpen(false)
                  action.onPress()
                }}
              >
                <DropdownMenuItem.Text>
                  <Text>{action.label}</Text>
                </DropdownMenuItem.Text>
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuPopup>
      </Box>
    </Host>
  )
}
