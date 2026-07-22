import SwiftUI
import Combine

class EditTagSheetViewModel: ObservableObject {
    @Published var visible: Bool = false {
        didSet { if visible != oldValue { input = initialTag } }
    }
    @Published var initialTag: String = ""
    @Published var input: String = ""
    @Published var isSubmitting: Bool = false
    @Published var errorMessage: String = ""

    func setInitialTag(_ tag: String) {
        initialTag = tag
        if !visible || input.isEmpty { input = tag }
    }
}

struct EditTagSheetContentView: View {
    @ObservedObject var viewModel: EditTagSheetViewModel

    var onDismiss: (() -> Void)?
    var onSubmit: ((String) -> Void)?

    @FocusState private var isFocused: Bool

    var body: some View {
        if !viewModel.visible { return AnyView(EmptyView()) }
        return AnyView(body_)
    }

    private var body_: some View {
        ZStack(alignment: .bottom) {
            // Scrim — tapping dismisses when not submitting.
            Color.black.opacity(0.6)
                .ignoresSafeArea()
                .onTapGesture {
                    if !viewModel.isSubmitting { onDismiss?() }
                }

            sheet
                .transition(.move(edge: .bottom))
        }
        .onChange(of: viewModel.visible) { newValue in
            if newValue {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
                    isFocused = true
                }
            } else {
                isFocused = false
            }
        }
    }

    private var sheet: some View {
        VStack(spacing: 0) {
            dragHandle
            content
                .padding(.horizontal, 20)
                .padding(.bottom, 20)
        }
        .background(
            RoundedRectangle(cornerRadius: 24, style: .continuous)
                .fill(AppTheme.sheetSurface)
        )
        // Float above the bottom (rounded all corners, side + bottom margins).
        .padding(.horizontal, 12)
        .padding(.bottom, 12)
    }

    private var dragHandle: some View {
        SheetDragHandle()
            .padding(.top, 8)
            .padding(.bottom, 16)
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 20) {
            Text("Choose a new tag")
                .font(.scaledSen(26, weight: .bold, relativeTo: .title2))
                .foregroundColor(.white)
                .padding(.top, 4)

            VStack(alignment: .leading, spacing: 6) {
                Text("Tag")
                    .font(.appBodySmall)
                    .foregroundColor(.white.opacity(0.6))

                HStack(spacing: 6) {
                    Text("@")
                        .font(.appSectionHead)
                        .foregroundColor(.white.opacity(0.6))
                    TextField("", text: $viewModel.input)
                        .focused($isFocused)
                        .font(.appSectionHeadMedium)
                        .foregroundColor(.white)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .submitLabel(.done)
                        .onSubmit { submitIfEligible() }
                }
                .padding(.vertical, 14)
                .padding(.horizontal, 16)
                .background(fieldBackground)
                .accessibilityLabel("Tag input")
            }

            if !viewModel.errorMessage.isEmpty {
                Text(viewModel.errorMessage)
                    .font(.appBodySmall)
                    .foregroundColor(Color(hex: "#FF6B6B"))
                    .accessibilityLabel(viewModel.errorMessage)
            }

            submitButton
                .padding(.top, 4)
                .padding(.bottom, 24)
        }
    }

    private var submitButton: some View {
        Button(action: submitIfEligible) {
            HStack(spacing: 10) {
                if viewModel.isSubmitting {
                    ProgressView()
                        .progressViewStyle(CircularProgressViewStyle(tint: .white))
                }
                Text(viewModel.isSubmitting ? "Updating..." : "Confirm")
                    .font(.appSectionHead)
                    .foregroundColor(.white)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 16)
            .background(submitDisabled ? AnyView(Color.white.opacity(0.1)) : AnyView(AppTheme.purpleCyanGradient))
            .clipShape(Capsule())
            .opacity(submitDisabled ? 0.5 : 1)
        }
        .buttonStyle(ScaleButtonStyle())
        .disabled(submitDisabled)
        .accessibilityLabel(viewModel.isSubmitting ? "Updating tag" : "Confirm tag")
    }

    // MARK: - Derived

    private var trimmedInput: String {
        viewModel.input.trimmingCharacters(in: .whitespaces).lowercased()
    }

    private var submitDisabled: Bool {
        viewModel.isSubmitting
            || trimmedInput.isEmpty
            || trimmedInput == viewModel.initialTag.lowercased()
    }

    private func submitIfEligible() {
        guard !submitDisabled else { return }
        // Drop focus first so the keyboard dismisses immediately. The
        // `.onChange(of: viewModel.visible)` backstop only fires once React
        // closes the sheet, which can lag behind the tap by enough to leave
        // the keyboard hanging.
        isFocused = false
        onSubmit?(trimmedInput)
    }

    private var fieldBackground: some View {
        RoundedRectangle(cornerRadius: 12)
            .fill(Color.white.opacity(0.06))
            .overlay(
                RoundedRectangle(cornerRadius: 12)
                    .strokeBorder(Color.white.opacity(0.1), lineWidth: 1)
            )
    }
}

// MARK: - Preview

#Preview("Default") {
    let vm = EditTagSheetViewModel()
    vm.initialTag = "honktheg00se"
    vm.input = "honktheg00se"
    vm.visible = true
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        EditTagSheetContentView(
            viewModel: vm,
            onDismiss: { print("dismiss") },
            onSubmit: { tag in print("submit_\(tag)") }
        )
    }
}

#Preview("Error") {
    let vm = EditTagSheetViewModel()
    vm.initialTag = "honktheg00se"
    vm.input = "taken"
    vm.errorMessage = "That tag is already taken."
    vm.visible = true
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        EditTagSheetContentView(
            viewModel: vm,
            onDismiss: { print("dismiss") },
            onSubmit: { tag in print("submit_\(tag)") }
        )
    }
}
