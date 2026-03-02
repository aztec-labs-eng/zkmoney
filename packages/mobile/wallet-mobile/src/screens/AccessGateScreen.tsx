import React, { useEffect, useState } from "react"
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  Image,
  Dimensions,
  Keyboard,
  TouchableWithoutFeedback,
  ActivityIndicator,
} from "react-native"
import AsyncStorage from "@react-native-async-storage/async-storage"
import QuickCrypto from "react-native-quick-crypto"
import { PrimaryButton } from "@/components/ui"

const ACCESS_CODE_HASH = "a23d8315a731baf525058532c38b2444d22a59a94e708dbeb767cd3073a782ec"
const STORAGE_KEY = "@obsidion/access_authenticated"

interface AccessGateScreenProps {
  onAuthenticated: () => void
}

function hashInput(input: string): string {
  return QuickCrypto.createHash("sha256").update(input).digest("hex")
}

export function AccessGateScreen({ onAuthenticated }: AccessGateScreenProps) {
  const [code, setCode] = useState("")
  const [error, setError] = useState(false)
  const [checking, setChecking] = useState(true)

  useEffect(() => {
    AsyncStorage.getItem(STORAGE_KEY).then((value) => {
      if (value === "true") {
        onAuthenticated()
      } else {
        setChecking(false)
      }
    })
  }, [])

  const handleSubmit = async () => {
    const trimmed = code.trim().toLowerCase()
    if (hashInput(trimmed) === ACCESS_CODE_HASH) {
      setError(false)
      await AsyncStorage.setItem(STORAGE_KEY, "true")
      onAuthenticated()
    } else {
      setError(true)
    }
  }

  if (checking) {
    return (
      <View style={styles.container}>
        <ActivityIndicator size="large" color="#5b5fc7" />
      </View>
    )
  }

  return (
    <TouchableWithoutFeedback onPress={Keyboard.dismiss}>
      <View style={styles.container}>
        <View style={styles.content}>
          <Image source={{ uri: "wallet-logo" }} style={styles.logo} resizeMode="contain" />
          <Text style={styles.title}>Obsidion Wallet</Text>
          <Text style={styles.subtitle}>Enter access code to continue</Text>

          <View style={styles.inputWrapper}>
            <TextInput
              style={[styles.input, error && styles.inputError]}
              placeholder="Access code"
              placeholderTextColor="#6b7280"
              value={code}
              onChangeText={(text) => {
                setCode(text)
                if (error) setError(false)
              }}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              returnKeyType="go"
              onSubmitEditing={handleSubmit}
            />
            {error && <Text style={styles.errorText}>Invalid access code</Text>}
          </View>
        </View>

        <View style={styles.bottomSection}>
          <PrimaryButton
            text="Enter"
            primary
            onPress={handleSubmit}
          />
        </View>
      </View>
    </TouchableWithoutFeedback>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#111534",
    paddingHorizontal: 16,
    paddingBottom: 40,
  },
  content: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
  },
  logo: {
    width: Dimensions.get("window").width * 0.5,
    height: 120,
    marginBottom: 8,
  },
  title: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 24,
    color: "#efefef",
    lineHeight: 32,
    marginBottom: 8,
  },
  subtitle: {
    fontFamily: "Inter",
    fontWeight: "400",
    fontSize: 14,
    color: "#9ca3af",
    marginBottom: 32,
  },
  inputWrapper: {
    width: "100%",
    gap: 8,
  },
  input: {
    width: "100%",
    height: 52,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#2a2d4a",
    backgroundColor: "#1c203d",
    paddingHorizontal: 16,
    fontFamily: "Inter",
    fontSize: 16,
    color: "#efefef",
    textAlign: "center",
    letterSpacing: 2,
  },
  inputError: {
    borderColor: "#ff4444",
  },
  errorText: {
    fontFamily: "Inter",
    fontSize: 13,
    color: "#ff4444",
    textAlign: "center",
  },
  bottomSection: {
    paddingHorizontal: 16,
  },
})
