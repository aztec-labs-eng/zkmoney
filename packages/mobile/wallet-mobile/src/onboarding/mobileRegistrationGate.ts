/** Registration by deposit is not wired on this platform. */
export class MobileRegistrationUnsupportedError extends Error {
  constructor() {
    super(
      "Tag registration on mobile requires the registration-by-deposit flow " +
        "(SIPA derivation + sponsored L2 broadcast), which this build does not carry yet.",
    )
    this.name = "MobileRegistrationUnsupportedError"
  }
}

/** The register entry — platform-free so the contract is testable without the hook's imports. */
export function startMobileRegistration(): never {
  throw new MobileRegistrationUnsupportedError()
}
