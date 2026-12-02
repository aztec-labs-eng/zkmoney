/**
 * The names the sign-in keys its refusals by. Each front's refusal card renders its own words for
 * them; the engine only raises and compares the names.
 */
import { WalletError } from "../errors"
import type { MismatchVerdict, Observation } from "../page/page"

/**
 * A stored-address mismatch as the screens read it: the verdict that picks its card, and how the
 * passkey that answered was reached.
 */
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

/**
 * The name the sign-in screen keys a signup whose turn has come but which was never finished.
 * Nothing is wrong and nothing is waiting — the tag is simply not claimed yet, and a wallet
 * without one has no route that can spend.
 */
export const GRANTED_REGISTRATION = "GrantedRegistrationError"

/**
 * The name the sign-in screen keys a signup account-service still holds a tag for: reserved under
 * this passkey's key, never registered, so there is no wallet to open until it is finished.
 */
export const RESERVED_REGISTRATION = "ReservedRegistrationError"

/**
 * The sign-in prompt closed without a passkey. A deliberate cancel and a sheet that offered
 * nothing look the same to the wallet, so the card names the likely causes and offers the tag.
 */
export const PASSKEY_NOT_OFFERED = "PasskeyNotOfferedError"

/** The tag's account has no readable passkey credential on L1. */
export const NO_PASSKEY_RECORDED = "NoPasskeyRecordedError"

/** The tag's credential was asked for by id and this device did not offer it. */
export const PASSKEY_NOT_ON_DEVICE = "PasskeyNotOnDeviceError"

/** The pinned passkey answered, but nothing it derives is the tag's account. */
export const PASSKEY_KEY_MISMATCH = "PasskeyKeyMismatchError"

/** The pinned passkey derives the tag's account, but no anchor confirmed the record. */
export const REGISTRY_UNANCHORED = "RegistryUnanchoredError"

/** The tag lists this passkey, but this attempt did not open the wallet. Never a divergence claim. */
export const NOT_REPRODUCED_HERE = "NotReproducedHereError"

/** The tag's complete key set does not hold this passkey. */
export const DIFFERENT_PASSKEY = "DifferentPasskeyError"

/** The tag's account holds more keys than could be read, so membership cannot be settled. */
export const INCONCLUSIVE = "InconclusiveError"

/** The passkey's account holds more keys than the sign-in could read; the tag-first sign-in reads them all. */
export const SET_UNREAD = "PasskeySetUnreadError"
