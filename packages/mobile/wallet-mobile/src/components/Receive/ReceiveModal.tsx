import React from "react"
import {
  View,
  Text,
  StyleSheet,
  Modal,
  TouchableOpacity,
  Alert,
  Share,
} from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import * as Clipboard from "expo-clipboard"
import { truncateMiddle } from "@/utils/helpers"
import { Copy } from "@/assets/images/me"
import { BackButton } from "../ui/BackButton"
import { PrimaryButton } from "../ui"
import Icon from "react-native-vector-icons/Feather"

interface ReceiveModalProps {
  visible: boolean
  onClose: () => void
  address: string
}

export const ReceiveModal = ({ visible, onClose, address }: ReceiveModalProps) => {
  const insets = useSafeAreaInsets()

  const handleCopyAddress = async () => {
    await Clipboard.setStringAsync(address)
    Alert.alert("Copied!", "Address copied to clipboard")
  }

  const handleShare = async () => {
    try {
      await Share.share({ message: address })
    } catch {
      // user cancelled
    }
  }

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <View style={[styles.container, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        {/* Header */}
        <View style={styles.header}>
          <BackButton onPress={onClose} />
          <Text style={styles.headerTitle}>Receive</Text>
          <View style={styles.headerRight} />
        </View>

        {/* Content */}
        <View style={styles.content}>
          <View style={styles.addressSection}>
            <Text style={styles.label}>Your Wallet Address</Text>
            <Text style={styles.description}>
              Share this address to receive tokens on Aztec Testnet
            </Text>

            <TouchableOpacity
              style={styles.addressContainer}
              onPress={handleCopyAddress}
              activeOpacity={0.7}
            >
              <Text style={styles.addressText}>{truncateMiddle(address, 24)}</Text>
              <View style={styles.copyIcon}>
                <Copy />
              </View>
            </TouchableOpacity>

            <Text style={styles.fullAddress} selectable>
              {address}
            </Text>
          </View>
        </View>

        {/* Bottom Buttons */}
        <View style={styles.bottomSection}>
          <PrimaryButton text="Copy Address" primary={true} onPress={handleCopyAddress} />
          <PrimaryButton
            text="Share"
            primary={false}
            onPress={handleShare}
            icon={<Icon name="share" size={18} color="#efefef" />}
            iconPosition="right"
          />
        </View>
      </View>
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
    paddingTop: 8,
    paddingBottom: 16,
    zIndex: 10,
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
    width: 40,
  },
  content: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
  },
  addressSection: {
    alignItems: "center",
    gap: 16,
    width: "100%",
  },
  label: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 20,
    color: "#efefef",
    letterSpacing: 0.3,
  },
  description: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 14,
    color: "#9ca3af",
    textAlign: "center",
    lineHeight: 21,
  },
  addressContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 0.5,
    borderColor: "#3d2d9a",
    backgroundColor: "#1c203d",
    marginTop: 8,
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
  fullAddress: {
    fontFamily: "Inter",
    fontWeight: "400",
    fontSize: 12,
    color: "#6b7280",
    textAlign: "center",
    lineHeight: 18,
    paddingHorizontal: 8,
  },
  bottomSection: {
    paddingHorizontal: 16,
    paddingBottom: 24,
    gap: 12,
  },
})
