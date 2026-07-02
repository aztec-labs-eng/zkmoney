package xyz.obsidion.nativeui.screens.payments.sendfundslink

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import xyz.obsidion.nativeui.components.AuroraBackground
import xyz.obsidion.nativeui.components.AuroraTopBarBackdrop
import xyz.obsidion.nativeui.components.GlassCircleButton
import xyz.obsidion.nativeui.components.ScreenNavBar
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.shapes.IconShape
import xyz.obsidion.nativeui.shapes.IconShapes
import xyz.obsidion.nativeui.theme.AppFontStyles
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.CopyFeedbackButton
import xyz.obsidion.nativeui.theme.TitleGradientText
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Payments/SendFundsLink/PaymentLinkSuccessStep.swift.
 *
 * Successfully-created paylink details delivered from TS via the bridge.
 * Populated when proving completes; consumed by [PaymentLinkSuccessStep].
 */
data class PaylinkSuccessDetail(
    /** the claim link, e.g. "claim.zk.money/TqJhPA29zWKU5" */
    val claimURL: String,
    /** optional "(...)"; empty if not used */
    val claimURLSuffix: String,
    /** "Open link" | "X handle" | "Email address" */
    val claimMethod: String,
    /** bound email when protected; empty when unprotected */
    val claimableBy: String,
    /** face amount of the link, e.g. "$25.00" */
    val amountFormatted: String,
    /** optional note; empty hides the Note row */
    val note: String,
    /** user's own handle (sender) */
    val counterparty: String,
    /** already formatted by TS */
    val createdOn: String,
    /** short duration for the details row, e.g. "7 days" */
    val expiryDuration: String,
    /** long form, e.g. "Expires in 7 days" (kept for compat) */
    val expirationStatus: String,
)

/**
 * Convert a claim paylink (`https://claim.zk.money/<hash>#<key>`) to its
 * actionable `zkmoney://claim/<hash>#<key>` deeplink — used as the **QR
 * payload** so a scan opens the app directly, while the displayed link text
 * keeps the clean `claim.zk.money` form. Mirrors `paylinkDeeplink` in
 * ios/Screens/QRCode/QRCodeCard.swift. A non-paylink URL (or one missing the
 * hash/key) is returned unchanged (safe no-op).
 */
internal fun paylinkDeeplink(url: String): String {
    val uri = runCatching { android.net.Uri.parse(url) }.getOrNull() ?: return url
    if (!uri.host.orEmpty().equals("claim.zk.money", ignoreCase = true)) return url
    val hash = uri.pathSegments?.lastOrNull().orEmpty()
    val key = uri.fragment.orEmpty()
    if (hash.isEmpty() || key.isEmpty()) return url
    return "zkmoney://claim/$hash#$key"
}

/**
 * "Share link to send payment" — result step for the redesigned escrow paylink
 * flow (Figma node 7585:11728). Visually mirrors the requester-side
 * `ReceiveMoneyLinkContentView` result (privacy banner → link + QR → details →
 * Share/Copy → Additional information) with send-adapted copy, plus the
 * escrow-only **Cancel payment link** (refund) affordance. Rendered as the
 * `step == "success"` case in [SendFundsLinkContentView]; forwards taps to the
 * bridge events (`onCopyLink` / `onShareLink` / `onCancelPaylink` / `onDone`).
 */
@Composable
fun PaymentLinkSuccessStep(
    detail: PaylinkSuccessDetail,
    onDone: () -> Unit = {},
    onHelp: () -> Unit = {},
    onCopyLink: () -> Unit = {},
    onShareLink: () -> Unit = {},
    onCancelReclaim: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    Box(modifier = modifier.fillMaxSize()) {
        AuroraBackground()

        Column(
            verticalArrangement = Arrangement.spacedBy(40.dp),
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp)
                .padding(top = 104.dp, bottom = 32.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                xyz.obsidion.nativeui.components.OnchainPrivacyBanner()
                ResultCard(detail, onCopyLink, onShareLink)
            }
            AdditionalInfoSection()
            CancelLink(onCancelReclaim)
        }

        // Sticky nav bar with aurora backdrop.
        Box(modifier = Modifier.align(Alignment.TopCenter).fillMaxWidth()) {
            AuroraTopBarBackdrop(maskFadeStart = 0.5f, modifier = Modifier.matchParentSize())
            ScreenNavBar(
                title = "Send money via link",
                onLeading = onDone,
                modifier = Modifier.padding(horizontal = 16.dp),
            ) {
                PaylinkHelpButton(onHelp)
            }
        }
    }
}

/**
 * Help affordance shared by the paylink screens: `?` glyph in a glass circle.
 * TODO(asset: icon-question-line) — the iOS imageset is SVG-only, so the glyph
 * is a text placeholder.
 */
@Composable
internal fun PaylinkHelpButton(onHelp: () -> Unit) {
    GlassCircleButton(onClick = onHelp) {
        BasicText(
            text = "?",
            style = AppFontStyles.sen(18f, FontWeight.SemiBold).copy(color = Color.White),
        )
    }
}

