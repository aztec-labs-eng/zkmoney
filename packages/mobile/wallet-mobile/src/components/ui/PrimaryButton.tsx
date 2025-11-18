import { TouchableOpacity, View, StyleSheet, Text, ActivityIndicator } from "react-native"
import { LinearGradient } from "expo-linear-gradient"

interface PrimaryButtonProps {
  text: string
  onPress?: () => void
  icon?: React.ReactNode
  iconPosition?: "left" | "right"
  primary?: boolean
  borderless?: boolean
  bold?: boolean
  halfWidth?: boolean
  disabled?: boolean
  loading?: boolean
}

export const PrimaryButton = ({
  text,
  onPress,
  icon,
  iconPosition = "left",
  primary,
  borderless,
  bold,
  halfWidth,
  disabled = false,
  loading = false,
}: PrimaryButtonProps) => {
  const colors = disabled
    ? ["#1C203D", "#1C203D"]
    : primary
      ? ["#7962FF", "#3D2D9A"]
      : ["#1C203D", "#1C203D"]
  const buttonStyle = [
    styles.button,
    !primary && !borderless && styles.nonPrimaryButton,
    halfWidth && styles.halfWidthButton,
    disabled && styles.disabledButton,
  ].filter(Boolean)
  const iconPaddingStyle = icon
    ? iconPosition === "left"
      ? styles.textWithLeftIcon
      : styles.textWithRightIcon
    : null

  const buttonTextStyle = disabled
    ? [
        styles.buttonText,
        styles.disabledText,
        bold && styles.boldText,
        halfWidth && styles.smallerText,
        iconPaddingStyle,
      ]
    : primary
      ? [styles.buttonText, bold && styles.boldText, halfWidth && styles.smallerText, iconPaddingStyle]
      : [
          styles.buttonText,
          styles.nonPrimaryButtonText,
          bold && styles.boldText,
          halfWidth && styles.smallerText,
          iconPaddingStyle,
        ]

  return (
    <TouchableOpacity
      style={[
        styles.buttonWrapper,
        borderless && styles.borderlessButtonWrapper,
        halfWidth && styles.halfWidthWrapper,
        disabled && styles.disabledWrapper,
      ]}
      onPress={onPress}
      disabled={disabled || loading}
    >
      {borderless ? (
        <View style={buttonStyle}>
          <View style={styles.buttonContent}>
            {loading && (
              <ActivityIndicator
                size="small"
                color={primary ? "#000000" : "#F3D7A1"}
                style={styles.spinner}
              />
            )}
            {!loading && iconPosition === "left" && icon}
            <Text style={buttonTextStyle}>{text}</Text>
            {!loading && iconPosition === "right" && icon}
          </View>
        </View>
      ) : (
        <LinearGradient
          colors={colors as [string, string]}
          start={[0, 0]}
          end={[1, 1]}
          style={buttonStyle}
        >
          <View style={styles.buttonContent}>
            {loading && (
              <ActivityIndicator
                size="small"
                color={primary ? "#000000" : "#F3D7A1"}
                style={styles.spinner}
              />
            )}
            {!loading && iconPosition === "left" && icon}
            <Text style={buttonTextStyle}>{text}</Text>
            {!loading && iconPosition === "right" && icon}
          </View>
        </LinearGradient>
      )}
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  buttonWrapper: {
    elevation: 5,
    alignSelf: "stretch",
  },
  borderlessButtonWrapper: {
    marginRight: 0,
    marginLeft: 0,
    elevation: 0,
  },
  halfWidthWrapper: {
    flex: 1,
    marginLeft: 0,
    marginRight: 0,
    marginTop: 0,
  },
  button: {
    paddingVertical: 16,
    paddingHorizontal: 40,
    borderRadius: 9999,
    alignItems: "center",
  },
  halfWidthButton: {
    paddingHorizontal: 12,
  },
  buttonContent: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  buttonText: {
    fontSize: 18,
    color: "#FFFFFF",
    fontFamily: "Inter",
    fontWeight: "600",
  },
  textWithLeftIcon: {
    paddingLeft: 10,
  },
  textWithRightIcon: {
    paddingRight: 10,
  },
  smallerText: {
    fontSize: 14,
  },
  boldText: {
    fontWeight: "600",
  },
  nonPrimaryButton: {
    borderWidth: 1,
    borderColor: "#4C5176",
  },
  nonPrimaryButtonText: {
    color: "#EFEFEF",
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 16,
  },
  disabledSecondaryText: {
    color: "#9CA3AF",
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 16,
  },
  disabledText: {
    color: "#9CA3AF",
  },
  disabledButton: {
    opacity: 1,
  },
  disabledWrapper: {
    opacity: 1,
  },
  spinner: {
    marginRight: 8,
  },
})
