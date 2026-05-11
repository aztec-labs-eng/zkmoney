import SwiftUI

/// Bridge wrapper that adapts the `ErrorScreenViewModel` (driven by
/// React Native via Expo Module props) to the pure-SwiftUI `ErrorStateView`.
/// `dismissable` gates whether the close affordance renders, mirroring the
/// SwiftUI-direct `onDismiss != nil` semantics from the JS side.
struct ErrorScreenContentView: View {
    @ObservedObject var viewModel: ErrorScreenViewModel
    var onAction: () -> Void
    var onDismiss: () -> Void

    var body: some View {
        ErrorStateView(
            primaryText: viewModel.primaryText,
            secondaryText: viewModel.secondaryText,
            buttonLabel: viewModel.buttonLabel,
            onAction: onAction,
            onDismiss: viewModel.dismissable ? onDismiss : nil
        )
    }
}
