package xyz.obsidion.nativeui.screens.payments.contactdetail

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import xyz.obsidion.nativeui.components.AuroraBackground
import xyz.obsidion.nativeui.components.AuroraBottomBarBackdrop
import xyz.obsidion.nativeui.components.AuroraTopBarBackdrop
import xyz.obsidion.nativeui.components.FloatingSheet
import xyz.obsidion.nativeui.components.GradientInitialAvatar
import xyz.obsidion.nativeui.components.GlassCircleButton
import xyz.obsidion.nativeui.components.PrimaryButtonStyle
import xyz.obsidion.nativeui.components.PrimaryGradientButton
import xyz.obsidion.nativeui.components.TopNavBar
import xyz.obsidion.nativeui.components.TopNavBarStackedTitle
import xyz.obsidion.nativeui.models.ContactChatMessage
import xyz.obsidion.nativeui.models.PaymentContact
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.scaleClickable
import androidx.compose.foundation.layout.size

/**
 * Compose state holder mirroring the `ContactDetailViewModel` declared in
 * ios/Screens/Payments/ContactDetail/ContactDetailContentView.swift.
 * Props are pushed from React via the Expo Module Prop closures.
 */
class ContactDetailViewModel {
    var visible by mutableStateOf(false)
    var contact by mutableStateOf(
        PaymentContact(
            id = "",
            name = "",
            tag = "",
            address = null,
            addressKind = "aztec-l2",
            provenance = null,
            avatarColors = listOf(AppTheme.purpleAccent, AppTheme.cyanAccent),
        ),
    )
    var messages by mutableStateOf<List<ContactChatMessage>>(emptyList())
    var currentUserName by mutableStateOf("You")
    var currentUserHandle by mutableStateOf("")
    var currentUserAvatarColors by mutableStateOf(
        listOf(AppTheme.purpleAccent, AppTheme.cyanAccent),
    )
}

/**
 * Kotlin port of ios/Screens/Payments/ContactDetail/ContactDetailContentView.swift.
 *
 * Per-contact P2P history screen. Renders the contact's chat-style history,
 * the Request/Send CTAs, and a tap-detail sheet for individual messages. Owns
 * its own sheet-presentation state so the React side only sees high-level
 * events (back, send, request, cancel-request, accept-request,
 * decline-request).
 */