/**
 * Text placeholder for the SVG-only `icon-file-copy-line` Figma glyph.
 * TODO(asset: icon-file-copy-line) — matches the precedent set in
 * ActivityTxPaylinkShareSection.kt.
 */
@Composable
internal fun PaylinkCopyGlyph(size: androidx.compose.ui.unit.Dp, tint: Color = Color.White) {
    BasicText(
        text = "⧉",
        style = AppFontStyles.sen(size.value - 2f, FontWeight.Medium).copy(color = tint),
    )
}

// MARK: - Result card

@Composable
private fun ResultCard(
    detail: PaylinkSuccessDetail,
    onCopyLink: () -> Unit,
    onShareLink: () -> Unit,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(AppTheme.cardSurface)
            .padding(horizontal = 24.dp, vertical = 32.dp),
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(4.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            BasicText(
                text = "Share link to send payment",
                style = AppFontStyles.sen(20f, FontWeight.Bold).copy(
                    letterSpacing = (-0.22).sp,
                    color = AppTheme.primaryText,
                    textAlign = TextAlign.Center,
                ),
            )

            Row(
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .scaleClickable(onClick = onCopyLink)
                    .testTag("paylink-copy-url"),
            ) {
                IconShape(
                    path = IconShapes::chainLinkIconShapePath,
                    tint = AppTheme.primaryText,
                    modifier = Modifier.size(16.dp),
                )
                BasicText(
                    text = detail.claimURL,
                    style = AppFontStyles.sen(16f, FontWeight.Medium).copy(
                        letterSpacing = (-0.176).sp,
                        color = AppTheme.primaryText,
                        textDecoration = TextDecoration.Underline,
                    ),
                    maxLines = 1,
                    // SwiftUI truncates in the middle; Compose only supports tail ellipsis.
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                PaylinkCopyGlyph(size = 16.dp, tint = AppTheme.primaryText)
            }
        }

        // QR encodes the actionable zkmoney:// deeplink (see paylinkDeeplink);
        // the link text above the code keeps the clean claim.zk.money form.
        PaylinkQrShareCard(payload = paylinkDeeplink(detail.claimURL))

        ResultDetailsCard(detail)

        ResultButtonsRow(onCopyLink, onShareLink)
    }
}

@Composable
private fun ResultDetailsCard(detail: PaylinkSuccessDetail) {
    val shape = RoundedCornerShape(16.dp)
    Column(
        verticalArrangement = Arrangement.spacedBy(20.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(AppTheme.cardSurface)
            .border(1.dp, Color.White.copy(alpha = 0.1f), shape)
            .padding(24.dp),
    ) {
        DetailRow(label = "Amount") {
            DetailValueText(detail.amountFormatted)
        }
        if (detail.note.isNotEmpty()) {
            DetailRow(label = "Note") {
                DetailValueText(detail.note)
            }
        }
        DetailRow(label = "Expiry duration") {
            DetailValueText(detail.expiryDuration)
        }
        if (detail.claimableBy.isNotEmpty()) {
            DetailRow(label = "Validation") {
                DetailValueText(detail.claimableBy)
            }
        }
    }
}

@Composable
private fun ResultButtonsRow(onCopyLink: () -> Unit, onShareLink: () -> Unit) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        // Share (glass capsule).
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .weight(1f)
                .height(56.dp)
                .clip(CircleShape)
                .background(Color.White.copy(alpha = 0.1f))
                .border(1.dp, Color.White.copy(alpha = 0.1f), CircleShape)
                .scaleClickable(onClick = onShareLink),
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                // TODO(asset: icon-share-forward-2-line) — SVG-only; traced
                // share-forward fill shape used instead (see ActivityTxPaylinkShareSection).
                IconShape(
                    path = IconShapes::shareForwardFillIconShapePath,
                    tint = Color.White,
                    modifier = Modifier.size(24.dp),
                )
                BasicText(
                    text = "Share",
                    style = AppFontStyles.sen(18f, FontWeight.SemiBold).copy(color = Color.White),
                )
            }
        }

        // Copy link (gradient capsule with "Copied!" feedback).
        CopyFeedbackButton(action = onCopyLink, modifier = Modifier.weight(1f)) { copied ->
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(56.dp)
                    .clip(CircleShape)
                    .background(AppTheme.purpleCyanGradient),
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (copied) {
                        SFSymbol(name = "checkmark", tint = Color.White, fontSize = 20.sp)
                    } else {
                        PaylinkCopyGlyph(size = 24.dp)
                    }
                    BasicText(
                        text = if (copied) "Copied!" else "Copy link",
                        style = AppFontStyles.sen(18f, FontWeight.SemiBold).copy(color = Color.White),
                    )
                }
            }
        }
    }
}

// MARK: - Additional information

@Composable
private fun AdditionalInfoSection() {
    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        TitleGradientText(
            text = "Additional information",
            style = AppFontStyles.sen(16f, FontWeight.Bold).copy(letterSpacing = 0.3.sp),
        )

        Column(
            verticalArrangement = Arrangement.spacedBy(32.dp),
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(AppTheme.cardSurface)
                .padding(horizontal = 12.dp, vertical = 16.dp),
        ) {
            InfoPoint(
                title = "Link expiry",
                body = "After expiry, the link can no longer be claimed. You can reclaim your funds anytime.",
            )
        }
    }
}

