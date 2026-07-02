package xyz.obsidion.nativeui.screens.payments.contactamountflow

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import xyz.obsidion.nativeui.components.GlassCircleButton
import xyz.obsidion.nativeui.components.PrimaryGradientButton
import xyz.obsidion.nativeui.components.RotatingSpinnerIcon
import xyz.obsidion.nativeui.components.SheetDragHandle
import xyz.obsidion.nativeui.models.PaymentContact
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Payments/ContactAmountFlow/ContactConfirmationSheet.swift.
 *
 * Bottom sheet shown after the user taps `Send money` / `Request money`.
 * Recaps the recipient ("Send to" / "Request from"), the date, fees, estimated
 * time, and amount. Stays mounted from Confirm tap through `result.txHash`
 * resolution — the same modal renders the gradient "Cancel (Ns)" countdown
 * (state Sending) and the failure UI (state Failed).
 */

enum class ContactConfirmationMode {
    Send,
    Request,
}

/** Render variant. Selected by the parent based on React's `flowStep`. */
enum class ContactConfirmationSheetState {
    Confirm,
    Sending,
    Failed,
}

@Composable
fun ContactConfirmationSheet(
    mode: ContactConfirmationMode,
    sheetState: ContactConfirmationSheetState = ContactConfirmationSheetState.Confirm,
    contact: PaymentContact,
    amount: Double,
    currentUserName: String = "You",
    currentUserHandle: String = "",
    currentUserAvatarColors: List<Color> = listOf(AppTheme.purpleAccent, AppTheme.cyanAccent),
    /**
     * In-flow proving stage label (e.g., "Generating witnesses…"). Kept for
     * parity with iOS — the sheet body doesn't render it directly.
     */
    provingStage: String = "",
    provingElapsed: Int = 0,
    errorMessage: String = "",
    /**
     * "generic" | "submitted-tracking-failed" | "cancel-failed". Drives the
     * Failed state's primary CTA copy + behavior.
     */
    failureKind: String = "generic",
    /** Send-only: true while the native passkey modal is up (pauses countdown). */
    signing: Boolean = false,
    /** Request-only: seconds left in the "Cancel (Ns)" undo window. */
    cancelCountdown: Int = 0,
    onClose: () -> Unit = {},
    onConfirm: () -> Unit = {},
    onCancel: () -> Unit = {},
    onRetry: () -> Unit = {},
    onViewActivity: () -> Unit = {},
    onRetryCancel: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val dateLabel = remember { formattedNow() }

    // Hug the content height and draw the card surface here (sheetSurface +
    // rounded corners) — presented as a custom overlay, not a system sheet.
    Column(
        verticalArrangement = Arrangement.spacedBy(24.dp),
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(24.dp))
            .background(AppTheme.sheetSurface)
            .padding(horizontal = 24.dp)
            .padding(bottom = 24.dp),
    ) {
        // Custom drag handle so we control its distance from the top edge.
        Box(modifier = Modifier.fillMaxWidth().padding(top = 16.dp), contentAlignment = Alignment.Center) {
            SheetDragHandle(opacity = 0.3f)
        }

        // Circular back chevron pinned top-left + centered title. The back
        // button is disabled during Sending so the modal can't be torn down
        // while the prove is still draining.
        SheetHeader(mode = mode, sheetState = sheetState, onClose = onClose)

        ConfirmBody(
            mode = mode,
            contact = contact,
            amount = amount,
            dateLabel = dateLabel,
            modifier = Modifier.padding(top = 8.dp),
        )

        PrimaryActionArea(
            mode = mode,
            sheetState = sheetState,
            errorMessage = errorMessage,
            failureKind = failureKind,
            signing = signing,
            cancelCountdown = cancelCountdown,
            onConfirm = onConfirm,
            onCancel = onCancel,
            onRetry = onRetry,
            onViewActivity = onViewActivity,
            onRetryCancel = onRetryCancel,
        )
    }
}

// MARK: - Header

