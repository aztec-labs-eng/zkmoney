import React, { ReactNode } from "react"
import { View, Text, StyleSheet, TextStyle } from "react-native"

export interface DetailItem {
  label: string
  value: ReactNode
  valueStyle?: TextStyle
}

interface DetailsCardProps {
  items: DetailItem[]
}

const DetailsCard = ({ items }: DetailsCardProps) => {
  return (
    <View style={styles.detailsCard}>
      {items.map((item, index) => (
        <View
          key={index}
          style={[styles.detailRow, index === items.length - 1 && styles.lastRow]}
        >
          <Text style={styles.detailLabel}>{item.label}</Text>
          {typeof item.value === "string" ? (
            <Text style={[styles.detailValue, item.valueStyle]}>
              {item.value}
            </Text>
          ) : (
            <View style={styles.detailValueContainer}>{item.value}</View>
          )}
        </View>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  detailsCard: {
    backgroundColor: "#1c203d",
    borderRadius: 12,
    marginBottom: 16,
  },
  detailRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: "#111534",
    maxHeight: 65,
  },
  lastRow: {
    borderBottomWidth: 0,
  },
  detailLabel: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 16,
    color: "#9ca3af",
    lineHeight: 24,
  },
  detailValue: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 16,
    color: "#efefef",
    letterSpacing: -0.176,
    lineHeight: 24,
    textAlign: "right",
    maxWidth: "60%",
  },
  detailValueContainer: {
    maxWidth: "60%",
    alignItems: "flex-end",
  },
})

export default DetailsCard

