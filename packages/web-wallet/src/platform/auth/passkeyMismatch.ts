import { PasskeyPolicyError } from "./passkey/refusals/passkeyErrors"

/** The asserted passkey derives a different account than the one the claim was started with. */
export class PasskeyMismatchError extends PasskeyPolicyError {
  constructor() {
    super("that isn't the passkey this claim was started with")
    this.name = "PasskeyMismatchError"
  }
}
