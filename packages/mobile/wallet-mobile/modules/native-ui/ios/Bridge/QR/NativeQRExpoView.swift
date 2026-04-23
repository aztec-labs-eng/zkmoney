import ExpoModulesCore
import SwiftUI

final class QRViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var userName: String = ""
    @Published var userHandle: String = ""
    @Published var payload: String = ""
    @Published var displayLabel: String? = nil
}

struct NativeQRContentView: View {
    @ObservedObject var viewModel: QRViewModel
    var onBack: () -> Void
    var onHelp: () -> Void
    var onShare: () -> Void
    var onScan: () -> Void

    var body: some View {
        QRCodeView(
            userName: viewModel.userName,
            userHandle: viewModel.userHandle,
            payload: viewModel.payload,
            displayLabel: viewModel.displayLabel,
            onBack: onBack,
            onHelp: onHelp,
            onShare: onShare,
            onScan: onScan
        )
        .opacity(viewModel.visible ? 1 : 0)
        .allowsHitTesting(viewModel.visible)
    }
}

public final class NativeQRExpoView: ExpoView {
    private var hostingController: UIHostingController<NativeQRContentView>?
    let viewModel = QRViewModel()

    let onBack = EventDispatcher()
    let onHelp = EventDispatcher()
    let onShare = EventDispatcher()
    let onScan = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = NativeQRContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onHelp: { [weak self] in self?.onHelp() },
                onShare: { [weak self] in self?.onShare() },
                onScan: { [weak self] in self?.onScan() }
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
