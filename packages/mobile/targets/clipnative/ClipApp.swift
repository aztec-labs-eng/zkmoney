import SwiftUI
import UIKit

// A native App Clip with no React Native: the wallet page in the module's hidden web view, and a
// SwiftUI screen that shows what the page reports. The spike measures its size; it draws no flow.

@main
final class ClipAppDelegate: UIResponder, UIApplicationDelegate {}

@MainActor
final class ClipSceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?
  private var host: EngineHost?
  private let model = ClipModel()

  func scene(
    _ scene: UIScene, willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let scene = scene as? UIWindowScene else { return }
    let window = UIWindow(windowScene: scene)
    window.rootViewController = UIHostingController(rootView: ClipView(model: model))
    window.makeKeyAndVisible()
    self.window = window
    model.invocation = connectionOptions.userActivities.first?.webpageURL
    guard let page = EnginePageScheme.remote ?? EnginePageScheme.bundled else {
      model.status = "This build has no wallet page."
      return
    }
    let host = EngineHost(window: window, page: page)
    host.onState = { [model] json in model.update(json) }
    self.host = host
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    model.invocation = userActivity.webpageURL
  }
}

@MainActor
final class ClipModel: ObservableObject {
  @Published var status = "Loading zk.money…"
  @Published var invocation: URL?

  /// The page's `EngineState`, as JSON, or nil when its process ended.
  func update(_ json: String?) {
    guard let json,
      let state = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any]
    else {
      status = "Loading zk.money…"
      return
    }
    status = (state["status"] as? String) ?? "unknown"
  }
}

struct ClipView: View {
  @ObservedObject var model: ClipModel

  var body: some View {
    VStack(spacing: 12) {
      Text("zk.money").font(.largeTitle.bold())
      Text(model.status).font(.body)
      if let invocation = model.invocation {
        Text(invocation.absoluteString).font(.footnote).lineLimit(2)
      }
    }
    .padding()
  }
}
