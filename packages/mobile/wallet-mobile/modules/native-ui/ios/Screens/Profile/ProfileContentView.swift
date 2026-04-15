import SwiftUI

class ProfileViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var tag: String = ""
    @Published var l2Address: String = ""
    @Published var isEditing: Bool = false
    @Published var editError: String = ""
    @Published var isRecovering: Bool = false
    @Published var recoveryStatus: String = ""
}

struct ProfileContentView: View {
    @ObservedObject var viewModel: ProfileViewModel
    var onBack: (() -> Void)?
    var onEditTag: (() -> Void)?
    var onRecoverSigningKey: (() -> Void)?

    private let purpleCyanGradient = LinearGradient(
        colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
        startPoint: .leading,
        endPoint: .trailing
    )

    var body: some View {
        if !viewModel.visible { return AnyView(EmptyView()) }
        return AnyView(profileBody)
    }

    private var profileBody: some View {
        VStack(spacing: 0) {
            // Nav bar with back button
            HStack {
                Button(action: { onBack?() }) {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundColor(.white)
                        .frame(width: 40, height: 40)
                }
                .buttonStyle(ScaleButtonStyle())

                Spacer()

                Text("Profile")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundColor(.white)

                Spacer()

                // Balance the back button
                Color.clear.frame(width: 40, height: 40)
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)

            Spacer().frame(height: 32)

            // Avatar
            Image(systemName: "person.fill")
                .font(.system(size: 40, weight: .medium))
                .foregroundColor(.white)
                .frame(width: 88, height: 88)
                .background(
                    Circle()
                        .fill(Color.white.opacity(0.08))
                )
                .overlay(
                    Circle()
                        .strokeBorder(Color.white.opacity(0.1), lineWidth: 1)
                )

            Spacer().frame(height: 24)

            // Tag display
            if !viewModel.tag.isEmpty {
                Text("@\(viewModel.tag).zk.money")
                    .font(.system(size: 24, weight: .semibold))
                    .foregroundColor(.white)
            } else {
                Text("No tag")
                    .font(.system(size: 24, weight: .semibold))
                    .foregroundColor(Color(hex: "#666666"))
            }

            Spacer().frame(height: 8)

            // L2 address (truncated)
            if !viewModel.l2Address.isEmpty {
                let addr = viewModel.l2Address
                let truncated = addr.prefix(8) + "..." + addr.suffix(6)
                Text(String(truncated))
                    .font(.system(size: 14, design: .monospaced))
                    .foregroundColor(Color(hex: "#888888"))
            }

            Spacer().frame(height: 32)

            // Edit tag button
            Button(action: { onEditTag?() }) {
                HStack(spacing: 8) {
                    if viewModel.isEditing {
                        ProgressView()
                            .progressViewStyle(CircularProgressViewStyle(tint: .white))
                    }
                    Text(viewModel.isEditing ? "Updating..." : "Edit Tag")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundColor(.white)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 14)
                .background(purpleCyanGradient)
                .clipShape(Capsule())
            }
            .buttonStyle(ScaleButtonStyle())
            .disabled(viewModel.isEditing || viewModel.tag.isEmpty)
            .opacity(viewModel.isEditing || viewModel.tag.isEmpty ? 0.4 : 1.0)
            .padding(.horizontal, 24)

            // Error text
            if !viewModel.editError.isEmpty {
                Text(viewModel.editError)
                    .font(.system(size: 13))
                    .foregroundColor(.red)
                    .padding(.top, 12)
                    .padding(.horizontal, 24)
            }

            Spacer().frame(height: 16)

            // Recover signing key button
            Button(action: { onRecoverSigningKey?() }) {
                HStack(spacing: 8) {
                    if viewModel.isRecovering {
                        ProgressView()
                            .progressViewStyle(CircularProgressViewStyle(tint: .white))
                    }
                    Text(viewModel.isRecovering ? "Recovering..." : "Recover Signing Key")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundColor(.white)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 14)
                .background(Color.white.opacity(0.08))
                .clipShape(Capsule())
                .overlay(
                    Capsule()
                        .strokeBorder(Color.white.opacity(0.15), lineWidth: 1)
                )
            }
            .buttonStyle(ScaleButtonStyle())
            .disabled(viewModel.isRecovering)
            .opacity(viewModel.isRecovering ? 0.4 : 1.0)
            .padding(.horizontal, 24)

            // Recovery status
            if !viewModel.recoveryStatus.isEmpty {
                let isFailed = viewModel.recoveryStatus.lowercased().contains("failed")
                let isComplete = viewModel.recoveryStatus.lowercased().contains("complete")
                Text(viewModel.recoveryStatus)
                    .font(.system(size: 13))
                    .foregroundColor(isFailed ? .red : isComplete ? .green : Color(hex: "#888888"))
                    .padding(.top, 8)
                    .padding(.horizontal, 24)
            }

            Spacer()
        }
        .background(
            ZStack {
                Color(hex: "#070707").ignoresSafeArea()
                Ellipse()
                    .fill(
                        RadialGradient(
                            colors: [
                                Color(hex: "#9907FF"),
                                Color(hex: "#8718FF"),
                                Color(hex: "#7529FF"),
                                Color(hex: "#2E6DFE"),
                                Color(hex: "#181818"),
                            ],
                            center: UnitPoint(x: 0.3, y: 0.36),
                            startRadius: 0,
                            endRadius: 365
                        )
                    )
                    .frame(width: 650, height: 729)
                    .blur(radius: 130)
                    .offset(x: -249, y: -254)
                    .ignoresSafeArea()
            }
        )
    }
}
