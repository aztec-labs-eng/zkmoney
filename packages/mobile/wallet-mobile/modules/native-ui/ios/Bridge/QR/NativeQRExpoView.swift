import ExpoModulesCore
import SwiftUI

final class QRViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var payload: String = ""
    @Published var displayLabel: String? = nil
}

struct NativeQRContentView: View {
    @ObservedObject var viewModel: QRViewModel
    var onDismiss: () -> Void
    var onShare: () -> Void
    var onCopy: () -> Void
    var onScanResult: (String) -> Void

    var body: some View {
        QRCodeView(
            visible: viewModel.visible,
            payload: viewModel.payload,
            displayLabel: viewModel.displayLabel,
            onDismiss: onDismiss,
            onShare: onShare,
            onCopy: onCopy,
            onScanResult: onScanResult
        )
    }
}

public final class NativeQRExpoView: ExpoView {
    private var hostingController: UIHostingController<NativeQRContentView>?
    let viewModel = QRViewModel()

    let onBack = EventDispatcher()
    let onShare = EventDispatcher()
    let onCopy = EventDispatcher()
    let onScanResult = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = NativeQRContentView(
                viewModel: viewModel,
                onDismiss: { [weak self] in self?.onBack() },
                onShare: { [weak self] in self?.onShare() },
                onCopy: { [weak self] in self?.onCopy() },
                onScanResult: { [weak self] payload in
                    self?.onScanResult(["payload": payload])
                }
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
