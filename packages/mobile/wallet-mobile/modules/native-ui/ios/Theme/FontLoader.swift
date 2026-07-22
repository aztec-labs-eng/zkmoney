import CoreText
import Foundation
import SwiftUI
import UIKit

/// Registers the bundled Sen + Inter variable fonts with CoreText so SwiftUI
/// can resolve `.font(.custom("Sen-Regular", size:))` etc. Both fonts are
/// variable-weight; we pick weights via SwiftUI's `.weight()` axis.
///
/// Safe to call `register()` more than once — subsequent calls are no-ops.
public enum FontLoader {
    private static var didRegister = false

    public static func register() {
        if didRegister { return }
        didRegister = true

        let files = ["Sen-VariableFont", "Inter-VariableFont"]
        for name in files {
            guard let url = NativeUIBundle.bundle.url(forResource: name, withExtension: "ttf") else {
                print("[FontLoader] \(name).ttf not found in bundle \(NativeUIBundle.bundle.bundlePath)")
                continue
            }
            var error: Unmanaged<CFError>?
            let ok = CTFontManagerRegisterFontsForURL(url as CFURL, .process, &error)
            if !ok {
                let msg = error?.takeRetainedValue().localizedDescription ?? "unknown"
                print("[FontLoader] failed to register \(name): \(msg)")
            }
        }

        // Self-check — if registration worked, these families should resolve.
        if UIFont(name: "Sen-Regular", size: 16) == nil {
            print("[FontLoader] Sen-Regular did NOT register; falling back to system font.")
        }
        if UIFont(name: "Inter-Regular", size: 16) == nil {
            print("[FontLoader] Inter-Regular did NOT register; falling back to system font.")
        }
    }
}

extension Font {
    /// Sen variable font, fixed size. Prefer `scaledSen` for new code so the
    /// app respects the user's iOS Dynamic Type setting. Use this only when a
    /// fixed metric is required (e.g. tabular numerics inside an amount layout).
    static func sen(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        FontLoader.register()
        return .custom("Sen-Regular", size: size).weight(weight)
    }

    /// Inter variable font, fixed size. Prefer `scaledInter` for new code.
    static func inter(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        FontLoader.register()
        return .custom("Inter-Regular", size: size).weight(weight)
    }

    /// Sen variable font, scaled with iOS Dynamic Type relative to the supplied
    /// text style. Backs the `Font.app*` semantic vocabulary in `Typography.swift`.
    static func scaledSen(
        _ size: CGFloat,
        weight: Font.Weight = .regular,
        relativeTo style: Font.TextStyle = .body
    ) -> Font {
        FontLoader.register()
        return .custom("Sen-Regular", size: size, relativeTo: style).weight(weight)
    }

    /// Inter variable font, scaled with iOS Dynamic Type relative to the supplied
    /// text style. Backs the `Font.app*` semantic vocabulary in `Typography.swift`.
    static func scaledInter(
        _ size: CGFloat,
        weight: Font.Weight = .regular,
        relativeTo style: Font.TextStyle = .body
    ) -> Font {
        FontLoader.register()
        return .custom("Inter-Regular", size: size, relativeTo: style).weight(weight)
    }
}
