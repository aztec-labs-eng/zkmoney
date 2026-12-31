import { StyleSheet } from "react-native"
import { opacity } from "./tokens"

/** For any control that dims while pressed. */
export const pressable = StyleSheet.create({ pressed: { opacity: opacity.pressed } })
