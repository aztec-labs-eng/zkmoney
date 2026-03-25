import SwiftUI

// MARK: - Data Models

struct PaymentRequest: Identifiable {
    let id = UUID()
    let amount: Int
    let date: Date
}

/// Chat bubble shape: rounded top-left, top-right, bottom-left; sharp bottom-right.
struct ChatBubbleShape: Shape {
    func path(in rect: CGRect) -> Path {
        let r: CGFloat = 12
        var path = Path()
        path.move(to: CGPoint(x: r, y: 0))
        path.addLine(to: CGPoint(x: rect.width - r, y: 0))
        path.addArc(center: CGPoint(x: rect.width - r, y: r), radius: r,
                     startAngle: .degrees(-90), endAngle: .degrees(0), clockwise: false)
        path.addLine(to: CGPoint(x: rect.width, y: rect.height))
        path.addLine(to: CGPoint(x: r, y: rect.height))
        path.addArc(center: CGPoint(x: r, y: rect.height - r), radius: r,
                     startAngle: .degrees(90), endAngle: .degrees(180), clockwise: false)
        path.addLine(to: CGPoint(x: 0, y: r))
        path.addArc(center: CGPoint(x: r, y: r), radius: r,
                     startAngle: .degrees(180), endAngle: .degrees(270), clockwise: false)
        path.closeSubpath()
        return path
    }
}

// MARK: - Send Funds Contact Content View

struct SendFundsContactContentView: View {
    @ObservedObject var viewModel: SendFundsContactViewModel
    var onBack: (() -> Void)?
    var onRequestTap: (() -> Void)?
    var onSendTap: (() -> Void)?

    @State private var showRequestInput = false
    @State private var amountText = "0"
    @State private var requests: [PaymentRequest] = []
    @FocusState private var isAmountFocused: Bool

    private let purpleCyanGradient = LinearGradient(
        colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
        startPoint: .leading,
        endPoint: .trailing
    )

