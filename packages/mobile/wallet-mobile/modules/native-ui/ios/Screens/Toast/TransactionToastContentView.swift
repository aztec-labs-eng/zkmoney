import SwiftUI

enum TransactionToastStatus: String {
    case loading
    case success
    case error
}

/// Bottom-anchored transaction toast. Pops up after the confirm sheet hands off
/// at signature and tracks the detached tx: a spinner + live text while it
/// proves/sends, then a success check (auto-dismissed by the React controller
/// after 5s) or a failure X. Visibility + status + copy are pushed from React;
/// this view only renders and animates.
struct TransactionToastCard: View {
    let status: TransactionToastStatus
    let message: String

    var body: some View {
        HStack(spacing: 12) {
            icon
                .frame(width: 24, height: 24)
            Text(message)
                .font(.scaledInter(14, weight: .medium, relativeTo: .subheadline))
                .foregroundColor(AppTheme.primaryText)
                .lineLimit(2)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .background(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .fill(AppTheme.sheetSurface)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(Color.white.opacity(0.08), lineWidth: 1)
        )
        .shadow(color: Color.black.opacity(0.35), radius: 24, x: 0, y: 8)
        .padding(.horizontal, 16)
    }

    @ViewBuilder
    private var icon: some View {
        switch status {
        case .loading:
            RotatingSpinnerIcon(size: 22, color: .white)
        case .success:
            statusBadge(color: AppTheme.accentGreen, symbol: "checkmark")
        case .error:
            statusBadge(color: AppTheme.accentPink, symbol: "xmark")
        }
    }

    private func statusBadge(color: Color, symbol: String) -> some View {
        ZStack {
            Circle().fill(color)
            Image(systemName: symbol)
                .font(.system(size: 12, weight: .bold))
                .foregroundColor(.black)
        }
    }
}

struct TransactionToastContentView: View {
    @ObservedObject var viewModel: TransactionToastViewModel

    var body: some View {
        ZStack(alignment: .bottom) {
            // Non-interactive scrim-free layer: the toast floats over the tab
            // bar without blocking touches (pointerEvents handled on the RN side).
            if viewModel.visible {
                TransactionToastCard(
                    status: TransactionToastStatus(rawValue: viewModel.status) ?? .loading,
                    message: viewModel.message
                )
                .padding(.bottom, 12)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
        .colorScheme(.dark)
        .animation(.easeInOut(duration: 0.25), value: viewModel.visible)
        .animation(.easeInOut(duration: 0.2), value: viewModel.status)
    }
}

// MARK: - Preview

private struct TransactionToastPreviewHost: View {
    let status: TransactionToastStatus
    let message: String

    var body: some View {
        ZStack {
            AppTheme.backgroundGradient.ignoresSafeArea()
            TransactionToastCard(status: status, message: message)
                .frame(maxHeight: .infinity, alignment: .bottom)
                .padding(.bottom, 40)
        }
    }
}

#Preview("Loading") {
    TransactionToastPreviewHost(status: .loading, message: "Generating proof…")
}

#Preview("Success") {
    TransactionToastPreviewHost(status: .success, message: "Payment sent")
}

#Preview("Error") {
    TransactionToastPreviewHost(status: .error, message: "Payment failed")
}
