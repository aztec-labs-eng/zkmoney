import Foundation
import UniformTypeIdentifiers
import WebKit

/// Serves the bundled wallet page at `zkm-engine://app/`. A page loaded from a file URL gets no
/// response headers, and the page needs these to share memory between its proving threads.
final class EnginePageScheme: NSObject, WKURLSchemeHandler {
  static let scheme = "zkm-engine"
  static let host = "app"
  static let start = URL(string: "\(scheme)://\(host)/index.html")!

  private static let headers = [
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Resource-Policy": "same-origin",
  ]
  // WebKit runs a module script and compiles a wasm stream only under these types.
  private static let types = [
    "wasm": "application/wasm", "js": "text/javascript", "mjs": "text/javascript",
  ]

  /// The page at a web origin, for a build that ships without it, such as an App Clip within its
  /// size limit. Info.plist's `ZKMEnginePageURL` names it; nil when that is unset or empty. The
  /// origin must serve the cross-origin isolation headers that this handler adds to the bundled
  /// page. The bundle still holds the page's `passkey.json` and `signing.json`.
  static var remote: URL? {
    guard let text = Bundle.main.object(forInfoDictionaryKey: "ZKMEnginePageURL") as? String,
      !text.isEmpty
    else { return nil }
    return URL(string: text)
  }

  /// The page's folder in the app, nil when the app was built without it.
  static var bundled: URL? {
    Bundle.main.url(forResource: "engine-page", withExtension: nil)
  }

  private let root: URL

  init(root: URL) {
    self.root = root.standardizedFileURL
  }

  /// The file under the page's folder that `url` names, nil when it names anything else.
  func file(for url: URL) -> URL? {
    guard url.scheme == Self.scheme, url.host == Self.host else { return nil }
    let path = url.path.isEmpty || url.path == "/" ? "/index.html" : url.path
    let file = root.appendingPathComponent(String(path.dropFirst())).standardizedFileURL
    return file.path.hasPrefix(root.path + "/") ? file : nil
  }

  func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
    guard let url = task.request.url else { return }
    guard let file = file(for: url),
      let data = try? Data(contentsOf: file, options: .mappedIfSafe)
    else {
      task.didReceive(response(url, status: 404, headers: Self.headers))
      task.didFinish()
      return
    }
    let type =
      Self.types[file.pathExtension]
      ?? UTType(filenameExtension: file.pathExtension)?.preferredMIMEType
      ?? "application/octet-stream"
    var headers = Self.headers
    headers["Content-Type"] = type
    headers["Content-Length"] = String(data.count)
    task.didReceive(response(url, status: 200, headers: headers))
    task.didReceive(data)
    task.didFinish()
  }

  func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}

  private func response(_ url: URL, status: Int, headers: [String: String]) -> HTTPURLResponse {
    HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
  }
}
