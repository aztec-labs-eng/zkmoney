import SwiftUI

class AccountCreationViewModel: ObservableObject {
    @Published var isCreating: Bool = false
    @Published var status: String = ""
    @Published var progress: Double = 0
    @Published var error: String = ""
}

struct AccountCreationContentView: View {
    @ObservedObject var viewModel: AccountCreationViewModel
    var onCreateTap: (() -> Void)?

    var body: some View {
        ZStack {
            // Background gradient
            AppTheme.backgroundGradient
                .ignoresSafeArea()

            VStack(spacing: 0) {
                Spacer()

                // Logo / illustration area
                VStack(spacing: 24) {
                    Image(systemName: "shield.checkered")
                        .font(.system(size: 64))
                        .foregroundStyle(
                            LinearGradient(
                                colors: [AppTheme.purpleAccent, AppTheme.cyanAccent],
                                startPoint: .topLeading,
                                endPoint: .bottomTrailing
                            )
                        )

                    VStack(spacing: 8) {
                        Text("obsidion")
                            .font(.system(size: 36, weight: .bold, design: .rounded))
                            .foregroundStyle(
                                LinearGradient(
                                    colors: [AppTheme.purpleAccent, AppTheme.cyanAccent],
                                    startPoint: .leading,
                                    endPoint: .trailing
                                )
                            )

                        Text("Private by default")
                            .font(.system(size: 16, weight: .medium))
                            .foregroundColor(AppTheme.secondaryText)
                    }
                }

                Spacer()

                // Status area
                if viewModel.isCreating {
                    VStack(spacing: 16) {
                        ProgressView()
                            .progressViewStyle(CircularProgressViewStyle(tint: AppTheme.purpleAccent))
                            .scaleEffect(1.5)

                        Text(viewModel.status)
                            .font(.system(size: 14, weight: .medium))
                            .foregroundColor(AppTheme.secondaryText)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, 32)
                    }
                    .padding(.bottom, 40)
                } else if !viewModel.error.isEmpty {
                    VStack(spacing: 12) {
                        Text(viewModel.error)
                            .font(.system(size: 14, weight: .medium))
                            .foregroundColor(.red)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, 32)

                        Button(action: { onCreateTap?() }) {
                            Text("Try Again")
                                .font(.system(size: 16, weight: .semibold))
                                .foregroundColor(.white)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 16)
                                .background(
                                    LinearGradient(
                                        colors: [AppTheme.purpleAccent, AppTheme.cyanAccent],
                                        startPoint: .leading,
                                        endPoint: .trailing
                                    )
                                )
                                .clipShape(RoundedRectangle(cornerRadius: 16))
                        }
                        .padding(.horizontal, 24)
                    }
                    .padding(.bottom, 40)
                } else {
                    // Create button
                    Button(action: { onCreateTap?() }) {
                        Text("Create Wallet")
                            .font(.system(size: 18, weight: .semibold))
                            .foregroundColor(.white)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 18)
                            .background(
                                LinearGradient(
                                    colors: [AppTheme.purpleAccent, AppTheme.cyanAccent],
                                    startPoint: .leading,
                                    endPoint: .trailing
                                )
                            )
                            .clipShape(RoundedRectangle(cornerRadius: 16))
                    }
                    .buttonStyle(ScaleButtonStyle())
                    .padding(.horizontal, 24)
                    .padding(.bottom, 40)
                }

                Spacer()
                    .frame(height: 80)
            }
        }
    }
}
