import NativeUIKit
import StorybookKit
import SwiftUI

/// Catalogue host for the NativeUIKit design system. `Storybook()` gathers
/// every `#Preview` compiled into the linked NativeUIKit library at runtime,
/// so the catalogue always shows the exact component implementations the
/// production app ships — no storybook-only replicas.
@main
struct StorybookApp: App {
    init() {
        // Sen + Inter live in NativeUIKit's resource bundle and register via
        // CoreText, same as production (the pod calls this on module setup).
        FontLoader.register()
        // StorybookKit re-opens the last visited page on launch by default,
        // which makes launches non-deterministic for the CI screenshot walk
        // (and re-triggers a page that crashed the app). Always start at root.
        UserDefaults(suiteName: "jp.eure.storybook2")?.set(false, forKey: "autoOpenLastPage")
    }

    var body: some Scene {
        WindowGroup {
            Storybook()
                .preferredColorScheme(.dark) // the design system is dark-only
        }
    }
}
