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

// MARK: - Preview

#Preview("Dismissable") {
    let vm = ErrorScreenViewModel()
    vm.primaryText = "Something went wrong"
    vm.secondaryText = "We couldn't complete your request. Please try again."
    vm.buttonLabel = "Try again"
    vm.dismissable = true
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ErrorScreenContentView(
            viewModel: vm,
            onAction: { print("action") },
            onDismiss: { print("dismiss") }
        )
    }
}

#Preview("Non-Dismissable") {
    let vm = ErrorScreenViewModel()
    vm.primaryText = "Network unavailable"
    vm.secondaryText = "Please check your connection and try again."
    vm.buttonLabel = "Retry"
    vm.dismissable = false
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ErrorScreenContentView(
            viewModel: vm,
            onAction: { print("action") },
            onDismiss: { print("dismiss") }
        )
    }
}
