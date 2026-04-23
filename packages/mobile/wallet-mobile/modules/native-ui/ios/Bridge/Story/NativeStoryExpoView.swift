import ExpoModulesCore
import SwiftUI

final class StoryViewModel: ObservableObject {
    @Published var isActive: Bool = false
}

struct NativeStoryContentView: View {
    @ObservedObject var viewModel: StoryViewModel
    var onExit: () -> Void
    var onComplete: () -> Void

    var body: some View {
        StoryReelView(
            slides: StorySlide.onboardingReel,
            isActive: viewModel.isActive,
            onExit: onExit,
            onComplete: onComplete
        )
        .opacity(viewModel.isActive ? 1 : 0)
        .allowsHitTesting(viewModel.isActive)
    }
}

public final class NativeStoryExpoView: ExpoView {
    private var hostingController: UIHostingController<NativeStoryContentView>?
    let viewModel = StoryViewModel()

    let onExit = EventDispatcher()
    let onComplete = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = NativeStoryContentView(
                viewModel: viewModel,
                onExit: { [weak self] in self?.onExit() },
                onComplete: { [weak self] in self?.onComplete() }
            )
            let hc = UIHostingController(rootView: contentView)
            hc.view.backgroundColor = .clear
            addSubview(hc.view)
            hc.view.translatesAutoresizingMaskIntoConstraints = false
            NSLayoutConstraint.activate([
                hc.view.topAnchor.constraint(equalTo: topAnchor),
                hc.view.bottomAnchor.constraint(equalTo: bottomAnchor),
                hc.view.leadingAnchor.constraint(equalTo: leadingAnchor),
                hc.view.trailingAnchor.constraint(equalTo: trailingAnchor),
            ])
            hostingController = hc

            if let parentVC = self.parentViewController {
                parentVC.addChild(hc)
                hc.didMove(toParent: parentVC)
            }
        }
    }
}
