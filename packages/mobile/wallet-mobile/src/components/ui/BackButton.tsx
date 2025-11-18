import React from "react"
import { TouchableOpacity, StyleSheet } from "react-native"
import { Feather } from "@expo/vector-icons"

interface BackButtonProps {
  onPress: () => void
  closeIcon?: boolean
}
export const BackButton = ({ onPress, closeIcon = false }: BackButtonProps) => {
  return (
    <TouchableOpacity
    style={styles.backButton}
    onPress={onPress}
    activeOpacity={0.7}
  >
    {closeIcon ? <Feather name="x" size={20} color="#efefef" /> : <Feather name="chevron-left" size={20} color="#efefef" />}
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  backButton: {
    width: 32,
    height: 32,
    borderRadius: 1332,
    backgroundColor: "#3e415a",
    alignItems: "center",
    justifyContent: "center",
  },
  backIcon: {
    fontSize: 20,
    color: "#efefef",
  },
})
