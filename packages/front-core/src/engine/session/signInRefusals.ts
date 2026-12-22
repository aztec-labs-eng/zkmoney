import { WalletError } from "../errors"
import type { MismatchVerdict, Observation } from "../page/page"

export const judgedMismatch = (
  err: WalletError,
  verdict: MismatchVerdict,
  observed: Pick<Observation, "attachment" | "recordAaguid"> | undefined,
): WalletError =>
  new WalletError(err.code, err.detail, {
    cause: err,
    data: {
      verdict,
      ...(observed?.attachment && { attachment: observed.attachment }),
      ...(observed?.recordAaguid && { recordAaguid: observed.recordAaguid }),
    },
  })

export const GRANTED_REGISTRATION = "GrantedRegistrationError"

export const RESERVED_REGISTRATION = "ReservedRegistrationError"

export const PASSKEY_NOT_OFFERED = "PasskeyNotOfferedError"

export const NO_PASSKEY_RECORDED = "NoPasskeyRecordedError"

export const PASSKEY_NOT_ON_DEVICE = "PasskeyNotOnDeviceError"

export const PASSKEY_KEY_MISMATCH = "PasskeyKeyMismatchError"

export const REGISTRY_UNANCHORED = "RegistryUnanchoredError"

export const NOT_REPRODUCED_HERE = "NotReproducedHereError"

export const DIFFERENT_PASSKEY = "DifferentPasskeyError"

export const INCONCLUSIVE = "InconclusiveError"
