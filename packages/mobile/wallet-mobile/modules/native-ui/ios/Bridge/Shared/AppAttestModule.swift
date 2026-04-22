import ExpoModulesCore
import DeviceCheck

public class AppAttestModule: Module {
  public func definition() -> ModuleDefinition {
    Name("AppAttest")

    Function("isSupported") { () -> Bool in
      if #available(iOS 14.0, *) {
        return DCAppAttestService.shared.isSupported
      }
      return false
    }

    AsyncFunction("generateKey") { (promise: Promise) in
      guard #available(iOS 14.0, *) else {
        promise.reject("UNSUPPORTED", "App Attest requires iOS 14+")
        return
      }
      DCAppAttestService.shared.generateKey { keyId, error in
        if let error = error {
          promise.reject("GENERATE_KEY_FAILED", error.localizedDescription)
        } else if let keyId = keyId {
          promise.resolve(keyId)
        } else {
          promise.reject("GENERATE_KEY_FAILED", "No key ID returned")
        }
      }
    }

    AsyncFunction("attestKey") { (keyId: String, clientDataHash: String, promise: Promise) in
      guard #available(iOS 14.0, *) else {
        promise.reject("UNSUPPORTED", "App Attest requires iOS 14+")
        return
      }
      guard let hashData = Data(base64Encoded: clientDataHash) else {
        promise.reject("INVALID_HASH", "clientDataHash must be base64-encoded")
        return
      }

      var didResolve = false
      func safeResolve(_ block: () -> Void) {
        if didResolve { return }
        didResolve = true
        block()
      }

      let deadline = DispatchTime.now() + .seconds(30)
      DispatchQueue.global().asyncAfter(deadline: deadline) {
        safeResolve { promise.reject("ATTEST_TIMEOUT", "attestKey timed out after 30s") }
      }

      DCAppAttestService.shared.attestKey(keyId, clientDataHash: hashData) { attestation, error in
        if let error = error {
          safeResolve { promise.reject("ATTEST_FAILED", error.localizedDescription) }
        } else if let attestation = attestation {
          safeResolve { promise.resolve(attestation.base64EncodedString()) }
        } else {
          safeResolve { promise.reject("ATTEST_FAILED", "No attestation returned") }
        }
      }
    }

    AsyncFunction("generateAssertion") { (keyId: String, clientDataHash: String, promise: Promise) in
      guard #available(iOS 14.0, *) else {
        promise.reject("UNSUPPORTED", "App Attest requires iOS 14+")
        return
      }
      guard let hashData = Data(base64Encoded: clientDataHash) else {
        promise.reject("INVALID_HASH", "clientDataHash must be base64-encoded")
        return
      }
      DCAppAttestService.shared.generateAssertion(keyId, clientDataHash: hashData) { assertion, error in
        if let error = error {
          promise.reject("ASSERTION_FAILED", error.localizedDescription)
        } else if let assertion = assertion {
          promise.resolve(assertion.base64EncodedString())
        } else {
          promise.reject("ASSERTION_FAILED", "No assertion returned")
        }
      }
    }
  }
}
