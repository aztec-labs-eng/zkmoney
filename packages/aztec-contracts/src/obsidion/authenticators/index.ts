import { EcdsaKAuthenticator } from "./EcdsaKAuthenticator.js"
import { WebAuthnAuthenticator } from "./WebAuthnAuthenticator.js"
import { MobileWebAuthnAuthenticator } from "./MobileWebAuthnAuthenticator.js"
import type { ObsidionAuthenticatorInterface } from "./interfaces.js"
import { ObsidionAuthenticatorBase } from "./ObsidionAuthenticatorBase.js"
import { DevAuthenticator } from "./DevAuthenticator.js"

export type { PasskeySignFunction, PasskeySignResult } from "./MobileWebAuthnAuthenticator.js"

export {
  EcdsaKAuthenticator,
  WebAuthnAuthenticator,
  MobileWebAuthnAuthenticator,
  ObsidionAuthenticatorBase,
  DevAuthenticator,
}

export type { ObsidionAuthenticatorInterface }
