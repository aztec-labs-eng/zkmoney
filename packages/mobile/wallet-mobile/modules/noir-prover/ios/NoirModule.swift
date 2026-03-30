import Foundation
import React
import Swoir
import SwoirCore
import Swoirenberg

extension String {
    var hexadecimal: Data? {
        var data = Data(capacity: count / 2)

        let regex = try! NSRegularExpression(pattern: "[0-9a-f]{1,2}", options: .caseInsensitive)
        regex.enumerateMatches(in: self, range: NSRange(startIndex..., in: self)) { match, _, _ in
            let byteString = (self as NSString).substring(with: match!.range)
            let num = UInt8(byteString, radix: 16)!
            data.append(num)
        }

        guard data.count > 0 else { return nil }

        return data
    }
}

extension Data {
    struct HexEncodingOptions: OptionSet {
        let rawValue: Int
        static let upperCase = HexEncodingOptions(rawValue: 1 << 0)
    }

    func hexEncodedString(options: HexEncodingOptions = []) -> String {
        let format = options.contains(.upperCase) ? "%02hhX" : "%02hhx"
        return self.map { String(format: format, $0) }.joined()
    }
}

enum CircuitError: Error {
  case unableToInitiateCircuit
  case undefinedCircuit
}

@objc(NoirModule)
class NoirModule: NSObject {
  var swoir = Swoir(backend: Swoirenberg.self)
  var circuits: [String: Circuit] = [:]

  private func processInputsReplaceEmptyStrings(_ inputs: [String: Any]) -> [String: Any] {
    var processedInputs: [String: Any] = [:]

    for (key, value) in inputs {
      if let arrayValue = value as? [Any] {
        processedInputs[key] = processArray(arrayValue)
      } else if let dictValue = value as? [String: Any] {
        processedInputs[key] = processInputsReplaceEmptyStrings(dictValue)
      } else {
        processedInputs[key] = value
      }
    }

    return processedInputs
  }

  private func processArray(_ array: [Any]) -> [Any] {
    var elementSize = 0
    return array.map { element in
      if let stringElement = element as? String {
        if !stringElement.isEmpty && elementSize == 0 {
          elementSize = stringElement.count
        }
        return stringElement.isEmpty ? repeatElement("\0", count: elementSize).joined() : stringElement
      } else if let arrayElement = element as? [Any] {
        return processArray(arrayElement)
      } else if let dictElement = element as? [String: Any] {
        return processInputsReplaceEmptyStrings(dictElement)
      } else {
        return element
      }
    }
  }

  func loadCircuit(circuitData: Data, size: UInt32?, lowMemoryMode: Bool = false) throws -> String {
    do {
      let rawFreeDiskSpace = getFreeDiskSpace()
      let oneGB: UInt64 = 1024 * 1024 * 1024
      let freeDiskSpace = lowMemoryMode && rawFreeDiskSpace > oneGB ? rawFreeDiskSpace - oneGB : 0
      let circuit = try swoir.createCircuit(manifest: circuitData, size: size, lowMemoryMode: lowMemoryMode && freeDiskSpace > 0, storageCap: freeDiskSpace)
      let id = circuit.manifest.hash.description
      circuits[id] = circuit
      return id
    } catch {
      print("Error", error)
      throw CircuitError.unableToInitiateCircuit
    }
  }

  func getLocalSrsPath() -> String? {
    let path = Bundle.main.path(forResource: "srs_21.local", ofType: nil)
    return path
  }

  func getFreeDiskSpace() -> UInt64 {
    do {
      let fileURL = URL(fileURLWithPath: NSHomeDirectory() as String)
      let values = try fileURL.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
      if let capacity = values.volumeAvailableCapacityForImportantUsage {
        return UInt64(capacity)
      }
    } catch {
      print("Error retrieving disk space: \(error.localizedDescription)")
    }
    return 0
  }

