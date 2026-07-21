import SwiftUI

struct InvitePage {
    let message: String
    let ctaTitle: String
}

struct HomeInviteCard: View {
    let pages: [InvitePage]
    var onInviteTap: (Int) -> Void
    var onDismiss: () -> Void

    @State private var currentIndex: Int = 0
    @State private var dragOffset: CGFloat = 0
    @State private var leavingCard: LeavingCard? = nil
    @State private var settlingCardIdx: Int? = nil

    private let cardHeight: CGFloat = 110
    private let swipeThreshold: CGFloat = 100
    private let exitTravel: CGFloat = 700
    private let exitDuration: Double = 0.35
    private let returnFadeDuration: Double = 0.22

    private let brandGradient = AppTheme.purpleCyanGradient

    private struct LeavingCard: Equatable {
        let idx: Int
        let direction: Int
    }

    var body: some View {
        VStack(spacing: 8) {
            ZStack(alignment: .bottom) {
                ForEach(pages.indices, id: \.self) { idx in
                    let app = appearance(forPageAt: idx)
                    activeCard(for: pages[idx], at: idx)
                        .frame(height: cardHeight)
                        .padding(.horizontal, app.inset)
                        .offset(x: app.offsetX, y: app.offsetY)
                        .scaleEffect(app.scale)
                        .opacity(app.opacity)
                        .zIndex(-Double(app.slot))
                }
            }
            .frame(height: cardHeight + 40, alignment: .bottom)
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
            .highPriorityGesture(dragGesture)

            DotIndicator(count: pages.count, activeIndex: currentIndex)
        }
    }

    private var dragGesture: some Gesture {
        DragGesture()
            .onChanged { value in
                guard leavingCard == nil else { return }
                dragOffset = value.translation.width
            }
            .onEnded { value in
                guard leavingCard == nil else { return }
                let releaseThreshold = swipeThreshold * 0.35

                if value.translation.width < -releaseThreshold {
                    performSwap(direction: 1)
                } else if value.translation.width > releaseThreshold {
                    performSwap(direction: -1)
                } else {
                    withAnimation(.spring(response: 0.42, dampingFraction: 0.85)) {
                        dragOffset = 0
                    }
                }
            }
    }

    private func performSwap(direction: Int) {
        let outgoing = currentIndex
        withAnimation(.easeOut(duration: exitDuration)) {
            leavingCard = LeavingCard(idx: outgoing, direction: direction)
            currentIndex = (currentIndex + direction + pages.count) % pages.count
            dragOffset = 0
        }

        // Once the outgoing card has flown off-screen, snap it back to its new
        // stack slot invisibly (transaction disables animation for the jump),
        // then fade it in to its peek opacity so the deck cyclically rejoins
        // without a visible return flight.
        DispatchQueue.main.asyncAfter(deadline: .now() + exitDuration + 0.05) {
            var snapTxn = Transaction()
            snapTxn.disablesAnimations = true
            withTransaction(snapTxn) {
                leavingCard = nil
                settlingCardIdx = outgoing
            }
            withAnimation(.easeIn(duration: returnFadeDuration)) {
                settlingCardIdx = nil
            }
        }
    }

    private struct SlotAppearance {
        let offsetX: CGFloat
        let offsetY: CGFloat
        let scale: CGFloat
        let inset: CGFloat
        let opacity: Double
        let slot: CGFloat
    }

    private func appearance(forPageAt idx: Int) -> SlotAppearance {
        if let leaving = leavingCard, leaving.idx == idx {
            return SlotAppearance(
                offsetX: leaving.direction > 0 ? -exitTravel : exitTravel,
                offsetY: 0,
                scale: 1.0,
                inset: 0,
                opacity: 0,
                slot: -1
            )
        }

        let count = pages.count
        let currentSlotInt = ((idx - currentIndex) % count + count) % count

        // Front card during an interactive drag tracks the finger horizontally
        // so its exit trajectory continues smoothly into the off-screen flight
        // on release. Other cards keep their slot-based vertical stack motion.
        if currentSlotInt == 0 && dragOffset != 0 {
            let kf = keyframe(at: 0)
            return SlotAppearance(
                offsetX: dragOffset,
                offsetY: kf.offsetY,
                scale: kf.scale,
                inset: kf.inset,
                opacity: 1.0,
                slot: -1
            )
        }

        let progress = max(-1, min(1, -dragOffset / swipeThreshold))
        let direction = progress >= 0 ? 1 : -1
        let nextIndex = (currentIndex + direction + count) % count
        let targetSlotInt = ((idx - nextIndex) % count + count) % count

        let currentSlot = CGFloat(currentSlotInt)
        let targetSlot = CGFloat(targetSlotInt)
        let t = CGFloat(abs(progress))
        let effectiveSlot = currentSlot + (targetSlot - currentSlot) * t

        let kf = interpolatedKeyframe(at: effectiveSlot)
        let opacity = (settlingCardIdx == idx) ? 0 : kf.opacity
        return SlotAppearance(
            offsetX: 0,
            offsetY: kf.offsetY,
            scale: kf.scale,
            inset: kf.inset,
            opacity: opacity,
            slot: effectiveSlot
        )
    }

