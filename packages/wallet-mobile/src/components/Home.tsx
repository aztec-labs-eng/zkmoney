import React from "react"
import { View, Text, StyleSheet, ScrollView, TouchableOpacity } from "react-native"

interface HomeProps {
  isDarkMode: boolean
}

export const Home: React.FC<HomeProps> = ({ isDarkMode }) => {
  return (
    <ScrollView
      style={[styles.container, isDarkMode && styles.containerDark]}
      showsVerticalScrollIndicator={false}
    >
      {/* Account Display Section */}
      <View style={[styles.section, isDarkMode && styles.sectionDark]}>
        <View style={styles.accountHeader}>
          <Text style={[styles.sectionTitle, isDarkMode && styles.titleDark]}>Account</Text>
          <TouchableOpacity style={[styles.createButton, isDarkMode && styles.createButtonDark]}>
            <Text style={styles.createButtonText}>+ Create Account</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.accountInfo}>
          <View style={styles.accountRow}>
            <Text style={[styles.label, isDarkMode && styles.labelDark]}>Status:</Text>
            <Text style={[styles.value, styles.statusValue]}>No Account</Text>
          </View>
          <View style={styles.accountRow}>
            <Text style={[styles.label, isDarkMode && styles.labelDark]}>Address:</Text>
            <Text style={[styles.value, isDarkMode && styles.valueDark]}>—</Text>
          </View>
          <View style={styles.accountRow}>
            <Text style={[styles.label, isDarkMode && styles.labelDark]}>Network:</Text>
            <Text style={[styles.value, isDarkMode && styles.valueDark]}>Local Development</Text>
          </View>
        </View>
      </View>

      {/* Balance Section */}
      <View style={[styles.section, isDarkMode && styles.sectionDark]}>
        <View style={styles.balanceHeader}>
          <Text style={[styles.sectionTitle, isDarkMode && styles.titleDark]}>Balances</Text>
          <TouchableOpacity
            style={[styles.addTokenButton, isDarkMode && styles.addTokenButtonDark]}
          >
            <Text style={styles.addTokenText}>+ Add Token</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.balanceContent}>
          <View style={styles.emptyState}>
            <Text style={[styles.emptyIcon]}>💰</Text>
            <Text style={[styles.emptyTitle, isDarkMode && styles.emptyTitleDark]}>
              No tokens yet
            </Text>
            <Text style={[styles.emptyDescription, isDarkMode && styles.emptyDescriptionDark]}>
              Create an account to start managing your tokens
            </Text>
          </View>
        </View>
      </View>

      {/* Quick Actions */}
      <View style={[styles.section, isDarkMode && styles.sectionDark]}>
        <Text style={[styles.sectionTitle, isDarkMode && styles.titleDark]}>Quick Actions</Text>

        <View style={styles.actionGrid}>
          <TouchableOpacity style={[styles.actionItem, isDarkMode && styles.actionItemDark]}>
            <Text style={styles.actionIcon}>📤</Text>
            <Text style={[styles.actionText, isDarkMode && styles.actionTextDark]}>Send</Text>
          </TouchableOpacity>

          <TouchableOpacity style={[styles.actionItem, isDarkMode && styles.actionItemDark]}>
            <Text style={styles.actionIcon}>📥</Text>
            <Text style={[styles.actionText, isDarkMode && styles.actionTextDark]}>Receive</Text>
          </TouchableOpacity>

          <TouchableOpacity style={[styles.actionItem, isDarkMode && styles.actionItemDark]}>
            <Text style={styles.actionIcon}>📧</Text>
            <Text style={[styles.actionText, isDarkMode && styles.actionTextDark]}>Email Pay</Text>
          </TouchableOpacity>

          <TouchableOpacity style={[styles.actionItem, isDarkMode && styles.actionItemDark]}>
            <Text style={styles.actionIcon}>🔄</Text>
            <Text style={[styles.actionText, isDarkMode && styles.actionTextDark]}>Bridge</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Recent Activity */}
      <View style={[styles.section, isDarkMode && styles.sectionDark]}>
        <Text style={[styles.sectionTitle, isDarkMode && styles.titleDark]}>Recent Activity</Text>

        <View style={styles.emptyState}>
          <Text style={styles.emptyIcon}>📝</Text>
          <Text style={[styles.emptyTitle, isDarkMode && styles.emptyTitleDark]}>
            No transactions yet
          </Text>
          <Text style={[styles.emptyDescription, isDarkMode && styles.emptyDescriptionDark]}>
            Your transaction history will appear here
          </Text>
        </View>
      </View>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#f9fafb",
  },
  containerDark: {
    backgroundColor: "#111827",
  },
  section: {
    backgroundColor: "#ffffff",
    margin: 16,
    padding: 20,
    borderRadius: 12,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
    elevation: 3,
  },
  sectionDark: {
    backgroundColor: "#1f2937",
  },
  sectionTitle: {
    fontSize: 20,
    fontWeight: "bold",
    color: "#1f2937",
    marginBottom: 16,
  },
  titleDark: {
    color: "#f9fafb",
  },
  accountHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 16,
  },
  createButton: {
    backgroundColor: "#8b5cf6",
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 8,
  },
  createButtonDark: {
    backgroundColor: "#7c3aed",
  },
  createButtonText: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "600",
  },
  accountInfo: {
    gap: 12,
  },
  accountRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  label: {
    fontSize: 16,
    color: "#6b7280",
    fontWeight: "500",
  },
  labelDark: {
    color: "#9ca3af",
  },
  value: {
    fontSize: 16,
    color: "#1f2937",
    fontWeight: "500",
  },
  valueDark: {
    color: "#f3f4f6",
  },
  statusValue: {
    color: "#ef4444",
  },
  balanceHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 16,
  },
  addTokenButton: {
    borderWidth: 1,
    borderColor: "#d1d5db",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
  },
  addTokenButtonDark: {
    borderColor: "#4b5563",
  },
  addTokenText: {
    color: "#6b7280",
    fontSize: 14,
    fontWeight: "500",
  },
  balanceContent: {
    minHeight: 120,
  },
  emptyState: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 32,
  },
  emptyIcon: {
    fontSize: 48,
    marginBottom: 12,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: "600",
    color: "#374151",
    marginBottom: 8,
  },
  emptyTitleDark: {
    color: "#d1d5db",
  },
  emptyDescription: {
    fontSize: 14,
    color: "#6b7280",
    textAlign: "center",
  },
  emptyDescriptionDark: {
    color: "#9ca3af",
  },
  actionGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    marginTop: 8,
  },
  actionItem: {
    flex: 1,
    minWidth: "45%",
    backgroundColor: "#f9fafb",
    padding: 16,
    borderRadius: 8,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#e5e7eb",
  },
  actionItemDark: {
    backgroundColor: "#374151",
    borderColor: "#4b5563",
  },
  actionIcon: {
    fontSize: 24,
    marginBottom: 8,
  },
  actionText: {
    fontSize: 14,
    fontWeight: "500",
    color: "#374151",
  },
  actionTextDark: {
    color: "#d1d5db",
  },
})
