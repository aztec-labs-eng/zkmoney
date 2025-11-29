import React from "react"
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ViewStyle,
} from "react-native"
import { truncateMiddle } from "@/utils/helpers"

interface AddressDisplayProps {
  label?: string
  name?: string
  address: string
  onEdit?: () => void
  editLabel?: string
  editIcon?: React.ReactNode
  containerStyle?: ViewStyle
}

export const AddressDisplay = ({
  label = "To:",
  name,
  address,
  onEdit,
  editLabel = "Edit",
  editIcon,
  containerStyle,
}: AddressDisplayProps) => {
  return (
    <View style={[styles.container, containerStyle]}>
      <View style={styles.infoWrapper}>
        <Text style={styles.label}>{label}</Text>
        <View style={styles.textWrapper}>
          {name ? <Text style={styles.name}>{name} </Text> : null}
          <Text style={styles.addressText}>({truncateMiddle(address, 20)})</Text>
        </View>
      </View>
      {onEdit ? (
        <TouchableOpacity
          style={styles.editButton}
          onPress={onEdit}
          activeOpacity={0.7}
        >
          <Text style={styles.editLabel}>{editLabel}</Text>
          {editIcon}
        </TouchableOpacity>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    borderWidth: 1,
    borderColor: "#1c203d",
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  infoWrapper: {
    flexDirection: "row",
    alignItems: "baseline",
    flex: 1,
    gap: 8,
  },
  label: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 16,
    color: "#9CA3AF",
    letterSpacing: -0.176,
    lineHeight: 24,
  },
  textWrapper: {
    flexDirection: "row",
    alignItems: "baseline",
    flexWrap: "wrap",
  },
  name: {
    fontFamily: "Inter",
    fontWeight: "700",
    fontSize: 16,
    color: "#EFEFEF",
  },
  addressText: {
    fontFamily: "Inter",
    fontWeight: "400",
    fontSize: 16,
    color: "#EFEFEF",
  },
  editButton: {
    backgroundColor: "#1c203d",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  editLabel: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 14,
    color: "#EFEFEF",
    letterSpacing: -0.154,
    lineHeight: 21,
  },
})
