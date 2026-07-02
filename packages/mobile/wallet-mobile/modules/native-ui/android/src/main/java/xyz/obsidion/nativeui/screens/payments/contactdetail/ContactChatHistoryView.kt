package xyz.obsidion.nativeui.screens.payments.contactdetail

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import xyz.obsidion.nativeui.models.ContactChatMessage
import xyz.obsidion.nativeui.models.PaymentContact
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography

/**
 * Kotlin port of ios/Screens/Payments/ContactDetail/ContactChatHistoryView.swift.
 *
 * Chat-style transaction history shown inside `ContactDetailContentView` when
 * the user has any P2P traffic with the contact. Bottom-anchored: implemented
 * as a `LazyColumn` with `reverseLayout = true` over the reversed item list,
 * which is the Compose analogue of iOS 17's `defaultScrollAnchor(.bottom)` —
 * short content hugs the bottom and the list opens scrolled to the latest
 * message.
 */
@Composable
fun ContactChatHistoryView(
    messages: List<ContactChatMessage>,
    contact: PaymentContact,
    currentUserName: String = "You",
    currentUserAvatarColors: List<Color> = listOf(AppTheme.purpleAccent, AppTheme.cyanAccent),
    /**
     * Top padding applied to the scrolled content so messages start below an
     * overlaying top bar at rest, while the list's own frame extends up under
     * that bar so older messages scroll gradually under its fading backdrop.
     */
    topInset: Dp = 24.dp,
    /**
     * Same idea as [topInset], but for the bottom — pushes the latest message
     * above an overlaying bottom action bar.
     */
    bottomInset: Dp = 24.dp,
    onMessageTap: ((ContactChatMessage) -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    // Date-grouped layout: a separator row before the first message of each
    // day, matching the iOS `items` computation.
    val listItems = buildList {
        var lastDate: String? = null
        for (message in messages) {
            if (message.dateLabel != lastDate) {
                add(ChatItem.DateSeparator("date:${message.dateLabel}:${size}", message.dateLabel))
                lastDate = message.dateLabel
            }
            add(ChatItem.Message("msg:${message.id}", message))
        }
    }

    LazyColumn(
        // reverseLayout bottom-anchors content; feed items newest-first so
        // visual order matches the chronological top-to-bottom reading.
        reverseLayout = true,
        verticalArrangement = Arrangement.spacedBy(24.dp, alignment = androidx.compose.ui.Alignment.Bottom),
        contentPadding = PaddingValues(top = topInset, bottom = bottomInset),
        modifier = modifier.fillMaxSize(),
    ) {
        items(listItems.reversed(), key = { it.id }) { item ->
            when (item) {
                is ChatItem.DateSeparator -> BasicText(
                    text = item.label,
                    style = AppTypography.appCaptionMedium.copy(
                        color = AppTheme.secondaryText,
                        textAlign = TextAlign.Center,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )
                is ChatItem.Message -> ContactChatBubble(
                    message = item.message,
                    contact = contact,
                    currentUserName = currentUserName,
                    currentUserAvatarColors = currentUserAvatarColors,
                    onTap = if (shouldAllowTap(item.message, contact, onMessageTap)) {
                        { onMessageTap?.invoke(item.message) }
                    } else null,
                )
            }
        }
    }
}

/**
 * Pending P2P receives aren't tappable — there's no useful detail to show
 * before the L2 tx lands. Pending L1 deposits *are* tappable so the user can
 * watch the bridge timeline; both pending and confirmed L1 withdrawals are
 * already tappable through the default branch.
 */
private fun shouldAllowTap(
    message: ContactChatMessage,
    contact: PaymentContact,
    onMessageTap: ((ContactChatMessage) -> Unit)?,
): Boolean {
    if (onMessageTap == null) return false
    val role = message.role
    return if (role is ContactChatMessage.Role.IncomingReceive &&
        role.status == ContactChatMessage.Status.Pending
    ) {
        contact.isL1Address
    } else {
        true
    }
}

private sealed class ChatItem(val id: String) {
    class DateSeparator(id: String, val label: String) : ChatItem(id)
    class Message(id: String, val message: ContactChatMessage) : ChatItem(id)
}
