import { toFailure, WalletError } from "@obsidion/core/errors"
import { isPaylinkAlreadySpentRevert } from "@obsidion/front-core/headless"
import { isSpendEnvelopeRefusal, PreauthorizationMismatchError } from "@obsidion/sdk"

/**
 * A move send's failure as the rotation flow reads it, converted where the send is made. A covered
 * send whose cover the node or the sdk refuses (its intent is not one the signature covers, or its
 * nullifier is already spent) is `backupPasskey.coverSpent`. A simulation that refused the spend's
 * envelope, such as a balance spent elsewhere since planning or gas the envelope does not fit, is
 * `backupPasskey.envelopeRefused`. Any other failure is the send's own.
 */
export function moveSendFailure(err: unknown, covered: boolean): unknown {
  if (covered && (err instanceof PreauthorizationMismatchError || isPaylinkAlreadySpentRevert(err)))
    return new WalletError("backupPasskey.coverSpent", toFailure(err).detail, { cause: err })
  if (isSpendEnvelopeRefusal(err))
    return new WalletError("backupPasskey.envelopeRefused", toFailure(err).detail, { cause: err })
  return err
}