@Composable
fun ContactDetailContentView(
    viewModel: ContactDetailViewModel,
    onBack: () -> Unit = {},
    onSend: () -> Unit = {},
    onRequest: () -> Unit = {},
    onDeposit: () -> Unit = {},
    onWithdraw: () -> Unit = {},
    onCancelRequest: (String) -> Unit = {},
    /** "Cancel payment" on a pending sent-transfer detail (frame 7458-6276). */
    onCancelPayment: (String) -> Unit = {},
    onAcceptRequest: (String) -> Unit = {},
    onDeclineRequest: (String) -> Unit = {},
    onBridgeTxTap: (String) -> Unit = {},
    onDeleteContact: () -> Unit = {},
    /** "See all N transactions" tap on the received-transfer detail (frame 14). */
    onSeeAllTransactions: () -> Unit = {},
) {
    var selectedMessage by remember { mutableStateOf<ContactChatMessage?>(null) }
    var profileSheetVisible by remember { mutableStateOf(false) }

    // Latched when the user taps the contact-identity hero inside the bubble
    // detail sheet: dismiss the detail sheet, then re-open the profile sheet
    // once the slide-out has played (mirrors the iOS `pendingShowProfile`).
    var pendingShowProfile by remember { mutableStateOf(false) }

    // The message the detail overlay renders. Held separately from
    // `selectedMessage` so the card keeps its content through the slide-down
    // dismiss transition after `selectedMessage` clears to null.
    var lastDetailMessage by remember { mutableStateOf<ContactChatMessage?>(null) }

    // Delete-confirm presentation is hoisted here (iOS nests a system .sheet
    // inside ContactProfileSheet; Compose overlays need a full-screen host).
    var showDeleteConfirm by remember { mutableStateOf(false) }

    // Chain detail → profile after the detail sheet finishes sliding out.
    LaunchedEffect(selectedMessage?.id) {
        if (selectedMessage == null && pendingShowProfile) {
            pendingShowProfile = false
            delay(300)
            profileSheetVisible = true
        }
    }

    // iOS fades the whole screen with `.opacity(visible ? 1 : 0)` instead of
    // unmounting so sheet state survives; mirror that with alpha.
    Box(
        modifier = Modifier
            .fillMaxSize()
            .alpha(if (viewModel.visible) 1f else 0f),
    ) {
        AuroraBackground()

        // Chat fills the entire Box so the list extends *behind* the bottom
        // action bar. `bottomInset` reserves visual space so the latest bubble
        // sits above the bar at rest, while older content scrolls under the
        // bar through its fading backdrop.
        if (viewModel.messages.isEmpty()) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    // Center the illustration in the visible region between
                    // the top bar and the bottom action bar — mirror the
                    // chat's own top/bottom insets (124 / 120).
                    .padding(top = 124.dp, bottom = 120.dp),
            ) {
                Spacer(modifier = Modifier.weight(1f))
                Box(
                    modifier = Modifier.fillMaxWidth(),
                    contentAlignment = Alignment.Center,
                ) {
                    ContactDetailEmptyState()
                }
                Spacer(modifier = Modifier.weight(1f))
            }
        } else {
            ContactChatHistoryView(
                messages = viewModel.messages,
                contact = viewModel.contact,
                currentUserName = viewModel.currentUserName,
                currentUserAvatarColors = viewModel.currentUserAvatarColors,
                topInset = 124.dp,
                bottomInset = 120.dp,
                onMessageTap = { message ->
                    if (viewModel.contact.isL1Address) {
                        onBridgeTxTap(message.id)
                    } else {
                        // Declined requests are tappable too (frame 7579-5613
                        // → declined detail sheet 7579-5675).
                        lastDetailMessage = message
                        selectedMessage = message
                    }
                },
                modifier = Modifier.padding(horizontal = 24.dp),
            )
        }

        // Action bar overlay anchored to the bottom.
        Box(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth(),
        ) {
            AuroraBottomBarBackdrop(maskFadeEnd = 0.3f, modifier = Modifier.matchParentSize())
            Row(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 24.dp)
                    .padding(top = 24.dp, bottom = 40.dp),
            ) {
                if (viewModel.contact.isL1Address) {
                    Box(modifier = Modifier.weight(1f)) {
                        PrimaryGradientButton(
                            title = "Deposit",
                            style = PrimaryButtonStyle.Dark,
                            onClick = onDeposit,
                        )
                    }
                    Box(modifier = Modifier.weight(1f)) {
                        PrimaryGradientButton(title = "Withdraw", onClick = onWithdraw)
                    }
                } else {
                    Box(modifier = Modifier.weight(1f)) {
                        PrimaryGradientButton(
                            title = "Request",
                            style = PrimaryButtonStyle.Dark,
                            onClick = onRequest,
                        )
                    }
                    Box(modifier = Modifier.weight(1f)) {
                        PrimaryGradientButton(title = "Send", onClick = onSend)
                    }
                }
            }
        }

        // Top bar.
        Box(modifier = Modifier.align(Alignment.TopCenter).fillMaxWidth()) {
            AuroraTopBarBackdrop(maskFadeStart = 0.5f, modifier = Modifier.matchParentSize())
            TopNavBar(
                title = {
                    TopNavBarStackedTitle(
                        name = viewModel.contact.handleName,
                        handle = viewModel.contact.handleSuffix,
                    )
                },
                leading = {
                    GlassCircleButton(onClick = onBack) {
                        IconShape(
                            path = IconShapes::backArrowShapePath,
                            tint = Color.White,
                            modifier = Modifier.size(width = 13.dp, height = 11.25.dp),
                        )
                    }
                },
                trailing = {
                    GradientInitialAvatar(
                        name = viewModel.contact.name,
                        colors = viewModel.contact.avatarColors,
                        size = 40.dp,
                        modifier = Modifier.scaleClickable { profileSheetVisible = true },
                    )
                },
            )
        }

        // Floating overlays, not system sheets. The detail sheet is
        // item-driven via `selectedMessage`; `lastDetailMessage` keeps the
        // card painted through the slide-out after it clears.
        FloatingSheet(
            isPresented = selectedMessage != null,
            onDismissRequest = { selectedMessage = null },
        ) {
            val message = lastDetailMessage
            if (message != null) {
                DetailSheetForMessage(
                    message = message,
                    viewModel = viewModel,
                    onClose = { selectedMessage = null },
                    onShowProfile = {
                        pendingShowProfile = true
                        selectedMessage = null
                    },
                    onCancelRequest = {
                        onCancelRequest(message.id)
                        selectedMessage = null
                    },
                    onCancelPayment = {
                        onCancelPayment(message.id)
                        selectedMessage = null
                    },
                    onAccept = {
                        onAcceptRequest(message.id)
                        selectedMessage = null
                    },
                    onDecline = {
                        onDeclineRequest(message.id)
                        selectedMessage = null
                    },
                    onSeeAll = {
                        selectedMessage = null
                        onSeeAllTransactions()
                    },
                )
            }
        }

        FloatingSheet(
            isPresented = profileSheetVisible,
            onDismissRequest = { profileSheetVisible = false },
        ) {
            ContactProfileSheet(
                contact = viewModel.contact,
                onClose = { profileSheetVisible = false },
                onRequestDeleteConfirm = { showDeleteConfirm = true },
            )
        }

        FloatingSheet(
            isPresented = showDeleteConfirm,
            onDismissRequest = { showDeleteConfirm = false },
        ) {
            ContactDeleteConfirmSheet(
                contactName = viewModel.contact.name,
                onConfirm = {
                    showDeleteConfirm = false
                    profileSheetVisible = false
                    onDeleteContact()
                },
                onClose = { showDeleteConfirm = false },
            )
        }
    }
}

/**
 * Maps a tapped chat message to its detail-sheet variant — the Kotlin mirror
 * of the iOS `detailSheet(for:)` builder.
 */
