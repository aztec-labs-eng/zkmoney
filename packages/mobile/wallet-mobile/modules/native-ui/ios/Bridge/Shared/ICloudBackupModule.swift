import ExpoModulesCore
import Foundation

/// Reusable, payload-agnostic iCloud backup capability (Unit 3 / R10–R12).
///
/// Stores two objects per opaque `name`: an archive (`.bin`) and an
/// authenticated sidecar (`.meta`). The sidecar is the commit point — the JS
/// layer (Unit 4) seals it with a digest of the archive so a half-written pair
/// is detectable. Objects live OUTSIDE the container's `Documents/` directory
/// (under `Backups/`) so they are not exposed in the user-facing Files app.
///
/// Writes go through `NSFileCoordinator` with a same-container temp file +
/// atomic replace (a cross-volume rename is not atomic). This module is
/// transport only: it never decrypts or interprets the bytes.
public class ICloudBackupModule: Module {
  private let subdir = "Backups"
  private let archiveExt = "bin"
  private let sidecarExt = "meta"

  private struct ICloudError: Error { let code: String; let message: String }

  public func definition() -> ModuleDefinition {
    Name("ICloudBackup")

    AsyncFunction("isICloudAvailable") { (promise: Promise) in
      DispatchQueue.global().async {
        // url(forUbiquityContainerIdentifier:) is blocking and provisions the
        // container on first call — never run it on the main thread.
        let available = FileManager.default.url(forUbiquityContainerIdentifier: nil) != nil
        promise.resolve(available)
      }
    }

    AsyncFunction("writePair") {
      (name: String, archiveB64: String, sidecarB64: String, promise: Promise) in
      DispatchQueue.global().async {
        guard let archiveData = Data(base64Encoded: archiveB64),
          let sidecarData = Data(base64Encoded: sidecarB64)
        else {
          promise.reject("IO_ERROR", "payloads must be base64-encoded")
          return
        }
        do {
          // Archive first, sidecar last as the commit point.
          try self.coordinatedReplace(at: try self.objectURL(name, self.archiveExt), with: archiveData)
          try self.coordinatedReplace(at: try self.objectURL(name, self.sidecarExt), with: sidecarData)
          promise.resolve(nil)
        } catch let e as ICloudError {
          promise.reject(e.code, e.message)
        } catch {
          promise.reject(self.cocoaCode(error), error.localizedDescription)
        }
      }
    }

    AsyncFunction("read") { (name: String, kind: String, promise: Promise) in
      DispatchQueue.global().async {
        let ext = kind == "sidecar" ? self.sidecarExt : self.archiveExt
        do {
          let url = try self.objectURL(name, ext)
          if let status = try? url.resourceValues(forKeys: [.ubiquitousItemDownloadingStatusKey])
            .ubiquitousItemDownloadingStatus, status == .notDownloaded
          {
            promise.reject("NOT_DOWNLOADED", "item is not yet downloaded from iCloud")
            return
          }
          var data: Data?
          var coordError: NSError?
          NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &coordError) { u in
            data = try? Data(contentsOf: u)
          }
          if let coordError = coordError { throw coordError }
          guard let data = data else {
            promise.reject("NOT_FOUND", "no object for this name")
            return
          }
          promise.resolve(data.base64EncodedString())
        } catch let e as ICloudError {
          promise.reject(e.code, e.message)
        } catch {
          promise.reject(self.cocoaCode(error), error.localizedDescription)
        }
      }
    }

    AsyncFunction("getDownloadingStatus") { (name: String, promise: Promise) in
      DispatchQueue.global().async {
        do {
          let url = try self.objectURL(name, self.archiveExt)
          let values = try url.resourceValues(forKeys: [.ubiquitousItemDownloadingStatusKey])
          switch values.ubiquitousItemDownloadingStatus {
          case .some(.current), .some(.downloaded):
            promise.resolve("current")
          default:
            promise.resolve("not-downloaded")
          }
        } catch let e as ICloudError {
          promise.reject(e.code, e.message)
        } catch {
          promise.reject("NOT_FOUND", error.localizedDescription)
        }
      }
    }

    AsyncFunction("startDownloading") { (name: String, promise: Promise) in
      DispatchQueue.global().async {
        do {
          try FileManager.default.startDownloadingUbiquitousItem(at: try self.objectURL(name, self.archiveExt))
          if let sidecar = try? self.objectURL(name, self.sidecarExt) {
            try? FileManager.default.startDownloadingUbiquitousItem(at: sidecar)
          }
          promise.resolve(nil)
        } catch let e as ICloudError {
          promise.reject(e.code, e.message)
        } catch {
          promise.reject("IO_ERROR", error.localizedDescription)
        }
      }
    }

