package xyz.obsidion.nativeui.screens.payments.contactdetail

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.components.ConfirmationSheetHeader
import xyz.obsidion.nativeui.components.DestructiveActionButton
import xyz.obsidion.nativeui.components.GradientInitialAvatar
import xyz.obsidion.nativeui.components.PrimaryButtonStyle
import xyz.obsidion.nativeui.components.PrimaryGradientButton
import xyz.obsidion.nativeui.components.SheetDragHandle
import xyz.obsidion.nativeui.models.PaymentContact
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Screens/Payments/ContactDetail/ContactProfileSheet.swift.
 *
 * Contact profile bottom sheet, surfaced from the chat screen's top-right
 * avatar. Shows the contact's gradient avatar, display name, and handle, with
 * a destructive "Delete contact" CTA at the bottom. The CTA opens a secondary
 * confirmation sheet ([ContactDeleteConfirmSheet]); only the confirm fires
 * `onDelete` back through the bridge.
 *
 * Note: iOS presents the delete confirmation as a nested system `.sheet` from
 * inside this view. Compose overlays must be hosted full-screen, so the
 * presentation state is hoisted — this sheet fires [onRequestDeleteConfirm]
 * and the host (`ContactDetailContentView`) presents the confirm sheet.
 */
@Composable
fun ContactProfileSheet(
    contact: PaymentContact,
    onClose: () -> Unit = {},
    onRequestDeleteConfirm: () -> Unit = {},
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 24.dp),
    ) {
        Box(modifier = Modifier.padding(top = 16.dp)) { SheetDragHandle(opacity = 0.3f) }

        ConfirmationSheetHeader(title = "Contact", onClose = onClose)

        Column(
            verticalArrangement = Arrangement.spacedBy(12.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 8.dp),
        ) {
            GradientInitialAvatar(
                name = contact.name,
                colors = contact.avatarColors,
                size = 96.dp,
            )

            BasicText(
                text = contact.name,
                style = AppTypography.appSectionHead.copy(
                    color = Color.White,
                    textAlign = TextAlign.Center,
                ),
                maxLines = 1,
            )

            BasicText(
                text = contact.displayHandle,
                style = AppTypography.appBody.copy(color = AppTheme.secondaryText),
                maxLines = 1,
                // SwiftUI truncates in the middle; Compose only supports tail ellipsis.
                overflow = TextOverflow.Ellipsis,
            )
        }

        DestructiveActionButton(
            title = "Delete contact",
            identifier = "contact-profile-delete",
            modifier = Modifier.padding(top = 8.dp, bottom = 24.dp),
            action = onRequestDeleteConfirm,
        )
    }
}

/**
 * Two-stage delete confirmation. Same pattern as `CancelConfirmSheet` — a
 * short copy block + a destructive primary and a soft secondary, so an
 * accidental tap on "Delete contact" doesn't immediately wipe the entry.
 */
@Composable
fun ContactDeleteConfirmSheet(
    contactName: String,
    onConfirm: () -> Unit,
    onClose: () -> Unit,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(16.dp),
        horizontalAlignment = Alignment.Start,
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 24.dp)
            .padding(top = 8.dp, bottom = 24.dp),
    ) {
        SheetDragHandle(modifier = Modifier.align(Alignment.CenterHorizontally))

        BasicText(
            text = "Delete contact?",
            style = AppTypography.appSectionHead.copy(color = AppTheme.primaryText),
        )

        BasicText(
            text = "$contactName will be removed from your contacts. Your chat history with them is not affected.",
            style = AppTypography.appBody.copy(color = AppTheme.secondaryText),
        )

        Spacer(modifier = Modifier.height(8.dp))

        Column(
            verticalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            DestructiveActionButton(
                title = "Delete contact",
                identifier = "contact-delete-confirm-primary",
                action = onConfirm,
            )
            PrimaryGradientButton(
                title = "Keep contact",
                style = PrimaryButtonStyle.Dark,
                onClick = onClose,
            )
        }
    }
}
