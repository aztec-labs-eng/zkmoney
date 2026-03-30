import SwiftUI
import UIKit

struct DisableScrollViewTouchDelayModifier: ViewModifier {
    func body(content: Content) -> some View {
        content.onAppear {
            DispatchQueue.main.async {
                disableDelaysContentTouches()
            }
        }
    }

    private func disableDelaysContentTouches() {
        guard let windowScene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
              let window = windowScene.windows.first else { return }
        disableDelay(in: window)
    }

    private func disableDelay(in view: UIView) {
        if let scrollView = view as? UIScrollView {
            scrollView.delaysContentTouches = false
        }
        for subview in view.subviews {
            disableDelay(in: subview)
        }
    }
}

extension View {
    func disableScrollViewTouchDelay() -> some View {
        modifier(DisableScrollViewTouchDelayModifier())
    }
}
