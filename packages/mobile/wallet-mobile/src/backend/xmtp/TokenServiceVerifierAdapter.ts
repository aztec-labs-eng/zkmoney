/**
 * Mobile adapter for front-core's `ITokenTransferVerifier` — a thin delegate over the shared
 * `createTokenTransferVerifier` factory, binding the local `TokenService` + wallet and routing the
 * registration warning through the mobile logger.
 */

import type { ObsidionWallet, TokenService } from "@obsidion/sdk"
import {
  createTokenTransferVerifier,
  type ITokenTransferVerifier,
  type TransferEventClaimsEnvelope,
  type VerifiedTransferEvent,
} from "@obsidion/front-core"
import { logger } from "@/utils/logger"

export class TokenServiceVerifierAdapter implements ITokenTransferVerifier {
  private readonly verifier: ITokenTransferVerifier

  constructor(tokenService: TokenService, wallet: ObsidionWallet) {
    this.verifier = createTokenTransferVerifier({
      tokenService,
      wallet,
      onRegistrationWarn: (err) =>
        logger.warn(
          "[TokenServiceVerifierAdapter] sender registration failed; verify will still run but the event may not surface in this PXE scope",
          err,
        ),
    })
  }

  verify(
    claims: TransferEventClaimsEnvelope,
  ): Promise<
    | { ok: true; event: VerifiedTransferEvent }
    | { ok: false; reason: "rejected" | "threw"; cause?: unknown }
  > {
    return this.verifier.verify(claims)
  }
}