    private func interpolatedKeyframe(at slot: CGFloat) -> (offsetY: CGFloat, scale: CGFloat, inset: CGFloat, opacity: Double) {
        let lower = floor(slot)
        let t = slot - lower
        let a = keyframe(at: Int(lower))
        let b = keyframe(at: Int(lower) + 1)
        return (
            offsetY: a.offsetY + (b.offsetY - a.offsetY) * t,
            scale: a.scale + (b.scale - a.scale) * t,
            inset: a.inset + (b.inset - a.inset) * t,
            opacity: a.opacity + (b.opacity - a.opacity) * Double(t)
        )
    }

    private func keyframe(at slot: Int) -> (offsetY: CGFloat, scale: CGFloat, inset: CGFloat, opacity: Double) {
        switch slot {
        case ..<0: return (0, 1.0, 0, 1.0)
        case 0: return (0, 1.0, 0, 1.0)
        case 1: return (-22, 0.95, 14, 0.35)
        case 2: return (-40, 0.90, 28, 0.15)
        default: return (-40, 0.90, 28, 0.15)
        }
    }

    private func activeCard(for page: InvitePage, at index: Int) -> some View {
        // Top section overlaps the gradient CTA by 19pt so the rounded
        // bottom corners of the top section let the gradient peek through —
        // matches the Figma "card stack" composition (node 3399:15998).
        VStack(spacing: -19) {
            HStack(spacing: 12) {
                ZStack {
                    Circle()
                        .fill(brandGradient)
                        .frame(width: 40, height: 40)
                    GiftFillIconShape()
                        .fill(Color.white, style: FillStyle(eoFill: true))
                        .frame(width: 18, height: 16)
                }

                Text(page.message)
                    .font(.appCardTitle)
                    .foregroundColor(AppTheme.primaryText)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)

                Spacer(minLength: 0)

                Button(action: onDismiss) {
                    Image(systemName: "xmark.circle.fill")
                        .font(.appTitleSmall)
                        .foregroundColor(AppTheme.secondaryText)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismiss invite card")
                .accessibilityIdentifier("home-invite-dismiss")
            }
            .padding(.horizontal, 16)
            .frame(height: 63)
            .modifier(InviteCardGlassModifier(cornerRadius: 12))
            .zIndex(1)

            Button { onInviteTap(index) } label: {
                HStack {
                    Text(page.ctaTitle)
                        .font(.appCardTitle)
                        .foregroundColor(AppTheme.primaryText)
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.appBodySemibold)
                        .foregroundColor(.white)
                }
                .padding(.horizontal, 16)
                .padding(.top, 32)
                .padding(.bottom, 12)
                .frame(maxWidth: .infinity)
                .background(brandGradient)
                .clipShape(RoundedCornersShape(radius: 12, corners: [.bottomLeft, .bottomRight]))
            }
            .buttonStyle(ScaleButtonStyle())
            .accessibilityIdentifier("home-invite-cta-\(index)")
            .zIndex(0)
        }
    }
}

/// Top section of the invite card — uses a white-tinted Liquid Glass on iOS 26
/// (matches the Figma `rgba(255,255,255,0.05)` frosted fill, node 3399:16002)
/// and rounds all four corners so the rounded bottom corners can sit over the
/// gradient CTA below.
private struct InviteCardGlassModifier: ViewModifier {
    let cornerRadius: CGFloat

    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content
                .glassEffect(.regular.tint(Color.white.opacity(0.3)), in: .rect(cornerRadius: cornerRadius))
                .environment(\.colorScheme, .dark)
        } else {
            content
                .background(Color.white.opacity(0.3))
                .clipShape(RoundedRectangle(cornerRadius: cornerRadius))
        }
    }
}

private struct DotIndicator: View {
    let count: Int
    let activeIndex: Int

    private let activeGradient = AppTheme.purpleCyanGradient

    var body: some View {
        HStack(spacing: 5) {
            ForEach(0..<count, id: \.self) { i in
                Group {
                    if i == activeIndex {
                        Capsule().fill(activeGradient)
                    } else {
                        Capsule().fill(Color.white.opacity(0.3))
                    }
                }
                .frame(width: i == activeIndex ? 14 : 6, height: 6)
                .animation(.easeInOut(duration: 0.2), value: activeIndex)
            }
        }
    }
}

// MARK: - Preview

#Preview("Three pages") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        HomeInviteCard(
            pages: [
                InvitePage(message: "Invite friends and earn up to $50.", ctaTitle: "Invite friends"),
                InvitePage(message: "Verify your identity to unlock higher limits.", ctaTitle: "Verify now"),
                InvitePage(message: "Set up recovery to keep your account safe.", ctaTitle: "Set up recovery"),
            ],
            onInviteTap: { idx in print("invite_tap \(idx)") },
            onDismiss: { print("invite_dismiss") }
        )
        .padding(24)
    }
}
