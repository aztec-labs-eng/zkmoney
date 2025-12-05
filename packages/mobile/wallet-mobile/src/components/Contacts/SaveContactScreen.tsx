import React from "react"
import { View, Text, StyleSheet } from "react-native"
import { SendFlowHeader } from "../Send/SendFlowHeader"
import { PrimaryButton, SpinningLoader } from "../ui"
import { GreenComplete } from "@/assets/images/me/GreenComplete"
import { RedFailed } from "@/assets/images/me/RedFailed"

interface SaveContactScreenProps {
  onClose: () => void
  name: string
  address: string
  state: "Saving" | "Success" | "Failed"
}

export const SaveContactScreen = ({
  onClose,
  name,
  state,
}: SaveContactScreenProps) => {
  const getTitle = () => {
    switch (state) {
      case "Saving":
        return "Adding Contact"
      case "Success":
        return "Success"
      case "Failed":
        return "Failed"
      default:
        return "Adding Contact"
    }
  }

  return (
    <>
      <SendFlowHeader
        onClose={onClose}
        title={getTitle()}
        backButton={false}
      />

      {/* Content */}
      <View style={styles.content}>
        <View style={styles.transactionStateWrapper}>
          {/* Icon */}
          {state === "Saving" && <SpinningLoader />}

          {state === "Success" && (
            <View style={styles.iconContainer}>
              <GreenComplete />
            </View>
          )}

          {state === "Failed" && (
            <View style={styles.iconContainer}>
              <RedFailed />
            </View>
          )}

          {/* Message */}
          {state === "Success" && (
            <View style={styles.messageWrapper}>
              <Text style={styles.successTitle}>
                {name} is now part of your address book
              </Text>
              <Text style={styles.successSubtitle}>
                You can now transfer assets to your newly added contact.
              </Text>
            </View>
          )}

          {state === "Failed" && (
            <View style={styles.messageWrapper}>
              <Text style={styles.failedTitle}>
                Oops! An error occurred
              </Text>
              <Text style={styles.failedSubtitle}>
                Please try again shortly.
              </Text>
            </View>
          )}
        </View>
      </View>

      <View style={styles.buttonWrapper}>
        {state !== "Saving" && (
          <PrimaryButton
            text="Close"
            primary={false}
            onPress={onClose}
          />
        )}
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  content: {
    flex: 1,
    paddingHorizontal: 16,
    paddingVertical: 32,
  },
  transactionStateWrapper: {
    flex: 1,
    alignItems: "center",
    gap: 32,
  },
  iconContainer: {
    width: 60,
    height: 60,
    alignItems: "center",
    justifyContent: "center",
  },
  messageWrapper: {
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 60,
  },
  successTitle: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 18,
    color: "#efefef",
    textAlign: "center",
    lineHeight: 24,
  },
  successSubtitle: {
    fontFamily: "Inter",
    fontWeight: "400",
    fontSize: 14,
    color: "#9ca3af",
    textAlign: "center",
    lineHeight: 21,
  },
  failedTitle: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 18,
    color: "#efefef",
    textAlign: "center",
    lineHeight: 24,
  },
  failedSubtitle: {
    fontFamily: "Inter",
    fontWeight: "400",
    fontSize: 14,
    color: "#9ca3af",
    textAlign: "center",
    lineHeight: 21,
  },
  buttonWrapper: {
    paddingHorizontal: 16,
    paddingBottom: 16,
  },
})