@Composable
private fun SheetHeader(
    mode: ContactConfirmationMode,
    sheetState: ContactConfirmationSheetState,
    onClose: () -> Unit,
) {
    val sending = sheetState == ContactConfirmationSheetState.Sending
    Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        BasicText(
            text = if (mode == ContactConfirmationMode.Request) "Confirm request" else "Confirm details",
            style = AppTypography.appTitleSmall.copy(
                letterSpacing = 0.3.sp,
                color = Color.White,
                textAlign = TextAlign.Center,
            ),
        )

        Row(modifier = Modifier.fillMaxWidth()) {
            GlassCircleButton(
                onClick = { if (!sending) onClose() },
                modifier = Modifier.alpha(if (sending) 0.4f else 1f),
            ) {
                IconShape(
                    path = IconShapes::backArrowShapePath,
                    tint = Color.White,
                    modifier = Modifier.size(width = 13.dp, height = 11.25.dp),
                )
            }
            Spacer(modifier = Modifier.weight(1f))
        }
    }
}

// MARK: - Primary action area (varies by sheetState)

@Composable
private fun PrimaryActionArea(
    mode: ContactConfirmationMode,
    sheetState: ContactConfirmationSheetState,
    errorMessage: String,
    failureKind: String,
    signing: Boolean,
    cancelCountdown: Int,
    onConfirm: () -> Unit,
    onCancel: () -> Unit,
    onRetry: () -> Unit,
    onViewActivity: () -> Unit,
    onRetryCancel: () -> Unit,
) {
    when (sheetState) {
        ContactConfirmationSheetState.Confirm -> {
            PrimaryGradientButton(
                title = if (mode == ContactConfirmationMode.Request) "Confirm & request" else "Confirm & send",
                onClick = onConfirm,
            )
        }
        ContactConfirmationSheetState.Sending -> {
            if (mode == ContactConfirmationMode.Request) {
                // Request keeps the 5s React-driven undo window: at 0 the
                // request is persisted, so the countdown is meaningful.
                CancelWindowArea(cancelCountdown = cancelCountdown, onCancel = onCancel)
            } else {
                // Send adopts the paylink proving-sheet Cancel button: a
                // mounted gradient Cancel whose countdown pauses while the
                // passkey modal is up and drops to plain "Cancel" past the
                // estimate. Tapping aborts the in-flight prove via onCancel.
                SendProvingCancelButton(paused = signing, onCancel = onCancel)
            }
        }
        ContactConfirmationSheetState.Failed -> {
            FailedArea(
                errorMessage = errorMessage,
                failureKind = failureKind,
                onRetry = onRetry,
                onViewActivity = onViewActivity,
                onRetryCancel = onRetryCancel,
            )
        }
    }
}

/**
 * Request-only undo window — a gradient button with a spinner and a live
 * "Cancel (Ns)" countdown. Tapping it aborts the window (onCancel →
 * onRequestLocalCancel → abortRequestWindow on the React side).
 */
@Composable
private fun CancelWindowArea(cancelCountdown: Int, onCancel: () -> Unit) {
    GradientCancelCapsule(label = "Cancel (${cancelCountdown}s)", onClick = onCancel)
}

@Composable
private fun FailedArea(
    errorMessage: String,
    failureKind: String,
    onRetry: () -> Unit,
    onViewActivity: () -> Unit,
    onRetryCancel: () -> Unit,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        if (errorMessage.isNotEmpty()) {
            BasicText(
                text = errorMessage,
                style = AppTypography.appBodySmall.copy(color = AppTheme.accentPink),
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(AppTheme.pinkSurface)
                    .padding(12.dp),
            )
        }

        when (failureKind) {
            "submitted-tracking-failed" ->
                PrimaryGradientButton(title = "View in Activity", onClick = onViewActivity)
            "cancel-failed" ->
                PrimaryGradientButton(title = "Retry cancel", onClick = onRetryCancel)
            else ->
                PrimaryGradientButton(title = "Try again", onClick = onRetry)
        }
    }
}

// MARK: - Confirm body