  @objc(setupCircuit:size:lowMemoryMode:resolve:reject:)
  func setupCircuit(_ circuitData: String, size: Int, lowMemoryMode: Bool = false, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .userInitiated).async {
      autoreleasepool {
        do {
          let circuitId = try self.loadCircuit(circuitData: circuitData.data(using: .utf8)!, size: UInt32(size), lowMemoryMode: lowMemoryMode)
          guard let circuit = self.circuits[circuitId] else {
            DispatchQueue.main.async {
              reject("CIRCUIT_SETUP_ERROR", "Failed to load circuit", CircuitError.undefinedCircuit)
            }
            return
          }

          let localSrs = self.getLocalSrsPath()

          try circuit.setupSrs(srs_path: localSrs)

          DispatchQueue.main.async {
            resolve(["circuitId": circuitId])
          }
        } catch {
          print("Error", error)
          DispatchQueue.main.async {
            reject("CIRCUIT_SETUP_ERROR", "Error setting up the circuit", error)
          }
        }
      }
    }
  }

  @objc(prove:circuitId:vk:resolve:reject:)
  func prove(_ inputs: [String: Any], circuitId: String, vk: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard let circuit = circuits[circuitId] else {
      reject("PROOF_GENERATION_ERROR", "Circuit not found", CircuitError.undefinedCircuit)
      return
    }

    DispatchQueue.global(qos: .userInitiated).async {
      autoreleasepool {
        do {
          let start = DispatchTime.now()

          let vkeyData = vk.hexadecimal
          if vkeyData == nil {
            DispatchQueue.main.async {
              reject("PROOF_GENERATION_ERROR", "Invalid vk format", nil)
            }
            return
          }

          let processedInputs = self.processInputsReplaceEmptyStrings(inputs)

          let proof = try circuit.prove(processedInputs, proof_type: "ultra_honk", vkey: vkeyData)

          let end = DispatchTime.now()
          let nanoTime = end.uptimeNanoseconds - start.uptimeNanoseconds
          let timeInterval = Double(nanoTime) / 1_000_000
          print("Proof generation time: \(timeInterval) ms")

          let hexProof = proof.hexEncodedString()

          DispatchQueue.main.async {
            resolve(["proof": hexProof])
          }
        } catch {
          print("Error", error)
          DispatchQueue.main.async {
            reject("PROOF_GENERATION_ERROR", "Error generating the proof", error)
          }
        }
      }
    }
  }

  @objc(verify:circuitId:vk:resolve:reject:)
  func verify(_ proof: String, circuitId: String, vk: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard let circuit = circuits[circuitId] else {
      reject("PROOF_VERIFICATION_ERROR", "Circuit not found", CircuitError.undefinedCircuit)
      return
    }

    DispatchQueue.global(qos: .userInitiated).async {
      autoreleasepool {
        do {
          guard let proofData = proof.hexadecimal else {
            DispatchQueue.main.async {
              reject("PROOF_VERIFICATION_ERROR", "Invalid proof format", nil)
            }
            return
          }

          let vkeyData = vk.hexadecimal
          if vkeyData == nil {
            DispatchQueue.main.async {
              reject("PROOF_VERIFICATION_ERROR", "Invalid vk format", nil)
            }
            return
          }

          let verified = try circuit.verify(proofData, vkey: vkeyData)

          DispatchQueue.main.async {
            resolve(["verified": verified])
          }
        } catch {
          print("Error", error)
          DispatchQueue.main.async {
            reject("PROOF_VERIFICATION_ERROR", "Error verifying the proof", error)
          }
        }
      }
    }
  }

  @objc(execute:circuitId:resolve:reject:)
  func execute(_ inputs: [String: Any], circuitId: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard let circuit = circuits[circuitId] else {
      reject("CIRCUIT_EXECUTION_ERROR", "Circuit not found", CircuitError.undefinedCircuit)
      return
    }

    DispatchQueue.global(qos: .userInitiated).async {
      autoreleasepool {
        do {
          let processedInputs = self.processInputsReplaceEmptyStrings(inputs)
          let witness = try circuit.execute(processedInputs)
          DispatchQueue.main.async {
            resolve(["witness": witness])
          }
        } catch {
          print("Error", error)
          DispatchQueue.main.async {
            reject("CIRCUIT_EXECUTION_ERROR", "Error executing the circuit", error)
          }
        }
      }
    }
  }

  @objc(clearCircuit:resolve:reject:)
  func clearCircuit(_ circuitId: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    circuits.removeValue(forKey: circuitId)
    resolve(["success": true])
  }

  @objc(clearAllCircuits:reject:)
  func clearAllCircuits(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    circuits.removeAll()
    resolve(["success": true])
  }
}
