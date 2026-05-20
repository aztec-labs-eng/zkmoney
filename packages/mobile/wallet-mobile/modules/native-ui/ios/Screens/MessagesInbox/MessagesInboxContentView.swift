import SwiftUI

struct MessagesInboxContentView: View {
    @ObservedObject var viewModel: MessagesInboxViewModel
    var onClose: (() -> Void)?
    var onAccept: ((String) -> Void)?
    var onBlock: ((String) -> Void)?
    var onConversationTap: ((InboxConversationItem, String) -> Void)?

    @State private var selectedBucket: Bucket = .accepted

    private enum Bucket: String, CaseIterable, Identifiable {
        case accepted
        case requests
        var id: String { rawValue }
        var title: String { self == .accepted ? "Accepted" : "Requests" }
    }

    var body: some View {
        VStack(spacing: 0) {
            headerView
                .padding(.horizontal, 16)
                .padding(.top, 13)
                .padding(.bottom, 8)

            segmentedControl
                .padding(.horizontal, 24)
                .padding(.vertical, 12)

            Group {
                if currentItems.isEmpty {
                    emptyState
                } else {
                    conversationList
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(
            ZStack {
                Color(hex: "#070707")
                Circle()
                    .fill(Color(hex: "#633AFF"))
                    .frame(width: 520, height: 520)
                    .blur(radius: 220)
                    .opacity(0.6)
                    .offset(x: -180, y: -260)
            }
            .ignoresSafeArea()
        )
        .opacity(viewModel.visible ? 1 : 0)
        .allowsHitTesting(viewModel.visible)
    }

    // MARK: - Header

    private var headerView: some View {
        HStack {
            Button(action: { onClose?() }) {
                Image(systemName: "chevron.left")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.white)
            }
            .frame(width: 40, height: 40)
            .background(Color(hex: "#1A1A1A"))
            .clipShape(Circle())
            .overlay(Circle().stroke(Color.white.opacity(0.25), lineWidth: 1))

            Spacer()

            Text("Messages")
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(.white)

            Spacer()

            Color.clear.frame(width: 40, height: 40)
        }
    }

    // MARK: - Segmented control

    private var segmentedControl: some View {
        HStack(spacing: 0) {
            ForEach(Bucket.allCases) { bucket in
                Button(action: { selectedBucket = bucket }) {
                    let isSelected = selectedBucket == bucket
                    let count = bucket == .accepted ? viewModel.accepted.count : viewModel.requests.count
                    HStack(spacing: 6) {
                        Text(bucket.title)
                            .font(.system(size: 14, weight: .semibold))
                        if count > 0 {
                            Text("\(count)")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(isSelected ? Color.white : Color(hex: "#8A8A8A"))
                                .padding(.horizontal, 8)
                                .padding(.vertical, 2)
                                .background(isSelected ? Color.white.opacity(0.18) : Color.white.opacity(0.08))
                                .clipShape(Capsule())
                        }
                    }
                    .foregroundStyle(isSelected ? Color.white : Color(hex: "#8A8A8A"))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 10)
                    .background(
                        isSelected
                            ? AnyShapeStyle(Color(hex: "#1A1A1A"))
                            : AnyShapeStyle(Color.clear)
                    )
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(4)
        .background(Color(hex: "#111111"))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous)
            .stroke(Color.white.opacity(0.08), lineWidth: 1))
    }

    // MARK: - List

    private var currentItems: [InboxConversationItem] {
        selectedBucket == .accepted ? viewModel.accepted : viewModel.requests
    }

    private var conversationList: some View {
        ScrollView(.vertical, showsIndicators: false) {
            LazyVStack(spacing: 8) {
                ForEach(currentItems) { item in
                    ConversationRowView(
                        item: item,
                        bucket: selectedBucket == .accepted ? .accepted : .request,
                        onTap: {
                            onConversationTap?(item, selectedBucket.rawValue)
                        },
                        onAccept: { onAccept?(item.id) },
                        onBlock: { onBlock?(item.id) }
                    )
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 24)
        }
    }

    // MARK: - Empty state

    private var emptyState: some View {
        VStack(spacing: 16) {
            Image(systemName: selectedBucket == .accepted ? "tray" : "envelope.open")
                .font(.system(size: 40, weight: .regular))
                .foregroundStyle(Color(hex: "#8A8A8A"))

            Text(selectedBucket == .accepted ? "No conversations yet" : "No requests")
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(.white)

            Text(selectedBucket == .accepted
                ? "Messages from people you've accepted will appear here."
                : "When someone new messages you, it will land here until you accept or block.")
                .font(.system(size: 13, weight: .regular))
                .foregroundStyle(Color(hex: "#8A8A8A"))
                .multilineTextAlignment(.center)
                .padding(.horizontal, 40)
        }
    }
}
