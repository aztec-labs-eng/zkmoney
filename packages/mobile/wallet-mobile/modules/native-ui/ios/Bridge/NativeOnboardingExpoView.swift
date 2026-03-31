import ExpoModulesCore
import SwiftUI

class OnboardingViewModel: ObservableObject {
    @Published var step: String = "splash"
    @Published var isCreating: Bool = false
    @Published var creationStatus: String = ""
    @Published var creationError: String = ""
    @Published var tagInput: String = ""
    @Published var tagError: String = ""
    @Published var isRegistering: Bool = false
}

public final class NativeOnboardingExpoView: ExpoView {
    private var hostingController: UIHostingController<OnboardingContentView>?
    let viewModel = OnboardingViewModel()

    let onNext = EventDispatcher()
    let onSkip = EventDispatcher()
    let onCreateAccount = EventDispatcher()
    let onClaimTag = EventDispatcher()
    let onTagInputChanged = EventDispatcher()
    let onMaybeLater = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = OnboardingContentView(
                viewModel: viewModel,
                onNext: { [weak self] in self?.onNext() },
                onSkip: { [weak self] in self?.onSkip() },
                onCreateAccount: { [weak self] in self?.onCreateAccount() },
                onClaimTag: { [weak self] in self?.onClaimTag(["tag": self?.viewModel.tagInput ?? ""]) },
                onTagInputChanged: { [weak self] text in self?.onTagInputChanged(["text": text]) },
                onMaybeLater: { [weak self] in self?.onMaybeLater() }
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
