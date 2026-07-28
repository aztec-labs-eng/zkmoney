import SwiftUI

/// Persistent cross-tab migration toast — a full-width dark bar pinned below the
/// top safe-area inset (never absolute y=0). Working / signing / finishing states
/// are passive; only "confirm" is tappable and fires `onContinue`. Not dismissible.
struct MigrationToastView: View {
    @ObservedObject var viewModel: MigrationToastViewModel
    var onContinue: () -> Void = {}

    var body: some View {
        GeometryReader { geo in
            VStack(spacing: 0) {
                if viewModel.visible {
                    MigrationToastBar(
                        state: viewModel.state,
                        label: viewModel.resolvedLabel,
                        detail: viewModel.detail,
                        onContinue: onContinue
                    )
                    .padding(.horizontal, 16)
                    .padding(.top, max(geo.safeAreaInsets.top, 8) + 4)
                    .transition(.move(edge: .top).combined(with: .opacity))
                }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity)
            .animation(.easeInOut(duration: 0.2), value: viewModel.visible)
        }
        .ignoresSafeArea(.container, edges: .top)
    }
}

/// The bar itself, stateless — split out so previews can contrast states side by side.
struct MigrationToastBar: View {
    let state: String
    let label: String
    var detail: String = ""
    var onContinue: () -> Void = {}

    private var isTappable: Bool { state == "confirm" }

    var body: some View {
        if isTappable {
            Button(action: onContinue) { content }
                .buttonStyle(ScaleButtonStyle(scale: 0.97))
                .accessibilityAddTraits(.isButton)
        } else {
            content
        }
    }

    private var content: some View {
        HStack(spacing: 12) {
            leadingSlot
                .frame(width: 24, height: 24)
            VStack(alignment: .leading, spacing: 1) {
                Text(label)
                    .font(.appBodyMedium)
                    .foregroundColor(.white)
                if !detail.isEmpty {
                    Text(detail)
                        .font(.appCaptionMedium)
                        .foregroundColor(AppTheme.secondaryText)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 13)
        .background(
            RoundedRectangle(cornerRadius: 14)
                .fill(AppTheme.sheetSurface.opacity(0.96))
                .shadow(color: Color.black.opacity(0.25), radius: 12, y: 4)
        )
    }

    @ViewBuilder
    private var leadingSlot: some View {
        switch state {
        case "signing":
            Image(systemName: "key.fill")
                .font(.system(size: 13, weight: .medium))
                .foregroundColor(AppTheme.secondaryText)
        case "confirm":
            ZStack {
                Circle().fill(AppTheme.accentGreen)
                Image(systemName: "bolt.fill")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundColor(.black)
            }
        default: // working / finishing
            ProgressView()
                .tint(.white)
                .scaleEffect(0.85)
        }
    }
}


// MARK: - Previews

private func toastPreview(state: String, detail: String = "") -> some View {
    let vm = MigrationToastViewModel()
    vm.visible = true
    vm.state = state
    vm.detail = detail
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        MigrationToastView(viewModel: vm)
    }
}

#Preview("Working") { toastPreview(state: "working", detail: "Keep the app open") }

#Preview("Signing") { toastPreview(state: "signing") }

#Preview("Confirm") { toastPreview(state: "confirm") }

#Preview("Finishing") { toastPreview(state: "finishing") }

#Preview("Tappable vs passive") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack(spacing: 12) {
            MigrationToastBar(state: "working", label: "Upgrading your account…")
            MigrationToastBar(state: "signing", label: "Confirm in Passwords…")
            MigrationToastBar(state: "confirm", label: "Confirm it's you, to finish")
            MigrationToastBar(state: "finishing", label: "Finishing up — safe to leave")
        }
        .padding(.horizontal, 16)
    }
}

// Simulates a Dynamic Island inset (59pt) to check the bar clears it.
#Preview("Notch inset demo") {
    ZStack(alignment: .top) {
        AppTheme.backgroundGradient.ignoresSafeArea()
        Capsule().fill(Color.black).frame(width: 125, height: 37).padding(.top, 11)
        MigrationToastBar(state: "working", label: "Upgrading your account…")
            .padding(.horizontal, 16)
            .padding(.top, 63)
    }
}
