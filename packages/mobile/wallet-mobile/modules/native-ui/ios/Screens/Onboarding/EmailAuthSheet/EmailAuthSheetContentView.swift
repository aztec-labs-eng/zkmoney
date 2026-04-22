import SwiftUI

class EmailAuthSheetViewModel: ObservableObject {
    @Published var visible: Bool = false {
        didSet { if visible != oldValue { input = initialEmail } }
    }
    @Published var initialEmail: String = ""
    @Published var input: String = ""
    @Published var isSubmitting: Bool = false
    @Published var errorMessage: String = ""

    func setInitialEmail(_ email: String) {
        initialEmail = email
        if !visible || input.isEmpty { input = email }
    }
}

struct EmailAuthSheetContentView: View {
    @ObservedObject var viewModel: EmailAuthSheetViewModel

    var onDismiss: (() -> Void)?
    var onSubmit: ((String) -> Void)?

    @FocusState private var isFocused: Bool

    var body: some View {
        if !viewModel.visible { return AnyView(EmptyView()) }
        return AnyView(body_)
    }

    private var body_: some View {
        ZStack(alignment: .bottom) {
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
            Capsule()
                .fill(Color.white.opacity(0.2))
                .frame(width: 36, height: 4)
                .padding(.top, 8)
                .padding(.bottom, 16)
            content
                .padding(.horizontal, 20)
                .padding(.bottom, 20)
        }
        .background(
            RoundedRectangle(cornerRadius: 28, style: .continuous)
                .fill(Color(hex: "#0F0E18"))
                .ignoresSafeArea(edges: .bottom)
        )
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 20) {
            Text("Email authentication")
                .font(.system(size: 26, weight: .bold))
                .foregroundColor(.white)
                .padding(.top, 4)

            VStack(alignment: .leading, spacing: 6) {
                Text("Email")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundColor(.white.opacity(0.6))

                HStack(spacing: 6) {
                    TextField("", text: $viewModel.input, prompt: Text("No email address").foregroundColor(.white.opacity(0.4)))
                        .focused($isFocused)
                        .font(.system(size: 18, weight: .medium))
                        .foregroundColor(.white)
                        .autocorrectionDisabled()
                        // .oneTimeCode so iOS doesn't persist the typed email in
                        // the keyboard learned-words cache while the feature is
                        // a stub. Switch to .emailAddress when real verification
                        // lands.
                        .textContentType(.oneTimeCode)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .submitLabel(.done)
                        .onSubmit { submitIfEligible() }
                    if viewModel.initialEmail.isEmpty {
                        warningDot
                    }
                }
                .padding(.vertical, 14)
                .padding(.horizontal, 16)
                .background(fieldBackground)
                .accessibilityLabel("Email input")
            }

            if !viewModel.errorMessage.isEmpty {
                Text(viewModel.errorMessage)
                    .font(.system(size: 13))
                    .foregroundColor(Color(hex: "#FF6B6B"))
                    .accessibilityLabel(viewModel.errorMessage)
            }

            submitButton
                .padding(.top, 4)
                .padding(.bottom, 24)
        }
    }

    private var warningDot: some View {
        Circle()
            .fill(Color(hex: "#FF6B6B"))
            .frame(width: 18, height: 18)
            .overlay(
                Image(systemName: "exclamationmark")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundColor(.white)
            )
            .accessibilityLabel("No email connected")
    }

    private var submitButton: some View {
        Button(action: submitIfEligible) {
            HStack(spacing: 10) {
                if viewModel.isSubmitting {
                    ProgressView()
                        .progressViewStyle(CircularProgressViewStyle(tint: .white))
                }
                Text(viewModel.isSubmitting ? "Connecting..." : "Connect email")
                    .font(.system(size: 17, weight: .semibold))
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
        .accessibilityLabel(viewModel.isSubmitting ? "Connecting email" : "Connect email")
    }

    private var trimmedInput: String {
        viewModel.input.trimmingCharacters(in: .whitespaces)
    }

    private var submitDisabled: Bool {
        viewModel.isSubmitting
            || trimmedInput.isEmpty
            || trimmedInput == viewModel.initialEmail
    }

    private func submitIfEligible() {
        guard !submitDisabled else { return }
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