@Composable
private fun ConfirmBody(
    mode: ContactConfirmationMode,
    contact: PaymentContact,
    amount: Double,
    dateLabel: String,
    modifier: Modifier = Modifier,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(16.dp),
        modifier = modifier.fillMaxWidth(),
    ) {
        // Recipient card — purple→cyan gradient border ("Send to" / "Request from").
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(16.dp))
                .background(Color.White.copy(alpha = 0.05f))
                .border(1.dp, AppTheme.purpleCyanGradient, RoundedCornerShape(16.dp))
                .padding(24.dp),
        ) {
            BasicText(
                text = if (mode == ContactConfirmationMode.Request) "Request from" else "Send to",
                style = senStyle14(FontWeight.Bold).copy(color = AppTheme.primaryText),
            )
            Spacer(modifier = Modifier.weight(1f))
            BasicText(
                text = contact.displayHandle,
                style = senStyle14(FontWeight.SemiBold).copy(color = AppTheme.primaryText),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }

        // Flat hairline card (details block).
        Column(
            verticalArrangement = Arrangement.spacedBy(20.dp),
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(16.dp))
                .background(Color.White.copy(alpha = 0.05f))
                .border(1.dp, Color.White.copy(alpha = 0.1f), RoundedCornerShape(16.dp))
                .padding(24.dp),
        ) {
            RequestDetailRow("Date", dateLabel)
            RequestDetailRow("Fees", "Free")
            RequestDetailRow("Estimated time", "Instant")
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(1.dp)
                    .background(Color.White.copy(alpha = 0.1f)),
            )
            RequestDetailRow("Amount", formatUsdAmount(amount), emphasized = true)
        }
    }
}

@Composable
private fun RequestDetailRow(label: String, value: String, emphasized: Boolean = false) {
    val size = if (emphasized) 16 else 14
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        BasicText(
            text = label,
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = size.sp,
                fontWeight = FontWeight.Normal,
                color = AppTheme.secondaryText,
            ),
        )
        Spacer(modifier = Modifier.weight(1f))
        BasicText(
            text = value,
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = size.sp,
                fontWeight = FontWeight.SemiBold,
                color = AppTheme.primaryText,
            ),
        )
    }
}

// MARK: - Send-mode Sending Cancel button

/**
 * Send-mode Sending Cancel button. Mirrors the paylink proving-sheet Cancel
 * affordance: a gradient capsule (spinner + centered label) whose countdown
 * pauses while the native passkey modal is up ([paused]) and drops to a plain
 * "Cancel" once the ~20s estimate elapses. NOT React-driven and never
 * auto-dismisses — the sheet closes on signature success (React flips `step`
 * to "handed-off"). Tapping aborts the in-flight prove via [onCancel].
 */
@Composable
private fun SendProvingCancelButton(
    paused: Boolean = false,
    onCancel: () -> Unit,
) {
    // Fresh sheet (new send) starts at 20; parent re-renders (e.g. proving
    // stage updates) don't reset it.
    var remaining by remember { mutableIntStateOf(20) }
    val isPaused by rememberUpdatedState(paused)

    LaunchedEffect(Unit) {
        while (true) {
            delay(1000)
            if (!isPaused && remaining > 0) remaining -= 1
        }
    }

    GradientCancelCapsule(
        label = if (remaining > 0) "Cancel (${remaining}s)" else "Cancel",
        onClick = onCancel,
    )
}

/** Gradient capsule with a leading spinner and centered label. */
@Composable
private fun GradientCancelCapsule(label: String, onClick: () -> Unit) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clip(CircleShape)
            .background(AppTheme.purpleCyanGradient)
            .scaleClickable(onClick = onClick)
            .padding(horizontal = 24.dp, vertical = 16.dp),
    ) {
        RotatingSpinnerIcon(size = 24.dp, color = Color.White)
        Spacer(modifier = Modifier.weight(1f))
        BasicText(
            text = label,
            style = TextStyle(
                fontFamily = AppFonts.sen,
                fontSize = 18.sp,
                fontWeight = FontWeight.SemiBold,
                color = Color.White,
            ),
        )
        Spacer(modifier = Modifier.weight(1f))
        // Balances the leading spinner so the label stays centered.
        Box(modifier = Modifier.size(24.dp))
    }
}

// MARK: - Helpers

private fun senStyle14(weight: FontWeight) = TextStyle(
    fontFamily = AppFonts.sen,
    fontSize = 14.sp,
    fontWeight = weight,
)

private fun formattedNow(): String {
    val formatter = java.text.SimpleDateFormat("HH:mm", java.util.Locale.getDefault())
    return "Today, ${formatter.format(java.util.Date())}"
}
