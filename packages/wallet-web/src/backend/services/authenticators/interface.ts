import { Fr } from "@aztec/foundation/fields"
import { KernelAuthenticatorInterface } from "@obsidion/kernel"

export interface KernelAuthenticatorService {
  getAuthenticator(): Promise<KernelAuthenticatorInterface | undefined>
  getSecretKey(): Promise<Fr | undefined>
  recoverAuthenticator(): Promise<
    { authenticator: KernelAuthenticatorInterface; secretkey?: string } | undefined
  >
  createAuthenticator(
    addressIndex: string,
    secretKey: string,
  ): Promise<KernelAuthenticatorInterface | undefined>
  clearAuthenticator(): void
}
