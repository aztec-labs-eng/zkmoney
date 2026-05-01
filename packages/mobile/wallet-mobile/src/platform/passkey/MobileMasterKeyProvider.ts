import { Fr } from "@aztec/aztec.js/fields"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { deriveMasterOutgoingViewingSecretKey } from "@aztec/stdlib/keys"
import { DomainSeparator } from "@aztec/constants"
import type { MasterKeyProvider } from "@obsidion/sdk"

import type { MobileAlphaAuthService } from "./MobileAlphaAuthService"

/**
 * Mobile concrete `MasterKeyProvider` (C2 — cancel-tx review).
 *
 * Wraps `MobileAlphaAuthService.getSecretKey()` and derives ovsk + tsk
 * the same way `recover_account` does:
 *
 *   - ovsk = deriveMasterOutgoingViewingSecretKey(msk)        // GrumpkinScalar
 *   - tsk  = sha512ToGrumpkinScalar([msk, DomainSeparator.TSK_M])
 *
 * Each scalar exposes `.hi` and `.lo` as `Fr` — the exact shape
 * `entrypoint_cancel` expects via the Noir ABI args
 *   `[ovsk_m_hi, ovsk_m_lo, tsk_m_hi, tsk_m_lo]`.
 *
 * The MSK lookup goes through `MobileAlphaAuthService`'s session-scoped
 * cache (5-minute TTL, AppState-background invalidation), so a single
 * `proveCancel`/`proveSpeedUp` invocation costs at most one keychain
 * round-trip per session.
 */
export class MobileMasterKeyProvider implements MasterKeyProvider {
  constructor(private readonly authService: MobileAlphaAuthService) {}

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
