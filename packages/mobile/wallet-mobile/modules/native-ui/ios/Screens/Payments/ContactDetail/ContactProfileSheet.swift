import SwiftUI

/// Contact profile bottom sheet, surfaced from the chat screen's top-right
/// avatar. Shows the contact's gradient avatar, display name, and handle,
/// with a destructive "Delete contact" CTA at the bottom. The CTA opens a
/// secondary confirmation sheet (`ContactDeleteConfirmSheet`); only the
/// confirm fires `onDelete` back through the bridge — the React side then
/// removes the entry from `ContactStorage` and closes the chat.
struct ContactProfileSheet: View {
    let contact: PaymentContact

    var onClose: () -> Void = {}
    var onDelete: () -> Void = {}

    @State private var showDeleteConfirm: Bool = false

    var body: some View {
        VStack(spacing: 24) {
            SheetDragHandle(opacity: 0.35)
                .padding(.top, 16)

            ConfirmationSheetHeader(title: "Contact", onClose: onClose)

            VStack(spacing: 12) {
                GradientInitialAvatar(
                    name: contact.name,
                    colors: contact.avatarColors,
                    size: 96
                )

                Text(contact.name)
                    .font(.appSectionHead)
                    .foregroundColor(.white)
                    .lineLimit(1)
                    .multilineTextAlignment(.center)

                Text(contact.displayHandle)
                    .font(.appBody)
                    .foregroundColor(AppTheme.secondaryText)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            .padding(.top, 8)
            .frame(maxWidth: .infinity)

            Spacer(minLength: 0)

            DestructiveActionButton(
                title: "Delete contact",
                identifier: "contact-profile-delete",
                action: { showDeleteConfirm = true }
            )
            .padding(.bottom, 24)
        }
        .padding(.horizontal, 24)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(AppTheme.background.ignoresSafeArea())
        .colorScheme(.dark)
        .sheet(isPresented: $showDeleteConfirm) {
            ContactDeleteConfirmSheet(
                contactName: contact.name,
                onConfirm: {
                    showDeleteConfirm = false
                    onDelete()
                },
                onClose: { showDeleteConfirm = false }
            )
            .modifier(ContactDeleteConfirmPresentationModifier())
        }
    }
}

/// Two-stage delete confirmation. Same pattern as `CancelConfirmSheet` — a
/// short copy block + a destructive primary and a soft secondary, so an
/// accidental tap on "Delete contact" doesn't immediately wipe the entry.
struct ContactDeleteConfirmSheet: View {
    let contactName: String
    let onConfirm: () -> Void
    let onClose: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            SheetDragHandle()

            Text("Delete contact?")
                .font(.appSectionHead)
                .foregroundColor(AppTheme.primaryText)

            Text("\(contactName) will be removed from your contacts. Your chat history with them is not affected.")
                .font(.appBody)
                .foregroundColor(AppTheme.secondaryText)

            Spacer(minLength: 8)

            VStack(spacing: 12) {
                DestructiveActionButton(
                    title: "Delete contact",
                    identifier: "contact-delete-confirm-primary",
                    action: onConfirm
                )
                PrimaryGradientButton(
                    title: "Keep contact",
                    style: .dark,
                    action: onClose
                )
            }
        }
        .padding(.horizontal, 24)
        .padding(.top, 8)
        .padding(.bottom, 24)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct ContactDeleteConfirmPresentationModifier: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 16.4, *) {
            content
                .presentationDetents([.height(320)])
                .presentationDragIndicator(.hidden)
                .presentationCornerRadius(24)
                .presentationBackground(AppTheme.background)
        } else if #available(iOS 16.0, *) {
            content
                .presentationDetents([.height(320)])
                .presentationDragIndicator(.hidden)
        } else {
            content
        }
    }
}

// MARK: - Preview

private let previewProfileContact = PaymentContact(
    id: "alice",
    name: "Alice Anderson",
    tag: "@alice",
    address: nil,
    addressKind: "aztec-l2",
    provenance: nil,
    avatarColors: [AppTheme.purpleAccent, AppTheme.cyanAccent]
)

private let previewProfileContactL1 = PaymentContact(
    id: "l1:rainbow:0x1234abcd5678ef901234abcd5678ef9012345678",
    name: "Rainbow Wallet",
    tag: "0x1234...5678",
    address: "0x1234abcd5678ef901234abcd5678ef9012345678",
    addressKind: "ethereum-l1",
    provenance: "saved-recipient",
    avatarColors: [AppTheme.accentPink, AppTheme.accentGold]
)

#Preview("Profile") {
    ContactProfileSheet(
        contact: previewProfileContact,
        onClose: { print("close") },
        onDelete: { print("delete") }
    )
}

#Preview("Profile (L1)") {
    ContactProfileSheet(
        contact: previewProfileContactL1,
        onClose: { print("close") },
        onDelete: { print("delete") }
    )
}

#Preview("Delete confirm") {
    ContactDeleteConfirmSheet(
        contactName: "Alice Anderson",
        onConfirm: { print("confirm") },
        onClose: { print("close") }
    )
}
