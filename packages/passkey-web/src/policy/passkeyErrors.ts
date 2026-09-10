/**
 * Typed refusals from the passkey policy. Each carries a plain-language message the screens can
 * show as-is and a stable `name` the screens and tests can branch on.
 */

/** Every refusal the passkey policy raises; a screen stays put and offers a retry on one. */
export class PasskeyPolicyError extends Error {}

/** A laptop ceremony answered from the laptop's own passkey instead of another device. */
export class PhoneRequiredError extends PasskeyPolicyError {
  constructor() {
    super("Scan the QR code with the phone that holds your passkey, or plug in your security key.")
    this.name = "PhoneRequiredError"
  }
}

/** A phone ceremony was answered by another device instead of this phone's own passkey. */
export class LocalPasskeyRequiredError extends PasskeyPolicyError {
  constructor() {
    super("Use this phone's own passkey, not another device.")
    this.name = "LocalPasskeyRequiredError"
  }
}

/** The passkey is device-bound (or its backup flag could not be read), so no other device could ever open the wallet. */
export class DeviceBoundPasskeyError extends PasskeyPolicyError {
  constructor() {
    super(
      "This passkey can't be backed up, so it can't protect a wallet. Try again with a passkey " +
        "manager that syncs, such as iCloud Keychain or Google Password Manager.",
    )
    this.name = "DeviceBoundPasskeyError"
  }
}

/** The provider returned no PRF output at creation nor on the follow-up assertion. */
export class NoPrfError extends PasskeyPolicyError {
  constructor() {
    super(
      "This passkey provider can't create a wallet key. Try again and pick a different passkey " +
        "provider in the browser's sheet.",
    )
    this.name = "NoPrfError"
  }
}

/**
 * The creation response reported a provider outside the measured set. `keyOfferable` keeps the
 * suggestion honest: a phone's sheet only ever offers its own passkey, so naming a security key
 * there would send the user after something they cannot pick.
 */
export class UnsupportedProviderError extends PasskeyPolicyError {
  readonly providerName?: string

  constructor(
    readonly kind: "manager" | "security-key",
    options: { providerName?: string; keyOfferable?: boolean } = {},
  ) {
    super(
      kind === "security-key"
        ? "Only YubiKey 5 series security keys can protect a wallet today. The passkey it just " +
            "made can be removed with YubiKey Manager or another FIDO2 tool, then try again " +
            "with iCloud Keychain, Google Password Manager, or 1Password."
        : `${options.providerName ?? "This passkey manager"} can't protect a wallet yet. Delete ` +
            "the passkey it just made, then try again with iCloud Keychain, Google Password " +
            `Manager, or 1Password${options.keyOfferable ? ", or a YubiKey 5 security key" : ""}.`,
    )
    this.providerName = options.providerName
    this.name = "UnsupportedProviderError"
  }
}

/** The provider evaluated only one of the two salts, and not the one this route binds to. */
export class SingleSaltProviderError extends PasskeyPolicyError {
  constructor() {
    super(
      "This passkey provider returned only part of the key material the wallet needs. Try again " +
        "with a different passkey provider.",
    )
    this.name = "SingleSaltProviderError"
  }
}

/** Neither candidate key was named by any anchor: nothing was written. */
export class NoWalletForPasskeyError extends PasskeyPolicyError {
  constructor() {
    super(
      "No wallet was found for this passkey from this device. Open zk.money on the device you " +
        "signed up on, or contact support.",
    )
    this.name = "NoWalletForPasskeyError"
  }
}

/** This browser reports no way to reach a phone, or is too old to have one. */
export class PhoneUnreachableError extends PasskeyPolicyError {
  constructor() {
    super(
      "This browser can't reach your phone to unlock the wallet. Update it, or open zk.money in a " +
        "current version of Chrome or Safari.",
    )
    this.name = "PhoneUnreachableError"
  }
}

/** This browser's record says the credential's key was rotated: its PRF never reproduces the account key. */
export class RotatedCredentialError extends PasskeyPolicyError {
  constructor() {
    super(
      "This passkey's key changed, so it no longer opens the wallet. Sign in with the passkey you " +
        "created the wallet with.",
    )
    this.name = "RotatedCredentialError"
  }
}

/** More than one candidate key was anchored: nothing was written. */
export class AmbiguousPasskeyError extends PasskeyPolicyError {
  constructor() {
    super("This passkey matches more than one wallet. Contact support before continuing.")
    this.name = "AmbiguousPasskeyError"
  }
}

export function isPasskeyPolicyError(err: unknown): err is PasskeyPolicyError {
  return err instanceof PasskeyPolicyError
}

export class RelatedOriginPasskeyError extends PasskeyPolicyError {
  constructor(rpId: string) {
    super(
      `This browser could not authorize passkeys for ${rpId} on this site. Update your browser and try again. If it still fails, contact support.`,
    )
    this.name = "RelatedOriginPasskeyError"
  }
}
