import Foundation
import React
import ACVMRN

@objc(ACVMNative)
class ACVMNative: NSObject {
  @objc
  func beginExecuteUserCircuit(_ base64Acir: String, witnessJson: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .userInitiated).async {
      let result = AcvmBridge.beginExecuteUserCircuit(base64Acir: base64Acir, witnessJson: witnessJson)
      DispatchQueue.main.async { resolver(result) }
    }
  }

  @objc
  func resumeExecuteUserCircuit(_ token: String, responsesJson: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .userInitiated).async {
      let result = AcvmBridge.resumeExecuteUserCircuit(token: token, responsesJson: responsesJson)
      DispatchQueue.main.async { resolver(result) }
    }
  }

  @objc
  func executeProtocolCircuit(_ base64Acir: String, witnessJson: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .userInitiated).async {
      let result = AcvmBridge.executeProtocolCircuit(base64Acir: base64Acir, witnessJson: witnessJson)
      DispatchQueue.main.async { resolver(result) }
    }
  }

  @objc static func requiresMainQueueSetup() -> Bool { return false }
}

// Minimal Swift shim over the C ABI
enum AcvmBridge {
  static func beginExecuteUserCircuit(base64Acir: String, witnessJson: String) -> String {
    guard let acirData = Data(base64Encoded: base64Acir) else { return "{\"error\":{\"code\":\"BASE64\",\"message\":\"Invalid ACIR base64\"}}" }
    return callCFunction { acvm_begin_user(acirData.bytes, acirData.count, witnessJson) }
  }

  static func resumeExecuteUserCircuit(token: String, responsesJson: String) -> String {
    return callCFunction { acvm_resume_user(token, responsesJson) }
  }

  static func executeProtocolCircuit(base64Acir: String, witnessJson: String) -> String {
    guard let acirData = Data(base64Encoded: base64Acir) else { return "{\"error\":{\"code\":\"BASE64\",\"message\":\"Invalid ACIR base64\"}}" }
    return callCFunction { acvm_exec_protocol(acirData.bytes, acirData.count, witnessJson) }
  }

  private static func callCFunction(_ f: () -> UnsafeMutablePointer<CChar>?) -> String {
    guard let cstr = f() else { return "{\"error\":{\"code\":\"NATIVE\",\"message\":\"Null result\"}}" }
    let s = String(cString: cstr)
    acvm_free_cstr(cstr)
    return s
  }
}

private extension Data {
  var bytes: UnsafePointer<UInt8> { return withUnsafeBytes { (ptr: UnsafeRawBufferPointer) in ptr.bindMemory(to: UInt8.self).baseAddress! } }
}


