import { Fr } from "@aztec/aztec.js/fields"
import {
  AlphaAuthProvider,
  AlphaAuthService,
  EcdsaK256AlphaAuthProvider,
} from "@obsidion/sdk"
import type { IStorageAdapter } from "../storages/adapter"

const TEST_K256_KEY = "test_k256_private_key"
const TEST_MSK_KEY = "test_master_secret_key"

/**
 * Test-only auth service that uses ECDSA K256 signing instead of WebAuthn/passkeys.
 * No biometric prompts — keys are stored in plain AsyncStorage.
 *
 * Use with EXPO_PUBLIC_TEST_ACCOUNT=true for E2E testing with Maestro.
 *
 * Singleton accessor (FIX-CRIT1 cancel-tx review round-2): boot ordering
 * was previously circular — `PXEInitializer` waited for the auth service,
 * but `useAuthenticator` only constructs it once `obsidionWallet` exists,
 * and `obsidionWallet` is only set after `initializePXE` resolves. The
 * `get(storage)` accessor lets both call sites share the same instance
 * without coupling their construction order.
 */
export class TestAlphaAuthService implements AlphaAuthService {
  private static instance: TestAlphaAuthService | undefined
  private cachedProvider: AlphaAuthProvider | undefined

  constructor(private storage: IStorageAdapter) {}

  /**
   * Acquire the process-wide singleton. The first call binds the storage
   * adapter; subsequent calls ignore the argument and return the same
   * instance (matches the `*Storage.get` pattern across this repo).
   */
  static get(storage: IStorageAdapter): TestAlphaAuthService {
    if (!TestAlphaAuthService.instance) {
      TestAlphaAuthService.instance = new TestAlphaAuthService(storage)
    }
    return TestAlphaAuthService.instance
  }

  async getAuthProvider(): Promise<AlphaAuthProvider | undefined> {
    if (this.cachedProvider) return this.cachedProvider
    const k256KeyHex = await this.storage.getItem(TEST_K256_KEY)
    if (!k256KeyHex) return undefined
    this.cachedProvider = new EcdsaK256AlphaAuthProvider(Buffer.from(k256KeyHex, "hex"))
    return this.cachedProvider
  }

  async getSecretKey(): Promise<Fr | undefined> {
    const mskHex = await this.storage.getItem(TEST_MSK_KEY)
    if (!mskHex) return undefined
    return Fr.fromHexString(mskHex)
  }

  async createPasskey(
    secretKey: string,
    _accountName: string,
    updateStatus?: (status: string) => void,
  ): Promise<{
    authProvider: AlphaAuthProvider
    credentialId: string
    pubkey: string
  }> {
    updateStatus?.("Generating test key...")

    // Generate random 32-byte K256 private key
    const k256Bytes = new Uint8Array(32)
    globalThis.crypto.getRandomValues(k256Bytes)
    const k256Key = Buffer.from(k256Bytes)

    // Store keys in plain storage
    await this.storage.setItem(TEST_K256_KEY, k256Key.toString("hex"))
    await this.storage.setItem(TEST_MSK_KEY, secretKey)

    const authProvider = new EcdsaK256AlphaAuthProvider(k256Key)
    const [pubX, pubY] = await authProvider.getPubkeys()
    const pubkey = Buffer.concat([pubX, pubY]).toString("hex")

    this.cachedProvider = authProvider
    return { authProvider, credentialId: "test-ecdsa-k256", pubkey }
  }

  async recoverPasskey(): Promise<{
    authProvider: AlphaAuthProvider
    secretKey: Fr
    credentialId: string
    pubkey: string
  }> {
    const authProvider = await this.getAuthProvider()
    const secretKey = await this.getSecretKey()
    if (!authProvider || !secretKey) {
      throw new Error("No test account found in storage")
    }
    const [pubX, pubY] = await authProvider.getPubkeys()
    const pubkey = Buffer.concat([pubX, pubY]).toString("hex")
    return { authProvider, secretKey, credentialId: "test-ecdsa-k256", pubkey }
  }

  clear(): void {
    this.cachedProvider = undefined
  }
}
