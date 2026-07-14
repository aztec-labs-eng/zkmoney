import Foundation

enum NativeUIBundle {
    static let bundle: Bundle = {
        let candidates = [
            Bundle.main.url(forResource: "NativeUI", withExtension: "bundle").flatMap(Bundle.init),
            Bundle(for: NativeHomeExpoView.self),
            Bundle.main,
        ]
        return candidates.compactMap { $0 }.first ?? Bundle.main
    }()
}
