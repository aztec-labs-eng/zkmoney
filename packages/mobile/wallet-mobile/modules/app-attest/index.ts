import { requireNativeModule } from "expo-modules-core"

import { IS_TEST_ACCOUNT } from "@/config"

interface AppAttestNative {
  isSupported(): boolean
  generateKey(): Promise<string>
  attestKey(keyId: string, clientDataHash: string): Promise<string>
  generateAssertion(keyId: string, clientDataHash: string): Promise<string>
}

let nativeModule: AppAttestNative | null = null
try {
  nativeModule = requireNativeModule("AppAttest")
} catch {
  // Module not available (e.g., Android or web)
}

export const AppAttest = {
  isSupported(): boolean {
    if (IS_TEST_ACCOUNT || !nativeModule) return false
    return nativeModule.isSupported()
  },

  async generateKey(): Promise<string> {
    if (IS_TEST_ACCOUNT || !nativeModule) return "test-key-id"
    return nativeModule.generateKey()
  },

  async attestKey(keyId: string, clientDataHash: string): Promise<string> {
    if (IS_TEST_ACCOUNT || !nativeModule) return ""
    return nativeModule.attestKey(keyId, clientDataHash)
  },

  async generateAssertion(keyId: string, clientDataHash: string): Promise<string> {
    if (IS_TEST_ACCOUNT || !nativeModule) return ""
    return nativeModule.generateAssertion(keyId, clientDataHash)
  },
}
