import { Fr } from "@aztec/aztec.js/fields"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { deriveMasterOutgoingViewingSecretKey } from "@aztec/stdlib/keys"
import { DomainSeparator } from "@aztec/constants"
import type { AlphaAuthService, MasterKeyProvider } from "@obsidion/sdk"

/**
 * Mobile concrete `MasterKeyProvider` (C2 — cancel-tx review).
 *
 * Wraps `AlphaAuthService.getSecretKey()` and derives ovsk + tsk the
 * same way `recover_account` does:
 *
 *   - ovsk = deriveMasterOutgoingViewingSecretKey(msk)        // GrumpkinScalar
 *   - tsk  = sha512ToGrumpkinScalar([msk, DomainSeparator.TSK_M])
 *
 * Each scalar exposes `.hi` and `.lo` as `Fr` — the exact shape
 * `entrypoint_cancel` expects via the Noir ABI args
 *   `[ovsk_m_hi, ovsk_m_lo, tsk_m_hi, tsk_m_lo]`.
 *
 * Constructor takes `Pick<AlphaAuthService, "getSecretKey">` rather than
 * a concrete `MobileAlphaAuthService` so both `MobileAlphaAuthService`
 * (production) and `TestAlphaAuthService` (test mode) satisfy the
 * dependency. Both services hold the unlocked MSK in a process-lifetime
 * in-memory cache (cleared only on explicit `clear()` or process death)
 * and de-duplicate parallel cold-cache reads via an in-flight promise,
 * so a sustained burst of consumers only triggers one Keychain
 * round-trip (and on device, one Face ID prompt) per process.
 */
export class MobileMasterKeyProvider implements MasterKeyProvider {
  constructor(private readonly authService: Pick<AlphaAuthService, "getSecretKey">) {}

  async getOvsk(): Promise<{ hi: Fr; lo: Fr }> {
    const msk = await this.authService.getSecretKey()
    if (!msk) throw new Error("MasterSecretUnavailable")
    const ovsk = deriveMasterOutgoingViewingSecretKey(msk)
    return { hi: ovsk.hi, lo: ovsk.lo }
  }

  async getTsk(): Promise<{ hi: Fr; lo: Fr }> {
    const msk = await this.authService.getSecretKey()
    if (!msk) throw new Error("MasterSecretUnavailable")
    const tsk = sha512ToGrumpkinScalar([msk, DomainSeparator.TSK_M])
    return { hi: tsk.hi, lo: tsk.lo }
  }
}
