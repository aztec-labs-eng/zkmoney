import React, { useCallback, useEffect, useState } from "react"
import { View, Text, StyleSheet, Alert, TouchableOpacity, ScrollView } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { useSponsorZk } from "../../src/contexts/SponsorZkContext"
import { AppAttestStorage } from "../../src/backend/AppAttestStorage"
import {
  getAppAttestCircuitManifest,
  getAppAttestVkBase64,
} from "../../src/backend/appAttestCircuit"

export default function SettingsScreen() {
  const insets = useSafeAreaInsets()
  const { state, isEnrolling, enroll, reset } = useSponsorZk()
  const [proofFieldCount, setProofFieldCount] = useState<number | null>(null)

  const refreshStatus = useCallback(async () => {
    const fields = await AppAttestStorage.get().getCachedProofFields()
    setProofFieldCount(fields ? fields.length : null)
  }, [])

  useEffect(() => {
    refreshStatus()
  }, [state, refreshStatus])

  const handleClear = useCallback(() => {
    Alert.alert(
      "Clear Enrollment",
      "This will delete the cached proof and enrollment data. You will need to re-enroll (~12s) to use ZK sponsored transactions.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear",
          style: "destructive",
          onPress: async () => {
            await AppAttestStorage.get().clearAll()
            await reset()
            await refreshStatus()
          },
        },
      ],
    )
  }, [refreshStatus, reset])

  const handleEnroll = useCallback(() => {
    const manifest = getAppAttestCircuitManifest()
    const vk = getAppAttestVkBase64()
    enroll(manifest, vk)
  }, [enroll])

  const enrolled = state === "enrolled"
  const hasProof = proofFieldCount !== null && proofFieldCount > 0

  return (
    <View style={[styles.container, { paddingTop: insets.top + 16 }]}>
      <Text style={styles.title}>Settings</Text>

      <ScrollView style={styles.content} contentContainerStyle={styles.contentInner}>
        <Text style={styles.sectionTitle}>App Attest / ZK Sponsor</Text>

        <View style={styles.card}>
          <StatusRow
            label="Enrollment"
            value={enrolled ? "Enrolled" : isEnrolling ? "Enrolling..." : "Not enrolled"}
            color={enrolled ? "#34d399" : isEnrolling ? "#fbbf24" : "#9ca3af"}
          />
          <View style={styles.divider} />
          <StatusRow
            label="Cached Proof"
            value={hasProof ? `Cached (${proofFieldCount} fields)` : "Not cached"}
            color={hasProof ? "#34d399" : "#9ca3af"}
          />
          <View style={styles.divider} />
          <StatusRow label="State" value={state} color="#9ca3af" />
        </View>

        <View style={styles.buttonGroup}>
          <TouchableOpacity
            style={[styles.button, styles.dangerButton]}
            onPress={handleClear}
            disabled={isEnrolling}
          >
            <Text style={styles.dangerButtonText}>Clear Enrollment & Proof</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.button,
              styles.primaryButton,
              (enrolled || isEnrolling) && styles.disabledButton,
            ]}
            onPress={handleEnroll}
            disabled={enrolled || isEnrolling}
          >
            <Text
              style={[styles.primaryButtonText, (enrolled || isEnrolling) && styles.disabledText]}
            >
              {isEnrolling ? "Enrolling..." : enrolled ? "Already Enrolled" : "Enroll"}
            </Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </View>
  )
}

function StatusRow({ label, value, color }: { label: string; value: string; color: string }) {
  return (
    <View style={styles.statusRow}>
      <Text style={styles.statusLabel}>{label}</Text>
      <View style={styles.statusValueRow}>
        <View style={[styles.statusDot, { backgroundColor: color }]} />
        <Text style={[styles.statusValue, { color }]}>{value}</Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#111534",
  },
  title: {
    fontSize: 20,
    fontWeight: "600",
    color: "#efefef",
    paddingHorizontal: 20,
    marginBottom: 24,
  },
  content: {
    flex: 1,
  },
  contentInner: {
    paddingHorizontal: 20,
    paddingBottom: 120,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: "500",
    color: "#9ca3af",
    marginBottom: 12,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  card: {
    backgroundColor: "#1c203d",
    borderRadius: 16,
    padding: 16,
    marginBottom: 24,
  },
  divider: {
    height: 1,
    backgroundColor: "#3e415a",
    marginVertical: 12,
  },
  statusRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  statusLabel: {
    fontSize: 15,
    fontWeight: "500",
    color: "#efefef",
  },
  statusValueRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  statusValue: {
    fontSize: 14,
    fontWeight: "500",
  },
  buttonGroup: {
    gap: 12,
  },
  button: {
    borderRadius: 12,
    paddingVertical: 16,
    alignItems: "center",
  },
  dangerButton: {
    backgroundColor: "#2d1b1b",
    borderWidth: 1,
    borderColor: "#7f1d1d",
  },
  dangerButtonText: {
    color: "#ef4444",
    fontSize: 16,
    fontWeight: "600",
  },
  primaryButton: {
    backgroundColor: "#7962ff",
  },
  primaryButtonText: {
    color: "#efefef",
    fontSize: 16,
    fontWeight: "600",
  },
  disabledButton: {
    backgroundColor: "#3e415a",
  },
  disabledText: {
    color: "#6b7280",
  },
})
