import React, { useState } from "react"
import {
  View,
  Text,
  StyleSheet,
  Modal,
  TouchableOpacity,
  Alert,
} from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import QRCode from "react-native-qrcode-svg"
import * as Clipboard from "expo-clipboard"
import { truncateMiddle } from "@/utils/helpers"
import { Copy } from "@/assets/images/me"
import { SlidingTab } from "@/components/ui"
import { BackButton } from "../ui/BackButton"

interface ReceiveModalProps {
  visible: boolean
  onClose: () => void
  address: string
}

export const ReceiveModal = ({ visible, onClose, address }: ReceiveModalProps) => {
  const [activeTab, setActiveTab] = useState(1) // 0 = send, 1 = receive

  const handleCopyAddress = async () => {
    await Clipboard.setStringAsync(address)
    Alert.alert("Copied!", "Address copied to clipboard")
  }

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <SafeAreaView style={styles.container}>
        {/* Header */}
        <View style={styles.header}>
          <BackButton onPress={onClose} />
          <Text style={styles.headerTitle}>Share Wallet Address</Text>
          <View style={styles.headerRight} />
        </View>

        {/* Content */}
        <View style={styles.content}>
          {/* QR Code */}
          <View style={styles.qrContainer}>
            <View style={styles.qrCodeWrapper}>
              <QRCode value={address} size={200} backgroundColor="white" />
            </View>
          </View>

          {/* Address */}
          <TouchableOpacity
            style={styles.addressContainer}
            onPress={handleCopyAddress}
            activeOpacity={0.7}
          >
            <Text style={styles.addressText}>{truncateMiddle(address, 20)}</Text>
            <View style={styles.copyIcon}>
              <Copy />
            </View>
          </TouchableOpacity>
        </View>

        {/* Bottom Section */}
        <View style={styles.bottomSection}>
          <View style={styles.textWrapper}>
            <Text style={styles.bottomTitle}>Your Obsidion Address</Text>
            <Text style={styles.bottomDescription}>
              Use this address to receive tokens
            </Text>
          </View>

          {/* Tab Selector */}
          <SlidingTab
            tabs={["Send", "Receive"]}
            activeTab={activeTab}
            onTabChange={setActiveTab}
          />
        </View>
      </SafeAreaView>
    </Modal>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#111534",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 16,
  },
  headerTitle: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 18,
    color: "#efefef",
    letterSpacing: 0.3,
    lineHeight: 24.3,
  },
  headerRight: {
    width: 32,
  },
  content: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 24,
    paddingHorizontal: 16,
  },
  qrContainer: {
    alignItems: "center",
    justifyContent: "center",
  },
  qrCodeWrapper: {
    backgroundColor: "white",
    padding: 12,
    borderRadius: 13,
    overflow: "hidden",
  },
  addressContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 0.5,
    borderColor: "#3d2d9a",
  },
  addressText: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 16,
    color: "#7962ff",
    letterSpacing: -0.176,
    lineHeight: 24,
  },
  copyIcon: {
    width: 16,
    height: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  copyIconText: {
    fontSize: 12,
  },
  bottomSection: {
    paddingHorizontal: 16,
    paddingBottom: 24,
    gap: 20,
  },
  textWrapper: {
    alignItems: "center",
    gap: 8,
  },
  bottomTitle: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 18,
    color: "#efefef",
    letterSpacing: 0.3,
    lineHeight: 24.3,
  },
  bottomDescription: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 14,
    color: "#9ca3af",
    letterSpacing: -0.154,
    lineHeight: 21,
    textAlign: "center",
  },
})

