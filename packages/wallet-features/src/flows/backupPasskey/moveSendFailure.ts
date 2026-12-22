import { toFailure, WalletError } from "@obsidion/core/errors"
import { isPaylinkAlreadySpentRevert } from "@obsidion/front-core/headless"
import { isSpendEnvelopeRefusal, PreauthorizationMismatchError } from "@obsidion/sdk"

export function moveSendFailure(err: unknown, covered: boolean): unknown {
  if (covered && (err instanceof PreauthorizationMismatchError || isPaylinkAlreadySpentRevert(err)))
    return new WalletError("backupPasskey.coverSpent", toFailure(err).detail, { cause: err })
  if (isSpendEnvelopeRefusal(err))
    return new WalletError("backupPasskey.envelopeRefused", toFailure(err).detail, { cause: err })
  return err
}
