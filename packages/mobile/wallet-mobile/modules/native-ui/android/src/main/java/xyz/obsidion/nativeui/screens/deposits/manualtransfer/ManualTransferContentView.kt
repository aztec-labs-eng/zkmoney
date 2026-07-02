package xyz.obsidion.nativeui.screens.deposits.manualtransfer

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.common.BitMatrix
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import xyz.obsidion.nativeui.components.ModalContainerView
import xyz.obsidion.nativeui.components.ModalTopBarBackdrop
import xyz.obsidion.nativeui.components.RotatingSpinnerIcon
import xyz.obsidion.nativeui.components.SFSymbol
import xyz.obsidion.nativeui.components.ScreenNavBar
import xyz.obsidion.nativeui.components.cardContainer
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.AppTypography
import xyz.obsidion.nativeui.theme.CopyFeedbackButton
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Deposits/ManualTransfer/ManualTransferContentView.swift.
 *
 * Manual Transfer screen — shown when the user taps "Transfer manually" on
 * the Connect Wallet screen. Displays the CREATE2 stealth deposit address so
 * the user can send USDC from any external wallet without WalletConnect.
 * Matches Figma node 842:6212 — "Onchain Deposit / Add funds USDC".
 *
 * QR generation uses zxing-core (Java) in place of iOS's CoreImage pipeline:
 * the BitMatrix is drawn as white cells over the lighter translucent panel,
 * matching the "white modules on gradient card" look (Figma 2377:4593).
 */
@Composable
fun ManualTransferContentView(
    viewModel: ManualTransferViewModel,
    onCopyTap: () -> Unit = {},
    onShareTap: () -> Unit = {},
    onRefreshTap: () -> Unit = {},
    onBack: () -> Unit = {},
) {
    var showQR by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    ModalContainerView(isVisible = viewModel.visible) { animateOut ->
        val dismissBack: () -> Unit = {
            animateOut()
            scope.launch {
                delay(350)
                onBack()
            }
        }

        Box(modifier = Modifier.fillMaxSize()) {
            Column(
                verticalArrangement = Arrangement.spacedBy(24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 24.dp)
                    .padding(top = 100.dp, bottom = 140.dp),
            ) {
                HeroSection(viewModel)
                InfoCards(viewModel, onRefreshTap)
                QrToggleSection(
                    enabled = viewModel.depositAddress.isNotEmpty(),
                    onShowQR = { showQR = true },
                )
            }

            // Bottom actions (iOS: safeAreaInset bottom).
            BottomActions(
                enabled = viewModel.depositAddress.isNotEmpty(),
                onCopyTap = onCopyTap,
                onShareTap = onShareTap,
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(horizontal = 24.dp)
                    .padding(bottom = 16.dp),
            )

            // Nav bar over the modal-blob backdrop.
            Box(modifier = Modifier.align(Alignment.TopCenter)) {
                Box(modifier = Modifier.matchParentSize()) {
                    ModalTopBarBackdrop(maskFadeStart = 0.5f)
                }
                ScreenNavBar(
                    title = "Onchain Deposit",
                    onLeading = dismissBack,
                    modifier = Modifier.padding(horizontal = 16.dp),
                )
            }

            // QR modal overlay — dimmed backdrop + gradient-bordered QR card.
            // Tapping anywhere outside (or inside) the card dismisses.
            AnimatedVisibility(
                visible = showQR,
                enter = fadeIn(tween(200)),
                exit = fadeOut(tween(150)),
            ) {
                QrModalOverlay(
                    payload = viewModel.qrPayload,
                    onDismiss = { showQR = false },
                )
            }
        }
    }
}

// MARK: - Hero Section

@Composable
private fun HeroSection(viewModel: ManualTransferViewModel) {
    Column(
        verticalArrangement = Arrangement.spacedBy(4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        // USDC icon. iOS honors viewModel.tokenLogoUrl via AsyncImage;
        // TODO(remote-image): no image loader dependency on Android yet, so the
        // brand-blue "$" placeholder always renders (same as the iOS fallback).
        TokenIconPlaceholder(size = 64.dp, fontSize = 28)

        BasicText(
            text = "Add funds ${viewModel.tokenSymbol}",
            style = TextStyle(
                fontSize = 28.sp,
                fontWeight = FontWeight.SemiBold,
                textAlign = TextAlign.Center,
                brush = AppTheme.titleTextGradient,
            ),
            modifier = Modifier.padding(top = 4.dp),
        )

        BasicText(
            text = "Send ${viewModel.tokenSymbol} on Ethereum to this address to activate your link.",
            style = AppTypography.appBodySmall.copy(
                color = Color(0xFFB4B4B4),
                textAlign = TextAlign.Center,
                lineHeight = 18.sp,
            ),
            modifier = Modifier
                .padding(top = 4.dp)
                .widthIn(max = 260.dp),
        )

        WarningBanner(tokenSymbol = viewModel.tokenSymbol)
    }
}

@Composable
private fun TokenIconPlaceholder(size: androidx.compose.ui.unit.Dp, fontSize: Int) {
    Box(
        modifier = Modifier
            .size(size)
            .clip(CircleShape)
            .background(Color(0xFF2775CA)), // USDC brand blue
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            text = "$",
            style = TextStyle(
                fontSize = fontSize.sp,
                fontWeight = FontWeight.Bold,
                color = Color.White,
            ),
        )
    }
}

