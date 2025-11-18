import React, { useState, useEffect } from "react"
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
} from "react-native"
import * as Clipboard from "expo-clipboard"
import { Copy, QRCode, Edit } from "@/assets/images/me"
import { Delete } from "@/assets/images/me/Delete"

interface AddressInputProps {
  onChange: (address: string, isValid: boolean) => void
  onScan?: () => void
  placeholder?: string
  label?: string
  validateAddress?: (address: string) => boolean
  value?: string
  pasteButtonText?: boolean
  showEditButton?: boolean
  onEdit?: () => void
}

// TODO: If complete we need to truncate the address to 20 characters

export const AddressInput = ({
  onChange,
  onScan,
  placeholder = "Wallet Address",
  label = "",
  validateAddress,
  value: externalValue,
  pasteButtonText = true,
  showEditButton = false,
  onEdit,
}: AddressInputProps) => {
  const [address, setAddress] = useState("")

  // TODO: change the clear to delete, match the figma

  // Sync with external value if provided (controlled mode)
  useEffect(() => {
    if (externalValue !== undefined) {
      setAddress(externalValue)
    }
  }, [externalValue])

  // Default Ethereum address validation
  const defaultValidation = (addr: string) => {
    const ethAddressRegex = /^0x[a-fA-F0-9]{40}$/
    return ethAddressRegex.test(addr)
  }

  const validate = validateAddress || defaultValidation

  const handleAddressChange = (text: string) => {
    setAddress(text)
    const isValid = validate(text)
    onChange(text, isValid)
  }

  const handlePaste = async () => {
    const text = await Clipboard.getStringAsync()
    handleAddressChange(text)
  }

  const handleClear = () => {
    setAddress("")
    onChange("", false)
  }

  const handleScan = () => {
    if (onScan) {
      onScan()
    } else {
      console.log("Scan QR")
      // TODO: Implement QR code scanning
    }
  }

  return (
    <View style={styles.addressInputContainer}>
      <View style={styles.inputWrapper}>
        <Text style={styles.inputLabel}>{label}</Text>
          <TextInput
            style={styles.input}
            placeholder={placeholder}
            placeholderTextColor="#9ca3af"
            value={address}
            onChangeText={handleAddressChange}
            autoCapitalize="none"
            autoCorrect={false}
          />
      </View>
      {showEditButton && onEdit ? (
        <View style={styles.actionsWrapper}>
          <TouchableOpacity
            style={styles.editButton}
            onPress={onEdit}
            activeOpacity={0.7}
          >
            <Text style={styles.editButtonText}>Edit</Text>
            <Edit />
          </TouchableOpacity>
        </View>
      ) : pasteButtonText ? (
        <View style={styles.actionsWrapper}>
          {address ? (
            <TouchableOpacity
              style={styles.clearButton}
              onPress={handleClear}
              activeOpacity={0.7}
            >
              <Text style={styles.clearButtonText}>Delete</Text>
              <Delete />
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              style={styles.pasteButton}
              onPress={handlePaste}
              activeOpacity={0.7}
            >
              <Text style={styles.pasteButtonText}>Paste</Text>
              <Copy color="#FFFFFF" />
            </TouchableOpacity>
          )}
          {/* <TouchableOpacity
            style={styles.scanButton}
            onPress={handleScan}
            activeOpacity={0.7}
          >
            <QRCode />
          </TouchableOpacity> */}
        </View>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  addressInputContainer: {
    borderWidth: 1,
    borderColor: "#3d2d9a",
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 32,
  },
  inputWrapper: {
    flexDirection: "row",
    alignItems: "baseline",
    flex: 1,
    gap: 4,
  },
  inputLabel: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 16,
    color: "#9CA3AF",
    letterSpacing: -0.176,
    lineHeight: 24,
  },
  input: {
    flex: 1,
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 16,
    color: "#efefef",
    letterSpacing: -0.176,
    padding: 0,
    paddingTop: 0,
    paddingBottom: 4,
    height: 24,
  },
  actionsWrapper: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  pasteButton: {
    backgroundColor: "#7962ff",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  pasteButtonText: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 14,
    color: "#efefef",
    letterSpacing: -0.154,
    lineHeight: 21,
  },
  clearButton: {
    backgroundColor: "#1c203d",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  clearButtonText: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 14,
    color: "#efefef",
    letterSpacing: -0.154,
    lineHeight: 21,
  },
  scanButton: {
    width: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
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
  editButtonText: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 14,
    color: "#efefef",
    letterSpacing: -0.154,
    lineHeight: 21,
  },
})
