import XCTest
@testable import NativeUIKit
import SwiftUI

/// Focused checks on the design-system foundations: resource resolution, font
/// registration, and the semantic color tokens the whole UI is built on.
final class FoundationsTests: XCTestCase {
    func testModuleBundleCarriesResources() {
        XCTAssertEqual(NativeUIBundle.bundle, Bundle.module)
        XCTAssertNotNil(NativeUIBundle.bundle.url(forResource: "Sen-VariableFont", withExtension: "ttf"))
        XCTAssertNotNil(NativeUIBundle.bundle.url(forResource: "Inter-VariableFont", withExtension: "ttf"))
        XCTAssertNotNil(NativeUIBundle.bundle.url(forResource: "generating-zk-proof", withExtension: "json"))
    }

    func testFontRegistrationResolvesFamilies() {
        FontLoader.register()
        XCTAssertNotNil(UIFont(name: "Sen-Regular", size: 16), "Sen must register from the module bundle")
        XCTAssertNotNil(UIFont(name: "Inter-Regular", size: 16), "Inter must register from the module bundle")
    }

    func testAssetCatalogImagesResolve() {
        for name in ["bold-logo", "privacy-shield-eye", "icon-qr-code-line"] {
            XCTAssertNotNil(
                UIImage(named: name, in: NativeUIBundle.bundle, compatibleWith: nil),
                "imageset \(name) must resolve from the module bundle"
            )
        }
    }

    func testCoreThemeTokens() {
        XCTAssertEqual(UIColor(AppTheme.background).hexString, "#181818")
        XCTAssertEqual(UIColor(AppTheme.sheetSurface).hexString, "#212121")
        XCTAssertEqual(UIColor(AppTheme.cardGradientStart).hexString, "#A000FF")
        XCTAssertEqual(UIColor(AppTheme.cardGradientEnd).hexString, "#0099FF")
        XCTAssertEqual(UIColor(AppTheme.secondaryText).hexString, "#BFC2D7")
        XCTAssertEqual(UIColor(AppTheme.primaryText).hexString, "#FDFDFD")
        XCTAssertEqual(UIColor(AppTheme.accentGold).hexString, "#EED04E")
        XCTAssertEqual(UIColor(AppTheme.accentGreen).hexString, "#56E79D")
        XCTAssertEqual(UIColor(AppTheme.accentPink).hexString, "#FE708B")
    }
}

private extension UIColor {
    /// Uppercase #RRGGBB of the sRGB components (alpha ignored).
    var hexString: String {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        getRed(&r, green: &g, blue: &b, alpha: &a)
        return String(format: "#%02X%02X%02X", Int(round(r * 255)), Int(round(g * 255)), Int(round(b * 255)))
    }
}
