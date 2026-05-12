import ExpoModulesCore
import SwiftUI

class ClaimPaylinkViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var step: String = "input"
    @Published var parsedAmount: String = ""
    @Published var parsedType: String = ""
    @Published var provingStage: String = ""
    @Published var provingElapsed: Int = 0
    @Published var errorMessage: String = ""
    @Published var hasCachedProof: Bool = false
    @Published var cachedEmail: String = ""
}

public final class NativeClaimPaylinkExpoView: ExpoView {
    private var hostingController: UIHostingController<ClaimPaylinkContentView>?
    let viewModel = ClaimPaylinkViewModel()

    let onBack = EventDispatcher()
    let onUrlPasted = EventDispatcher()
    let onClaimDirect = EventDispatcher()
    let onClaimCached = EventDispatcher()
    let onClaimWithApple = EventDispatcher()
    let onClaimWithGoogle = EventDispatcher()
    let onCancelClaim = EventDispatcher()
    let onDone = EventDispatcher()
    let onRetry = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = ClaimPaylinkContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onUrlPasted: { [weak self] url in
                    self?.onUrlPasted(["url": url])
                },
                onClaimDirect: { [weak self] in self?.onClaimDirect() },
                onClaimCached: { [weak self] in self?.onClaimCached() },
                onClaimWithApple: { [weak self] in self?.onClaimWithApple() },
                onClaimWithGoogle: { [weak self] in self?.onClaimWithGoogle() },
                onCancelClaim: { [weak self] in self?.onCancelClaim() },
                onDone: { [weak self] in self?.onDone() },
                onRetry: { [weak self] in self?.onRetry() }
            )
            let hc = UIHostingController(rootView: contentView)
            hc.view.backgroundColor = .clear
            hc.view.isUserInteractionEnabled = true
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
