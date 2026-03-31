import { requireNativeModule } from "expo"

interface AppAttestNative {
  isSupported(): boolean
  generateKey(): Promise<string>
  attestKey(keyId: string, clientDataHash: string): Promise<string>
  generateAssertion(keyId: string, clientDataHash: string): Promise<string>
}

let nativeModule: AppAttestNative | null = null
try {
  nativeModule = requireNativeModule("AppAttest")
  console.log("[AppAttest] Native module loaded")
} catch (err) {
  console.warn("[AppAttest] Native module not available:", err)
}

export const AppAttest = {
  isSupported(): boolean {
    if (!nativeModule) {
      console.log("[AppAttest] isSupported: false (no native module)")
      return false
    }
    const supported = nativeModule.isSupported()
    console.log("[AppAttest] isSupported:", supported)
    return supported
  },

  async generateKey(): Promise<string> {
    if (!nativeModule) return "test-key-id"
    return nativeModule.generateKey()
  },

  async attestKey(keyId: string, clientDataHash: string): Promise<string> {
    if (!nativeModule) return ""
    return nativeModule.attestKey(keyId, clientDataHash)
  },

  async generateAssertion(keyId: string, clientDataHash: string): Promise<string> {
    if (!nativeModule) return ""
    return nativeModule.generateAssertion(keyId, clientDataHash)
  },
}