@Composable
private fun WarningBanner(tokenSymbol: String) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 12.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(Color(0xFFF8E083).copy(alpha = 0.1f))
            .padding(10.dp),
    ) {
        SFSymbol(
            name = "exclamationmark.triangle.fill",
            tint = Color(0xFFF8E083),
            fontSize = 14.sp,
            modifier = Modifier.padding(top = 2.dp),
        )

        BasicText(
            text = "The current address only supports depositing $tokenSymbol on Ethereum (ERC20), depositing other assets will result in loss.",
            style = AppTypography.appCaption.copy(
                color = Color(0xFFB4B4B4),
                lineHeight = 18.sp,
            ),
            modifier = Modifier.weight(1f),
        )
    }
}

// MARK: - Info Cards

@Composable
private fun InfoCards(viewModel: ManualTransferViewModel, onRefreshTap: () -> Unit) {
    Column(
        verticalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        InfoCard(label = "Network", value = viewModel.networkName) {
            Box(
                modifier = Modifier
                    .size(24.dp)
                    .clip(CircleShape)
                    .background(AppTheme.divider),
                contentAlignment = Alignment.Center,
            ) {
                // TODO(sf-symbol: diamond.fill) — glyph placeholder.
                BasicText(
                    text = "◆",
                    style = TextStyle(fontSize = 12.sp, color = Color.White),
                )
            }
        }

        InfoCard(label = "Token", value = viewModel.tokenSymbol) {
            // USDC logo — match the hero placeholder for consistency.
            Box(
                modifier = Modifier
                    .size(24.dp)
                    .clip(CircleShape)
                    .background(Color(0xFF2775CA)),
                contentAlignment = Alignment.Center,
            ) {
                BasicText(
                    text = "$",
                    style = AppTypography.appCaptionMedium.copy(color = Color.White),
                )
            }
        }

        DestinationAddressCard(viewModel, onRefreshTap)
    }
}

@Composable
private fun InfoCard(
    label: String,
    value: String,
    trailing: @Composable () -> Unit,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .cardContainer()
            .padding(12.dp),
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier.weight(1f),
        ) {
            BasicText(
                text = label,
                style = AppTypography.appCaptionMedium.copy(color = Color(0xFFB4B4B4)),
            )
            BasicText(
                text = value,
                style = AppTypography.appBodySemibold.copy(color = Color.White),
            )
        }
        trailing()
    }
}

@Composable
private fun DestinationAddressCard(
    viewModel: ManualTransferViewModel,
    onRefreshTap: () -> Unit,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .cardContainer()
            .padding(12.dp),
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier.weight(1f),
        ) {
            BasicText(
                text = "Destination Address",
                style = AppTypography.appCaptionMedium.copy(color = Color(0xFFB4B4B4)),
            )
            AddressText(address = viewModel.depositAddress)
        }

        if (viewModel.isGenerating) {
            Box(modifier = Modifier.size(24.dp), contentAlignment = Alignment.Center) {
                RotatingSpinnerIcon(size = 16.dp, color = Color.White)
            }
        } else {
            Box(
                modifier = Modifier
                    .size(24.dp)
                    .scaleClickable { onRefreshTap() },
                contentAlignment = Alignment.Center,
            ) {
                // TODO(sf-symbol: arrow.triangle.2.circlepath) — glyph placeholder.
                BasicText(
                    text = "⟳",
                    style = TextStyle(
                        fontSize = 16.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = Color.White,
                    ),
                )
            }
        }
    }
}

/**
 * Renders the deposit address with bold first-6 and last-4 hex chars and a
 * dimmed middle, matching the Figma styling.
 */
@Composable
private fun AddressText(address: String) {
    val prefixLen = 6
    val suffixLen = 4

    if (address.length > prefixLen + suffixLen) {
        val annotated: AnnotatedString = buildAnnotatedString {
            withStyle(
                SpanStyle(
                    fontWeight = FontWeight.SemiBold,
                    color = AppTheme.primaryText,
                ),
            ) { append(address.take(prefixLen)) }
            withStyle(SpanStyle(color = Color(0xFFB4B4B4))) {
                append(address.substring(prefixLen, address.length - suffixLen))
            }
            withStyle(
                SpanStyle(
                    fontWeight = FontWeight.SemiBold,
                    color = AppTheme.primaryText,
                ),
            ) { append(address.takeLast(suffixLen)) }
        }
        BasicText(
            text = annotated,
            style = AppTypography.appBody,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    } else {
        BasicText(
            text = if (address.isEmpty()) "Generating…" else address,
            style = AppTypography.appBody.copy(color = Color(0xFFB4B4B4)),
            maxLines = 1,
        )
    }
}

// MARK: - QR Toggle Section

@Composable
private fun QrToggleSection(enabled: Boolean, onShowQR: () -> Unit) {
    Column(
        verticalArrangement = Arrangement.spacedBy(4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        BasicText(
            text = "Copy the address or scan the QR code",
            style = AppTypography.appCaption.copy(color = Color(0xFFB4B4B4)),
        )

        Row(
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .alpha(if (enabled) 1f else 0.5f)
                .scaleClickable(enabled = enabled) { onShowQR() },
        ) {
            BasicText(
                text = "Show QR code",
                style = AppTypography.appBodySemibold.copy(color = Color.White),
            )
            SFSymbol(name = "qrcode", tint = Color.White, fontSize = 16.sp)
        }
    }
}

// MARK: - QR Modal Overlay

@Composable
private fun QrModalOverlay(payload: String, onDismiss: () -> Unit) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            // Dimmed backdrop. Tap anywhere to dismiss (the card too).
            .background(Color(0xFF030303).copy(alpha = 0.85f))
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
            ) { onDismiss() },
        contentAlignment = Alignment.Center,
    ) {
        QrCard(
            payload = payload,
            modifier = Modifier.padding(horizontal = 24.dp),
        )
    }
}