@Composable
private fun DetailSheetForMessage(
    message: ContactChatMessage,
    viewModel: ContactDetailViewModel,
    onClose: () -> Unit,
    onShowProfile: () -> Unit,
    onCancelRequest: () -> Unit,
    onCancelPayment: () -> Unit,
    onAccept: () -> Unit,
    onDecline: () -> Unit,
    onSeeAll: () -> Unit,
) {
    val dateString = "${message.dateLabel}, ${message.timeLabel}"
    val truncatedId = if (message.id.length > 12) {
        "${message.id.take(6)}...${message.id.takeLast(4)}"
    } else {
        message.id
    }

    when (val role = message.role) {
        is ContactChatMessage.Role.IncomingReceive -> ContactChatDetailSheet(
            variant = ChatDetailVariant.ReceivedTransfer,
            amount = message.amount.replace("-", "+"),
            contact = viewModel.contact,
            date = dateString,
            transactionId = truncatedId,
            transactionCount = viewModel.messages.size,
            currentUserName = viewModel.currentUserName,
            currentUserHandle = viewModel.currentUserHandle,
            currentUserAvatarColors = viewModel.currentUserAvatarColors,
            onClose = onClose,
            onShowProfile = onShowProfile,
            onSeeAll = onSeeAll,
        )
        is ContactChatMessage.Role.OutgoingSend -> ContactChatDetailSheet(
            // Frames 7458-6276 (pending) / 7458-6488 (completed) / 7585-7142
            // (canceled) — the status-driven sent-transfer detail.
            variant = ChatDetailVariant.SentTransfer(status = sentDetailStatus(role.status)),
            amount = message.amount.replace("-", ""),
            contact = viewModel.contact,
            date = dateString,
            transactionId = truncatedId,
            transactionCount = viewModel.messages.size,
            currentUserName = viewModel.currentUserName,
            currentUserHandle = viewModel.currentUserHandle,
            currentUserAvatarColors = viewModel.currentUserAvatarColors,
            onClose = onClose,
            onCancelPayment = onCancelPayment,
            onShowProfile = onShowProfile,
            onSeeAll = onSeeAll,
        )
        is ContactChatMessage.Role.OutgoingRequest -> ContactChatDetailSheet(
            variant = ChatDetailVariant.OutgoingRequest,
            amount = message.amount,
            contact = viewModel.contact,
            date = dateString,
            transactionId = truncatedId,
            currentUserName = viewModel.currentUserName,
            currentUserHandle = viewModel.currentUserHandle,
            currentUserAvatarColors = viewModel.currentUserAvatarColors,
            onClose = onClose,
            onCancelRequest = onCancelRequest,
            onShowProfile = onShowProfile,
        )
        is ContactChatMessage.Role.IncomingRequest -> ContactChatDetailSheet(
            variant = ChatDetailVariant.IncomingRequest,
            amount = message.amount,
            contact = viewModel.contact,
            date = dateString,
            currentUserName = viewModel.currentUserName,
            currentUserHandle = viewModel.currentUserHandle,
            currentUserAvatarColors = viewModel.currentUserAvatarColors,
            onClose = onClose,
            onAccept = onAccept,
            onDecline = onDecline,
            onShowProfile = onShowProfile,
        )
        is ContactChatMessage.Role.DeclinedRequest -> ContactChatDetailSheet(
            // Frame 7579-5675: declined request detail — strikethrough amount,
            // red "✕ Declined" status. Reuses the request-detail layout.
            variant = ChatDetailVariant.Declined,
            amount = message.amount,
            contact = viewModel.contact,
            date = dateString,
            transactionId = truncatedId,
            transactionCount = viewModel.messages.size,
            currentUserName = viewModel.currentUserName,
            currentUserHandle = viewModel.currentUserHandle,
            currentUserAvatarColors = viewModel.currentUserAvatarColors,
            onClose = onClose,
            onShowProfile = onShowProfile,
            onSeeAll = onSeeAll,
        )
        is ContactChatMessage.Role.Withdrawal -> ContactChatDetailSheet(
            // Onchain withdrawal — reuse the outgoing transfer detail sheet.
            variant = ChatDetailVariant.Transfer(isSent = true),
            amount = message.amount,
            contact = viewModel.contact,
            date = dateString,
            currentUserName = viewModel.currentUserName,
            currentUserHandle = viewModel.currentUserHandle,
            currentUserAvatarColors = viewModel.currentUserAvatarColors,
            onClose = onClose,
            onShowProfile = onShowProfile,
        )
        is ContactChatMessage.Role.Deposit -> ContactChatDetailSheet(
            // Onchain deposit — reuse the incoming transfer detail sheet.
            variant = ChatDetailVariant.Transfer(isSent = false),
            amount = message.amount.replace("-", "+"),
            contact = viewModel.contact,
            date = dateString,
            currentUserName = viewModel.currentUserName,
            currentUserHandle = viewModel.currentUserHandle,
            currentUserAvatarColors = viewModel.currentUserAvatarColors,
            onClose = onClose,
            onShowProfile = onShowProfile,
        )
    }
}
