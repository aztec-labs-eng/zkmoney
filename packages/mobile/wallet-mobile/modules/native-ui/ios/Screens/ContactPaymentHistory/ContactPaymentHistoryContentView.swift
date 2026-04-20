import SwiftUI

struct ContactPaymentHistoryContentView: View {
    @ObservedObject var viewModel: ContactPaymentHistoryViewModel
    var onBack: (() -> Void)?
    var onSend: (() -> Void)?
    var onRequest: (() -> Void)?
    var onMoreTap: (() -> Void)?
    var onSendText: ((String) -> Void)?
    var onAccept: (() -> Void)?
    var onBlock: (() -> Void)?

    @State private var composerText: String = ""

    private var isRequestMode: Bool { viewModel.conversationKind == "request" }
    private var isAddressSender: Bool { viewModel.senderKind == "address" }
    private var showPaymentButtons: Bool { !isRequestMode && !isAddressSender }

    private let primaryGradient = LinearGradient(
        colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
        startPoint: .bottomLeading,
        endPoint: .topTrailing
    )

    var body: some View {
        VStack(spacing: 0) {
            headerView
                .padding(.horizontal, 16)
                .padding(.top, 13)
                .padding(.bottom, 8)

            if isRequestMode {
                acceptBlockBanner
                    .padding(.horizontal, 16)
                    .padding(.bottom, 8)
            }

            if viewModel.items.isEmpty {
                Spacer()
                emptyStateView
                Spacer()
            } else {
                chatHistoryView
            }

            if !isRequestMode {
                composerView
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
            }

            if showPaymentButtons {
                bottomButtonsView
                    .padding(.horizontal, 24)
                    .padding(.bottom, 24)
            } else {
                Color.clear.frame(height: 12)
            }
        }
        .background(
            ZStack {
                Color(hex: "#070707")
                Circle()
                    .fill(Color(hex: "#633AFF"))
                    .frame(width: 552, height: 552)
                    .blur(radius: 229)
                    .opacity(0.7)
                    .offset(x: -200, y: -280)
            }
            .ignoresSafeArea()
        )
        .opacity(viewModel.visible ? 1 : 0)
        .allowsHitTesting(viewModel.visible)
    }

    // MARK: - Header

    private var headerView: some View {
        HStack {
            Button(action: { onBack?() }) {
                Image(systemName: "chevron.left")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.white)
            }
            .frame(width: 40, height: 40)
            .background(Color(hex: "#1A1A1A"))
            .clipShape(Circle())
            .overlay(Circle().stroke(Color.white.opacity(0.25), lineWidth: 1))

            Spacer()

            VStack(spacing: 2) {
                if isAddressSender {
                    // Non-Obsidion peer: render truncated address only.
                    Text(truncatedAddress(viewModel.contactName))
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(.white)
                        .monospacedDigit()
                } else {
                    Text(viewModel.contactName)
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(.white)

                    Text(viewModel.contactTag)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Color(hex: "#E1E1E1"))
                }
            }

            Spacer()

