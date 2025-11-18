import { StyleSheet, Text, View } from "react-native"
import { BackButton } from "../ui/BackButton"

interface SendFlowHeaderProps {
  onClose: () => void
  onBack?: () => void
  title: string
  backButton?: boolean
  closeButton?: boolean
}

export const SendFlowHeader = ({ onClose, onBack, title, backButton = true, closeButton = true}: SendFlowHeaderProps) => {
  return (
    <>
      {/* Header */}
      <View style={styles.header}>
        {backButton && onBack ? (
          <BackButton onPress={onBack} />
        ) : (
          <View style={styles.placeholder} />
        )}
        <Text style={styles.title}>{title}</Text>
        {closeButton && onClose ? (
          <BackButton onPress={onClose} closeIcon={true} />
        ) : (
          <View style={styles.placeholder} />
        )}
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 16,
    height: 70,
  },
  placeholder: {
    width: 40,
    height: 40,
  },
  title: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 20,
    color: "#efefef",
    lineHeight: 20,
  },
})