/**
 * Gradient QR card: white QR modules on a lighter translucent-white panel,
 * inset within a saturated gradient container whose bottom band carries the
 * caption — mirrors `QRCodeCard`'s gradient `invert` style (Figma 7585-11952).
 */
@Composable
private fun QrCard(payload: String, modifier: Modifier = Modifier) {
    val matrix = remember(payload) { qrMatrix(payload) }

    Column(
        verticalArrangement = Arrangement.spacedBy(6.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = modifier
            .widthIn(max = 354.dp)
            .clip(RoundedCornerShape(18.dp))
            .background(AppTheme.purpleCyanGradient)
            .padding(3.dp),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(1f)
                .clip(RoundedCornerShape(15.dp))
                .background(Color.White.copy(alpha = 0.20f))
                .padding(20.dp),
        ) {
            if (matrix != null) {
                Canvas(modifier = Modifier.fillMaxSize()) {
                    drawQrMatrix(matrix, size)
                }
            }
        }

        BasicText(
            text = "Share your address through QR code",
            style = AppTypography.appCaptionMedium.copy(
                color = Color.White,
                textAlign = TextAlign.Center,
            ),
            modifier = Modifier
                .padding(horizontal = 18.dp)
                .padding(top = 4.dp, bottom = 6.dp),
        )
    }
}

/** zxing QR generation — the Android analogue of iOS's CIQRCodeGenerator pipeline. */
private fun qrMatrix(payload: String): BitMatrix? {
    if (payload.isEmpty()) return null
    return try {
        QRCodeWriter().encode(
            payload,
            BarcodeFormat.QR_CODE,
            0,
            0,
            mapOf(
                EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M,
                EncodeHintType.MARGIN to 0,
            ),
        )
    } catch (e: Exception) {
        null
    }
}

/** Paint set modules white; the translucent panel shows through unset cells. */
private fun androidx.compose.ui.graphics.drawscope.DrawScope.drawQrMatrix(
    matrix: BitMatrix,
    canvasSize: Size,
) {
    val cols = matrix.width
    val rows = matrix.height
    if (cols == 0 || rows == 0) return
    val cell = minOf(canvasSize.width / cols, canvasSize.height / rows)
    val offsetX = (canvasSize.width - cell * cols) / 2f
    val offsetY = (canvasSize.height - cell * rows) / 2f
    for (y in 0 until rows) {
        for (x in 0 until cols) {
            if (matrix.get(x, y)) {
                drawRect(
                    color = Color.White,
                    topLeft = Offset(offsetX + x * cell, offsetY + y * cell),
                    size = Size(cell + 0.5f, cell + 0.5f),
                )
            }
        }
    }
}

// MARK: - Bottom Actions

@Composable
private fun BottomActions(
    enabled: Boolean,
    onCopyTap: () -> Unit,
    onShareTap: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = modifier.fillMaxWidth(),
    ) {
        Box(modifier = Modifier.alpha(if (enabled) 1f else 0.5f)) {
            CopyFeedbackButton(action = { if (enabled) onCopyTap() }) { copied ->
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(CircleShape)
                        .background(AppTheme.purpleCyanGradient)
                        .padding(vertical = 14.dp),
                ) {
                    Spacer(modifier = Modifier.weight(1f))
                    SFSymbol(
                        name = if (copied) "checkmark" else "square.on.square",
                        tint = Color.White,
                        fontSize = 18.sp,
                    )
                    BasicText(
                        text = if (copied) "Copied!" else "Copy address",
                        style = AppTypography.appCardTitle.copy(color = Color.White),
                    )
                    Spacer(modifier = Modifier.weight(1f))
                }
            }
        }

        Row(
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .alpha(if (enabled) 1f else 0.5f)
                .scaleClickable(enabled = enabled) { onShareTap() },
        ) {
            BasicText(
                text = "Share address",
                style = AppTypography.appBodyMedium.copy(color = Color.White),
            )
            BasicText(
                text = "↗",
                style = AppTypography.appBodySemibold.copy(color = Color.White),
            )
        }
    }
}
