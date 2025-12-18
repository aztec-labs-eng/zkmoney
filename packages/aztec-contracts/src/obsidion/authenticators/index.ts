import { EcdsaKAuthenticator } from "./EcdsaKAuthenticator.js"
import { EcdsaRAuthenticator } from "./EcdsaRAuthenticator.js"
import { WebAuthnAuthenticator } from "./WebAuthnAuthenticator.js"
import { MobileWebAuthnAuthenticator } from "./MobileWebAuthnAuthenticator.js"
import { ObsidionAuthenticatorInterface } from "./interfaces.js"
import { ObsidionAuthenticatorBase } from "./ObsidionAuthenticatorBase.js"
import { DevAuthenticator } from "./DevAuthenticator.js"
import { IValidationMode, ValidationMode, NonLazySetupConfig } from "./ValidationMode.js"

export type {
  EcdsaR256PublicKey,
  EcdsaR256Signature,
  IEcdsaR256Signer,
} from "./EcdsaRAuthenticator.js"

export type { PasskeySignFunction, PasskeySignResult } from "./MobileWebAuthnAuthenticator.js"

export type { NonLazySetupConfig }

export {
  EcdsaKAuthenticator,
  EcdsaRAuthenticator,
  WebAuthnAuthenticator,
  MobileWebAuthnAuthenticator,
  ObsidionAuthenticatorInterface,
  ObsidionAuthenticatorBase,
  DevAuthenticator,
  IValidationMode,
  ValidationMode,
}