@Composable
private fun InfoPoint(title: String, body: String) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .size(48.dp)
                .clip(CircleShape)
                .background(Color.White.copy(alpha = 0.1f)),
        ) {
            // TODO(asset: icon-calendar-close-line) — SVG-only imageset; text placeholder.
            BasicText(
                text = "▦",
                style = AppFontStyles.sen(18f, FontWeight.Medium).copy(color = Color.White),
            )
        }

        Column(
            verticalArrangement = Arrangement.spacedBy(2.dp),
            modifier = Modifier.weight(1f),
        ) {
            BasicText(
                text = title,
                style = AppFontStyles.sen(14f, FontWeight.SemiBold).copy(color = AppTheme.primaryText),
            )
            BasicText(
                text = body,
                style = AppFontStyles.sen(12f).copy(color = AppTheme.secondaryText),
            )
        }
    }
}

// MARK: - Cancel (refund) affordance

@Composable
private fun CancelLink(onCancelReclaim: () -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(AppTheme.pinkSurface)
            .scaleClickable(onClick = onCancelReclaim)
            .padding(16.dp)
            .testTag("paylink-cancel-reclaim"),
    ) {
        BasicText(
            text = "Cancel payment link",
            style = AppFontStyles.sen(14f, FontWeight.SemiBold).copy(color = AppTheme.accentPink),
        )
        Spacer(modifier = Modifier.weight(1f))
        // TODO(sf-symbol: trash) — rendered as "✕" (matches SFSymbols precedent).
        SFSymbol(name = "trash.fill", tint = AppTheme.accentPink, fontSize = 16.sp)
    }
}

// MARK: - Shared helpers

@Composable
private fun DetailRow(label: String, trailing: @Composable () -> Unit) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        BasicText(
            text = label,
            style = AppFontStyles.sen(14f).copy(color = AppTheme.secondaryText),
        )
        Spacer(modifier = Modifier.weight(1f))
        trailing()
    }
}

@Composable
private fun DetailValueText(text: String) {
    BasicText(
        text = text,
        style = AppFontStyles.sen(14f, FontWeight.SemiBold).copy(color = AppTheme.primaryText),
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
    )
}

// MARK: - QR share card (screen-local port of ios/Screens/QRCode/QRCodeCard.swift `invert` style)

/**
 * Screen-local stand-in for the iOS `QRCodeCard(invert: true, showLabel: false,
 * correctionLevel: "M")` — the "Share link to get paid" gradient card (Figma
 * 7585-11952): white QR modules on a lighter inner panel, inset within a
 * saturated gradient container. Shared by [PaymentLinkSuccessStep] and the
 * receive-money-link result screen.
 *
 * Requires `com.google.zxing:core` on the classpath (being added to
 * android/build.gradle separately).
 */
@Composable
internal fun PaylinkQrShareCard(payload: String, modifier: Modifier = Modifier) {
    val qrBitmap = remember(payload) { makeQrImageBitmap(payload) }

    Column(
        verticalArrangement = Arrangement.spacedBy(6.dp),
        modifier = modifier
            .widthIn(max = 354.dp)
            .fillMaxWidth()
            .clip(RoundedCornerShape(18.dp))
            .background(AppTheme.purpleCyanGradient)
            .padding(3.dp),
    ) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(1f)
                .clip(RoundedCornerShape(15.dp))
                .background(Color.White.copy(alpha = 0.20f)),
        ) {
            if (qrBitmap != null) {
                Image(
                    bitmap = qrBitmap,
                    contentDescription = null,
                    contentScale = ContentScale.Fit,
                    filterQuality = FilterQuality.None,
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(20.dp),
                )
            }
        }
    }
}

/**
 * Renders [payload] as white QR modules on a transparent background —
 * the Android analogue of the iOS CIFilter + luminanceToAlpha pipeline.
 */
private fun makeQrImageBitmap(payload: String): ImageBitmap? {
    if (payload.isEmpty()) return null
    return runCatching {
        val hints = mapOf(
            EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M,
            // CIFilter bakes in a ~1-module quiet zone; match it.
            EncodeHintType.MARGIN to 1,
        )
        val matrix = QRCodeWriter().encode(payload, BarcodeFormat.QR_CODE, 0, 0, hints)
        val bitmap = android.graphics.Bitmap.createBitmap(
            matrix.width,
            matrix.height,
            android.graphics.Bitmap.Config.ARGB_8888,
        )
        for (x in 0 until matrix.width) {
            for (y in 0 until matrix.height) {
                bitmap.setPixel(
                    x,
                    y,
                    if (matrix.get(x, y)) android.graphics.Color.WHITE else android.graphics.Color.TRANSPARENT,
                )
            }
        }
        bitmap.asImageBitmap()
    }.getOrNull()
}
