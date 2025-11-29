import Foundation
import React

@objc(NoircAbiNative)
class NoircAbiNative: NSObject {
  @objc
  func serializeWitness(_ witnessJson: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .userInitiated).async {
      let result = NoircAbiBridge.serializeWitness(witnessJson: witnessJson)
      DispatchQueue.main.async { resolver(result) }
    }
  }

  @objc
  func decodeError(_ abiJson: String, payloadJson: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .userInitiated).async {
      let result = NoircAbiBridge.decodeError(abiJson: abiJson, payloadJson: payloadJson)
      DispatchQueue.main.async { resolver(result) }
    }
  }

  @objc
  func encode(_ abiJson: String, inputsJson: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .userInitiated).async {
      let result = NoircAbiBridge.encode(abiJson: abiJson, inputsJson: inputsJson)
      DispatchQueue.main.async { resolver(result) }
    }
  }

  @objc
  func decode(_ abiJson: String, witnessJson: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .userInitiated).async {
      let result = NoircAbiBridge.decode(abiJson: abiJson, witnessJson: witnessJson)
      DispatchQueue.main.async { resolver(result) }
    }
  }

  @objc static func requiresMainQueueSetup() -> Bool { return false }
}

// Minimal Swift shim over the C ABI
enum NoircAbiBridge {
  static func serializeWitness(witnessJson: String) -> String {
    return callCFunction { noirc_abi_serialize_witness(witnessJson) }
  }

  static func decodeError(abiJson: String, payloadJson: String) -> String {
    return callCFunction { noirc_abi_decode_error(abiJson, payloadJson) }
  }

  static func encode(abiJson: String, inputsJson: String) -> String {
    return callCFunction { noirc_abi_encode(abiJson, inputsJson) }
  }

  static func decode(abiJson: String, witnessJson: String) -> String {
    return callCFunction { noirc_abi_decode(abiJson, witnessJson) }
  }

  private static func callCFunction(_ f: () -> UnsafeMutablePointer<CChar>?) -> String {
    guard let cstr = f() else { return "{\"error\":{\"code\":\"NATIVE\",\"message\":\"Null result\"}}" }
    let s = String(cString: cstr)
    noirc_abi_free_cstr(cstr)
    return s
  }
}