    AsyncFunction("stat") { (name: String, promise: Promise) in
      DispatchQueue.global().async {
        do {
          let url = try self.objectURL(name, self.archiveExt)
          let exists = FileManager.default.fileExists(atPath: url.path)
          var size = 0
          if exists, let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
            let n = attrs[.size] as? NSNumber
          {
            size = n.intValue
          }
          promise.resolve(["exists": exists, "sizeBytes": size])
        } catch let e as ICloudError {
          promise.reject(e.code, e.message)
        } catch {
          promise.reject("IO_ERROR", error.localizedDescription)
        }
      }
    }

    AsyncFunction("delete") { (name: String, promise: Promise) in
      DispatchQueue.global().async {
        do {
          for ext in [self.archiveExt, self.sidecarExt] {
            let url = try self.objectURL(name, ext)
            var coordError: NSError?
            NSFileCoordinator().coordinate(writingItemAt: url, options: .forDeleting, error: &coordError) { u in
              try? FileManager.default.removeItem(at: u)
            }
            if let coordError = coordError { throw coordError }
          }
          promise.resolve(nil)
        } catch let e as ICloudError {
          promise.reject(e.code, e.message)
        } catch {
          promise.reject("IO_ERROR", error.localizedDescription)
        }
      }
    }

    // Delete the entire Backups/ directory in this build's container (R15).
    // Path-based, so it needs no archive name / master secret — this avoids the
    // biometric prompt and the orphan risk of name-derived deletion on reset.
    AsyncFunction("deleteAll") { (promise: Promise) in
      DispatchQueue.global().async {
        guard let container = FileManager.default.url(forUbiquityContainerIdentifier: nil) else {
          promise.reject("NOT_AVAILABLE", "iCloud is unavailable or not signed in")
          return
        }
        let dir = container.appendingPathComponent(self.subdir, isDirectory: true)
        guard FileManager.default.fileExists(atPath: dir.path) else {
          promise.resolve(nil)  // nothing to delete
          return
        }
        var coordError: NSError?
        NSFileCoordinator().coordinate(writingItemAt: dir, options: .forDeleting, error: &coordError) { u in
          try? FileManager.default.removeItem(at: u)
        }
        if let coordError = coordError {
          promise.reject("IO_ERROR", coordError.localizedDescription)
          return
        }
        promise.resolve(nil)
      }
    }
  }

  // MARK: - Helpers

  /// Resolves `<ubiquity-container>/Backups/<name>.<ext>`, creating `Backups/`
  /// if needed. Throws NOT_AVAILABLE when iCloud is unavailable / not signed in.
  ///
  /// Passing `nil` resolves the FIRST container in *this build's* entitlements.
  /// Debug and Release ship different `*.entitlements` (Debug →
  /// `iCloud.xyz.obsidion.mobile.debug`, Release → `iCloud.xyz.obsidion.mobile`),
  /// so a Debug binary can only reach the debug container and physically cannot
  /// touch a production archive — build-variant isolation with no code branch.
  private func objectURL(_ name: String, _ ext: String) throws -> URL {
    guard let container = FileManager.default.url(forUbiquityContainerIdentifier: nil) else {
      throw ICloudError(code: "NOT_AVAILABLE", message: "iCloud is unavailable or not signed in")
    }
    let dir = container.appendingPathComponent(subdir, isDirectory: true)
    if !FileManager.default.fileExists(atPath: dir.path) {
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }
    return dir.appendingPathComponent(name).appendingPathExtension(ext)
  }

  /// Coordinated atomic replace: write to a temp file in the SAME container
  /// directory (so the swap is a same-volume rename), then `replaceItemAt`
  /// inside an `NSFileCoordinator` write. Data-protection is set best-effort.
  private func coordinatedReplace(at url: URL, with data: Data) throws {
    let tmp = url.deletingLastPathComponent().appendingPathComponent(".tmp-\(UUID().uuidString)")
    try data.write(to: tmp, options: .atomic)
    try? (tmp as NSURL).setResourceValue(
      URLFileProtection.completeUntilFirstUserAuthentication, forKey: .fileProtectionKey)

    var coordError: NSError?
    var opError: Error?
    NSFileCoordinator().coordinate(writingItemAt: url, options: .forReplacing, error: &coordError) { dest in
      do {
        if FileManager.default.fileExists(atPath: dest.path) {
          _ = try FileManager.default.replaceItemAt(dest, withItemAt: tmp)
        } else {
          try FileManager.default.moveItem(at: tmp, to: dest)
        }
      } catch {
        opError = error
      }
    }
    try? FileManager.default.removeItem(at: tmp)
    if let coordError = coordError { throw coordError }
    if let opError = opError { throw opError }
  }

  private func cocoaCode(_ error: Error) -> String {
    let ns = error as NSError
    guard ns.domain == NSCocoaErrorDomain else { return "IO_ERROR" }
    switch ns.code {
    case NSFileWriteOutOfSpaceError: return "QUOTA_FULL"
    case NSFileNoSuchFileError, NSFileReadNoSuchFileError: return "NOT_FOUND"
    default: return "IO_ERROR"
    }
  }
}