    private static let dateFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "dd MMMM"
        return f
    }()

    private var amountValue: Int { Int(amountText) ?? 0 }

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { animateOut in
            VStack(spacing: 0) {
                contactNavBar(animateOut: animateOut)
                    .padding(.horizontal, 16)

                if showRequestInput {
                    requestInputContent
                } else {
                    idleOrChatContent
                }
            }
        }
    }

    // MARK: - Nav Bar

    private func contactNavBar(animateOut: @escaping () -> Void) -> some View {
        HStack {
            Button(action: {
                if showRequestInput {
                    isAmountFocused = false
                    withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) {
                        showRequestInput = false
                        amountText = "0"
                    }
                } else {
                    animateOut()
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                        onBack?()
                    }
                }
            }) {
                BackArrowShape()
                    .fill(Color.white)
                    .frame(width: 13, height: 11.25)
            }
            .frame(width: 40, height: 40)
            .modifier(LiquidGlassCircleModifier(
                fallbackColor: Color.white.opacity(0.03),
                shadowColor: .black.opacity(0.1),
                shadowRadius: 5.5
            ))

            Spacer()

            VStack(spacing: 2) {
                Text(viewModel.contactName)
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundColor(.white)
                    .tracking(0.3)

                Text(viewModel.contactTag)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(AppTheme.secondaryText)
            }

            Spacer()

            Image(systemName: "person.crop.circle.fill")
                .font(.system(size: 28))
                .foregroundColor(.white.opacity(0.3))
                .frame(width: 40, height: 40)
                .modifier(LiquidGlassCircleModifier(
                    fallbackColor: Color.white.opacity(0.1),
                    shadowColor: .black.opacity(0.1),
                    shadowRadius: 5.5
                ))
        }
        .padding(.vertical, 13)
    }

    // MARK: - Request Input Mode

    private var requestInputContent: some View {
        VStack(spacing: 32) {
            amountInputCard
            Spacer()
            requestFundsButton
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 24)
        .transition(.opacity)
    }

    private var amountInputCard: some View {
        VStack(spacing: 0) {
            // Gradient header — "Request funds"
            Text("Request funds")
                .font(.system(size: 12, weight: .bold))
                .foregroundColor(.white)
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 18)
                .padding(.top, 6)
                .padding(.bottom, 4)

            // Dark body with amount input
            HStack(alignment: .bottom) {
                // Left: $ amount USDC
                HStack(alignment: .bottom, spacing: 0) {
                    Text("$")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(.white)
                        .padding(.bottom, 8)

                    TextField("0", text: $amountText)
                        .font(.system(size: 48, weight: .semibold))
                        .foregroundColor(.white)
                        .keyboardType(.numberPad)
                        .focused($isAmountFocused)
                        .fixedSize(horizontal: true, vertical: false)
                        .onChange(of: amountText) { newValue in
                            let filtered = newValue.filter { $0.isNumber }
                            if filtered.isEmpty {
                                amountText = "0"
                            } else {
                                let num = Int(filtered) ?? 0
                                amountText = String(num)
                            }
                        }

                    Text("USDC")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(.white)
                        .padding(.bottom, 8)
                        .padding(.leading, 10)
                }

                Spacer()

                // Right: USDC icon + label
                HStack(spacing: 4) {
                    Image("usdc-logo", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .frame(width: 20, height: 20)
                        .clipShape(Circle())

                    Text("USDC")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)
                        .tracking(-0.154)
                }
            }
            .padding(18)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color(hex: "#202020"))
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
        .padding(1)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(purpleCyanGradient)
        )
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                isAmountFocused = true
            }
        }
    }

    private var requestFundsButton: some View {
        Button(action: {
            guard amountValue > 0 else { return }
            isAmountFocused = false
            let request = PaymentRequest(amount: amountValue, date: Date())
            withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) {
                requests.append(request)
                showRequestInput = false
                amountText = "0"
            }
        }) {
            Text("Request funds")
                .font(.system(size: 18, weight: .semibold))
                .foregroundColor(.white)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
                .background(purpleCyanGradient)
                .clipShape(Capsule())
        }
        .opacity(amountValue > 0 ? 1.0 : 0.3)
        .disabled(amountValue == 0)
        .buttonStyle(ScaleButtonStyle())
    }

    // MARK: - Idle / Chat History

    private var idleOrChatContent: some View {
        VStack(spacing: 32) {
            if requests.isEmpty {
                Spacer()
                emptyStateView
                Spacer()
            } else {
                chatHistoryView
            }
            actionButtons
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 24)
        .transition(.opacity)
    }

    private var emptyStateView: some View {
        VStack(spacing: 24) {
            Image("no-payments-illustration", bundle: NativeUIBundle.bundle)
                .resizable()
                .aspectRatio(contentMode: .fit)
                .frame(width: 125, height: 125)

            TitleGradientText(
                text: "No payments yet",
                font: .system(size: 16, weight: .medium)
            )
        }
    }

    // MARK: - Chat History

    /// Groups requests by calendar day for date headers.
    private var groupedRequests: [(String, [PaymentRequest])] {
        let calendar = Calendar.current
        var groups: [(String, [PaymentRequest])] = []
        var currentKey = ""
        var currentGroup: [PaymentRequest] = []

        for request in requests {
            let key = Self.dateFormatter.string(from: request.date)
            if key != currentKey {
                if !currentGroup.isEmpty {
                    groups.append((currentKey, currentGroup))
                }
                currentKey = key
                currentGroup = [request]
            } else {
                currentGroup.append(request)
            }
        }
        if !currentGroup.isEmpty {
            groups.append((currentKey, currentGroup))
        }
        return groups
    }

    private var chatHistoryView: some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .trailing, spacing: 24) {
                ForEach(groupedRequests, id: \.0) { dateLabel, dayRequests in
                    // Date header — centered, full width
                    Text(dateLabel)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)
                        .frame(maxWidth: .infinity)

                    // Bubbles for this date — right aligned
                    ForEach(dayRequests) { request in
                        requestBubble(request: request)
                    }
                }
            }
            .padding(.vertical, 24)
        }
    }

    private func requestBubble(request: PaymentRequest) -> some View {
        VStack(spacing: 0) {
            // Gradient header — "You requested"
            HStack(spacing: 4) {
                BackArrowShape()
                    .fill(Color.white)
                    .frame(width: 10.5, height: 9)
                    .frame(width: 16, height: 16)

                Text("You requested")
                    .font(.system(size: 12, weight: .bold))
                    .foregroundColor(.white)
            }
            .padding(.horizontal, 18)
            .padding(.top, 6)
            .padding(.bottom, 4)

            // Dark body — amount display
            HStack(alignment: .bottom, spacing: 24) {
                // Left: $ amount
                HStack(alignment: .bottom, spacing: 0) {
                    Text("$")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(.white)
                        .padding(.bottom, 4)

                    Text("\(request.amount)")
                        .font(.system(size: 32, weight: .semibold))
                        .foregroundColor(.white)
                }

                // Right: USDC icon + label
                HStack(spacing: 4) {
                    Image("usdc-logo", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .frame(width: 20, height: 20)
                        .clipShape(Circle())

                    Text("USDC")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)
                        .tracking(-0.154)
                }
                .padding(.bottom, 6)
            }
            .padding(18)
            .background(Color(hex: "#202020"))
            .clipShape(ChatBubbleShape())
        }
        .padding(1)
        .background(
            ChatBubbleShape()
                .fill(purpleCyanGradient)
        )
    }

    // MARK: - Action Buttons

    private var actionButtons: some View {
        HStack(spacing: 12) {
            // Request button — opens amount input
            Button(action: {
                withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) {
                    showRequestInput = true
                }
            }) {
                HStack(spacing: 4) {
                    BackArrowShape()
                        .fill(Color.white)
                        .frame(width: 15, height: 13.125)
                        .frame(width: 24, height: 24)

                    Text("Request")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundColor(.white)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
                .background(Color(hex: "#1A1A1A"))
                .overlay(
                    Capsule()
                        .strokeBorder(Color(hex: "#2A2A2A"), lineWidth: 1)
                )
                .clipShape(Capsule())
            }
            .buttonStyle(ScaleButtonStyle())

            // Send button — gradient
            Button(action: {
                onSendTap?()
            }) {
                HStack(spacing: 4) {
                    Text("Send")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundColor(.white)

                    BackArrowShape()
                        .fill(Color.white)
                        .frame(width: 15, height: 13.125)
                        .frame(width: 24, height: 24)
                        .scaleEffect(x: -1, y: 1)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
                .background(purpleCyanGradient)
                .clipShape(Capsule())
            }
            .buttonStyle(ScaleButtonStyle())
        }
    }
}
