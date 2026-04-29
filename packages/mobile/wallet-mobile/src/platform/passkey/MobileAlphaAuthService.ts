import { Fr } from "@aztec/aztec.js/fields"
import {
  AlphaAuthService,
  AlphaAuthProvider,
  WebAuthnAlphaAuthProvider,
  WebAuthnSignResult,
} from "@obsidion/sdk"
import { AccountStorage } from "@obsidion/front-core"
import { SecureKeys } from "@obsidion/react-native-keys"
import { PasskeyAPIMobile } from "./PasskeyAPIMobile"

/**
 * Mobile (iOS) implementation of AlphaAuthService.
 *
 * - Passkey operations via react-native-passkey (PasskeyAPIMobile)
 * - MSK stored in iOS Keychain via SecureKeys
 * - Credential metadata (credentialId, pubkey) in AccountStorage
 */
export class MobileAlphaAuthService implements AlphaAuthService {
  private cachedProvider: AlphaAuthProvider | undefined
  private passkeyAPI = new PasskeyAPIMobile()

  async getAuthProvider(): Promise<AlphaAuthProvider | undefined> {
    if (this.cachedProvider) return this.cachedProvider

    const webauthnData = await AccountStorage.get().getWebAuthnDataForCurrentAccount()
    if (!webauthnData) return undefined

    const pubkey = Buffer.from(webauthnData.pubkey, "hex")
    const signFn = this.createSignFn(webauthnData.credentialId)
    this.cachedProvider = new WebAuthnAlphaAuthProvider(
      pubkey.subarray(0, 32),
      pubkey.subarray(32, 64),
      signFn,
    )
    return this.cachedProvider
  }

  async getSecretKey(): Promise<Fr | undefined> {
    try {
      const hex = await SecureKeys.loadMasterSecret()
      if (!hex) return undefined
      return Fr.fromString(hex)
    } catch {
      return undefined
    }
  }

  async createPasskey(
    secretKey: string,
    accountName: string,
    updateStatus?: (status: string) => void,
  ): Promise<{
    authProvider: AlphaAuthProvider
    credentialId: string
    pubkey: string
  }> {
    const mskExists = await SecureKeys.masterSecretExists()
    if (!mskExists) {
      updateStatus?.("Securing your master key...")
      await SecureKeys.storeMasterSecret(secretKey)
    }

    updateStatus?.("Creating passkey...")
    const credential = await this.passkeyAPI.createNewWebauthnCredential(secretKey, accountName)

    const pubkeyBuf: Buffer = credential.pubkey as Buffer
    const signFn = this.createSignFn(credential.credentialId)
    const authProvider = new WebAuthnAlphaAuthProvider(
      pubkeyBuf.subarray(0, 32),
      pubkeyBuf.subarray(32, 64),
      signFn,
    )
    this.cachedProvider = authProvider

    return {
      authProvider,
      credentialId: credential.credentialId,
      pubkey: pubkeyBuf.toString("hex"),
    }
  }

  async recoverPasskey(): Promise<{
    authProvider: AlphaAuthProvider
    secretKey: Fr
    credentialId: string
    pubkey: string
  }> {
    const credential = await this.passkeyAPI.recoverWebauthnCredential()
    const pubHex = credential.publicKey.startsWith("0x")
      ? credential.publicKey.slice(2)
      : credential.publicKey
    const pubkeyBuf = Buffer.from(pubHex, "hex")

    const signFn = this.createSignFn(credential.id)
    const authProvider = new WebAuthnAlphaAuthProvider(
      pubkeyBuf.subarray(0, 32),
      pubkeyBuf.subarray(32, 64),
      signFn,
    )
    this.cachedProvider = authProvider

    const hex = await SecureKeys.loadMasterSecret()
    if (!hex) throw new Error("Master secret key not found in keychain")

    return {
      authProvider,
      secretKey: Fr.fromString(hex),
      credentialId: credential.id,
      pubkey: pubkeyBuf.toString("hex"),
    }
  }

  clear(): void {
    this.cachedProvider = undefined
  }

  /**
   * Adapt PasskeyAPIMobile.sign() to the WebAuthnSignResult shape
   * expected by WebAuthnAlphaAuthProvider.
   *
   * PasskeyAPIMobile returns hex strings; the alpha provider needs raw bytes.
   */
  private createSignFn(credentialId: string): (challenge: Buffer) => Promise<WebAuthnSignResult> {
    return async (challenge: Buffer): Promise<WebAuthnSignResult> => {
      const challengeHex = "0x" + Buffer.from(challenge).toString("hex")
      const result = await this.passkeyAPI.sign(challengeHex, credentialId)

      const stripHex = (s: string) => (s.startsWith("0x") ? s.slice(2) : s)

      const signature = new Uint8Array(Buffer.from(stripHex(result.signature), "hex"))
      const authenticatorData = new Uint8Array(
        Buffer.from(stripHex(result.webauthn.authenticatorData), "hex"),
      )
      const clientDataJSON = new TextEncoder().encode(result.webauthn.clientDataJSON)

      return { signature, authenticatorData, clientDataJSON }
    }
  }
}
