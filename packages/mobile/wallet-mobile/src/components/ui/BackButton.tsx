import React from "react"
import { TouchableOpacity, StyleSheet } from "react-native"
import Icon from "react-native-vector-icons/Feather"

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
      hitSlop={{ top: 16, bottom: 16, left: 16, right: 16 }}
    >
      {closeIcon ? (
        <Icon name="x" size={20} color="#efefef" />
      ) : (
        <Icon name="chevron-left" size={20} color="#efefef" />
      )}
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  backButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#3e415a",
    alignItems: "center",
    justifyContent: "center",
  },
  backIcon: {
    fontSize: 20,
    color: "#efefef",
  },
})
