import Foundation

/// Which of the page's requests may ask for a passkey's signature, read from the `signing.json`
/// that the page's build writes beside the page (`signedRequests` in its protocol,
/// internal-docs/mobile/README.md, "Signing a payment").
struct SigningPolicy: Decodable {
  private let requests: [String: Entry]

  /// A request whose every call signs, or a flow's action request whose one action signs.
  private enum Entry: Decodable {
    case every
    case action(String)

    init(from decoder: Decoder) throws {
      let value = try decoder.singleValueContainer()
      if let action = try? value.decode(String.self) {
        self = .action(action)
      } else if try value.decode(Bool.self) {
        self = .every
      } else {
        throw DecodingError.dataCorruptedError(
          in: value, debugDescription: "an entry is true or the action that signs")
      }
    }
  }

  init(from decoder: Decoder) throws {
    requests = try decoder.singleValueContainer().decode([String: Entry].self)
  }

  /// Whether `method` may ask for a signature with `params`, the request's params as JSON. An
  /// action request may only for the action its entry names, so its other actions open no window.
  func signs(_ method: String, params: String) -> Bool {
    switch requests[method] {
    case .every:
      return true
    case .action(let action):
      let fields = try? JSONSerialization.jsonObject(with: Data(params.utf8)) as? [String: Any]
      return fields?["action"] as? String == action
    case nil:
      return false
    }
  }

  /// Nil when the app was built without the page, or with a page whose file is not this shape.
  /// No request may sign then.
  static let bundled: SigningPolicy? = {
    guard let file = EnginePageScheme.bundled?.appendingPathComponent("signing.json") else {
      return nil
    }
    do {
      return try JSONDecoder().decode(SigningPolicy.self, from: Data(contentsOf: file))
    } catch {
      #if DEBUG
      NSLog("[wallet page] signing.json: %@", String(describing: error))
      #endif
      return nil
    }
  }()
}
