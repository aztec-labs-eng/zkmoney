import UIKit

// Stubs for symbols that live in modules/native-ui/ios/Bridge/ and can't be
// vendored into the preview app (they import ExpoModulesCore). The only thing
// the non-Bridge sources reach into Bridge for is the class-based
// `Bundle(for: NativeHomeExpoView.self)` lookup inside NativeUIBundle.swift.
// Declaring the class here makes that lookup return the PreviewApp's own
// bundle, which is exactly what we want — resources resolve from Bundle.main.
class NativeHomeExpoView: UIView {}