            Color.clear.frame(width: 40, height: 40)
        }
    }

    // MARK: - Accept / Block banner (Request state)

    private var acceptBlockBanner: some View {
        VStack(spacing: 12) {
            Text("This person isn't in your Accepted list yet.")
                .font(.system(size: 13, weight: .regular))
                .foregroundStyle(Color(hex: "#C5C5C5"))
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity, alignment: .center)

            HStack(spacing: 12) {
                Button(action: { onBlock?() }) {
                    Text("Block")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Color(hex: "#FF5C5C"))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                        .background(Color(hex: "#1A1A1A"))
                        .clipShape(Capsule())
                        .overlay(Capsule().stroke(Color(hex: "#FF5C5C").opacity(0.4), lineWidth: 1))
                }

                Button(action: { onAccept?() }) {
                    Text("Accept")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                        .background(primaryGradient)
                        .clipShape(Capsule())
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .background(Color(hex: "#111111"))
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous)
            .stroke(Color.white.opacity(0.08), lineWidth: 1))
    }

    private func truncatedAddress(_ raw: String) -> String {
        guard raw.count > 10 else { return raw }
        let prefix = raw.prefix(6)
        let suffix = raw.suffix(4)
        return "\(prefix)…\(suffix)"
    }

    // MARK: - Empty State

    private var emptyStateView: some View {
        VStack(spacing: 24) {
            Image("chat-bubbles", bundle: NativeUIBundle.bundle)
                .resizable()
                .aspectRatio(contentMode: .fit)
                .frame(width: 125, height: 125)

            TitleGradientText(
                text: "No messages yet",
                font: .system(size: 16, weight: .medium)
            )
        }
    }

    // MARK: - Chat History

    private var groupedItems: [(String, [NativeConversationItem])] {
        let calendar = Calendar.current
        var groups: [(String, [NativeConversationItem])] = []
        var currentKey = ""
        var currentGroup: [NativeConversationItem] = []

        let sorted = viewModel.items.sorted { $0.timestamp < $1.timestamp }
        for item in sorted {
            let date = Date(timeIntervalSince1970: item.timestamp / 1000)
            let key = dateGroupLabel(date: date, calendar: calendar)
            if key != currentKey {
                if !currentGroup.isEmpty { groups.append((currentKey, currentGroup)) }
                currentKey = key
                currentGroup = [item]
            } else {
                currentGroup.append(item)
            }
        }
        if !currentGroup.isEmpty { groups.append((currentKey, currentGroup)) }
        return groups
    }

    private func dateGroupLabel(date: Date, calendar: Calendar) -> String {
        if calendar.isDateInToday(date) { return "Today" }
        if calendar.isDateInYesterday(date) { return "Yesterday" }
        let formatter = DateFormatter()
        formatter.dateFormat = "dd MMMM"
        return formatter.string(from: date)
    }

    private var chatHistoryView: some View {
        ScrollView(.vertical, showsIndicators: false) {
            LazyVStack(spacing: 24) {
                ForEach(groupedItems, id: \.0) { dateLabel, items in
                    VStack(spacing: 16) {
                        Text(dateLabel)
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(Color(hex: "#E1E1E1"))
                            .frame(maxWidth: .infinity)
                            .padding(.bottom, 4)

                        ForEach(items) { item in
                            renderBubble(item)
                        }
                    }
                }
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 24)
        }
    }

    // MARK: - Bubble dispatch

    @ViewBuilder
    private func renderBubble(_ item: NativeConversationItem) -> some View {
        switch item.kind {
        case "tx":
            paymentBubble(item, styleAccent: .transaction)
        case "payment-metadata":
            paymentBubble(item, styleAccent: .metadata)
        case "text":
            textBubble(item)
        default:
            EmptyView()
        }
    }

    // MARK: - Payment bubble (tx and metadata share the same visual treatment)

    private enum PaymentBubbleAccent {
        case transaction     // PXE-confirmed tx
        case metadata        // XMTP fund-transfer metadata (verified upstream)
    }

    private func paymentBubble(_ item: NativeConversationItem, styleAccent: PaymentBubbleAccent) -> some View {
        let isSent = item.direction == "sent"

        return HStack {
            if isSent { Spacer() }

            VStack(spacing: 0) {
                HStack(spacing: 4) {
                    Text(isSent ? "You send" : "You received")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundStyle(.white)

                    Image(systemName: isSent ? "arrow.right" : "arrow.left")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundStyle(.white)
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity)
                .background(primaryGradient)

                VStack(alignment: .trailing, spacing: 8) {
                    HStack(spacing: 12) {
                        HStack(spacing: 6) {
                            Image("usdc-logo", bundle: NativeUIBundle.bundle)
                                .resizable()
                                .aspectRatio(contentMode: .fit)
                                .frame(width: 22, height: 22)
                            Text(paymentBubbleSymbol(item))
                                .font(.system(size: 14, weight: .semibold))
                                .foregroundStyle(.white)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(Color.white.opacity(0.08))
                        .clipShape(Capsule())

                        Spacer()

                        Text(formatPaymentAmount(item))
                            .font(.system(size: 32, weight: .semibold))
                            .foregroundStyle(Color(hex: "#FDFDFD"))
                    }

                    if styleAccent == .metadata, let memo = item.metadataMemo, !memo.isEmpty {
                        Text(memo)
                            .font(.system(size: 12, weight: .regular))
                            .foregroundStyle(Color(hex: "#E1E1E1"))
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }

                    Text(formatTime(item.timestamp))
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(Color(hex: "#E1E1E1"))
                        .padding(.trailing, 4)
                }
                .padding(18)
                .background(Color(hex: "#141414"))
            }
            .frame(width: 260)
            .clipShape(ChatBubbleShape(isSent: isSent))
            .overlay(
                ChatBubbleShape(isSent: isSent)
                    .stroke(primaryGradient, lineWidth: 1.5)
            )

            if !isSent { Spacer() }
        }
    }

    private func paymentBubbleSymbol(_ item: NativeConversationItem) -> String {
        if let s = item.symbol, !s.isEmpty { return s }
        if let s = item.metadataTokenSymbol, !s.isEmpty { return s }
        return "USD"
    }

    private func formatPaymentAmount(_ item: NativeConversationItem) -> String {
        if item.kind == "tx", let amount = item.amount, let price = item.price {
            let fiat = amount * price
            return String(format: "%.2f", fiat)
        }
        if item.kind == "payment-metadata",
           let atomic = item.metadataAmount,
           let decimals = item.metadataDecimals {
            return formatAtomic(amount: atomic, decimals: decimals)
        }
        return "—"
    }

    private func formatAtomic(amount: String, decimals: Int) -> String {
        // Format the raw atomic integer string into a human-readable token
        // amount. We don't apply price multiplication here because the
        // metadata payload doesn't carry fiat price.
        if decimals == 0 { return amount }
        let isNegative = amount.hasPrefix("-")
        let raw = isNegative ? String(amount.dropFirst()) : amount
        let padded = String(repeating: "0", count: max(0, decimals + 1 - raw.count)) + raw
        let wholeLen = padded.count - decimals
        let whole = String(padded.prefix(wholeLen))
        var frac = String(padded.suffix(decimals))
        while frac.hasSuffix("0") { frac.removeLast() }
        let display = frac.isEmpty ? whole : "\(whole).\(frac)"
        return isNegative ? "-\(display)" : display
    }

    // MARK: - Text bubble

    private func textBubble(_ item: NativeConversationItem) -> some View {
        let isSent = item.direction == "sent"
        let body = item.body ?? ""
        return HStack {
            if isSent { Spacer(minLength: 48) }

            Text(body)
                .font(.system(size: 15, weight: .regular))
                .foregroundStyle(.white)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(
                    isSent
                        ? AnyShapeStyle(primaryGradient)
                        : AnyShapeStyle(Color(hex: "#1A1A1A"))
                )
                .clipShape(ChatBubbleShape(isSent: isSent))

            if !isSent { Spacer(minLength: 48) }
        }
    }

    // MARK: - Composer (text input)

    private var composerView: some View {
        HStack(spacing: 8) {
            TextField("", text: $composerText, prompt: Text("Message").foregroundColor(Color.white.opacity(0.4)))
                .font(.system(size: 14, weight: .regular))
                .foregroundStyle(.white)
                .textInputAutocapitalization(.sentences)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(Color(hex: "#1A1A1A"))
                .clipShape(Capsule())
                .overlay(Capsule().stroke(Color.white.opacity(0.1), lineWidth: 1))
                .submitLabel(.send)
                .onSubmit(sendComposer)

            Button(action: sendComposer) {
                Image(systemName: "paperplane.fill")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 40, height: 40)
                    .background(primaryGradient)
                    .clipShape(Circle())
                    .opacity(composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? 0.5 : 1)
            }
            .disabled(composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
    }

    private func sendComposer() {
        let trimmed = composerText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        onSendText?(trimmed)
        composerText = ""
    }

    // MARK: - Time formatting

    private func formatTime(_ timestamp: Double) -> String {
        let date = Date(timeIntervalSince1970: timestamp / 1000)
        let formatter = DateFormatter()
        formatter.dateFormat = "HH:mm"
        return formatter.string(from: date)
    }

    // MARK: - Bottom Buttons

    private var bottomButtonsView: some View {
        HStack(spacing: 12) {
            Button(action: { onRequest?() }) {
                HStack(spacing: 4) {
                    Image(systemName: "arrow.left")
                        .font(.system(size: 14, weight: .semibold))
                    Text("Request")
                        .font(.system(size: 18, weight: .semibold))
                }
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
                .background(Color(hex: "#1A1A1A"))
                .clipShape(Capsule())
                .overlay(Capsule().stroke(Color(hex: "#2A2A2A"), lineWidth: 1))
            }

            Button(action: { onSend?() }) {
                HStack(spacing: 4) {
                    Text("Send")
                        .font(.system(size: 18, weight: .semibold))
                    Image(systemName: "arrow.right")
                        .font(.system(size: 14, weight: .semibold))
                }
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
                .background(primaryGradient)
                .clipShape(Capsule())
            }
        }
    }
}

// Figma: sent = 12px 12px 0px 12px (bottom-right is 0)
//         received = 12px 12px 12px 0px (bottom-left is 0)
private struct ChatBubbleShape: Shape {
    let isSent: Bool
    private let radius: CGFloat = 16

    func path(in rect: CGRect) -> Path {
        let corners: UIRectCorner = isSent
            ? [.topLeft, .topRight, .bottomLeft]
            : [.topLeft, .topRight, .bottomRight]
        let path = UIBezierPath(
            roundedRect: rect,
            byRoundingCorners: corners,
            cornerRadii: CGSize(width: radius, height: radius)
        )
        return Path(path.cgPath)
    }
}
