package com.wa2port.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.wa2port.android.AppViewModel
import com.wa2port.android.Screen
import com.wa2port.android.sync.TitleSyncFeedback
import com.wa2port.android.update.UpdateState
import com.wa2port.core.sync.LatestSaveLabel
import kotlinx.coroutines.delay

/**
 * Title: 「继续 Continue」 (newest save, when any), start IC/CC, load, galleries, config, asset
 * folder setup, version + 检查更新 (update overlay), and the one-tap 「同步存档 Sync Saves」 button
 * (newest save time; [AppViewModel.titleSync]). The menu is a compact two-column grid so every
 * entry fits a ~405 dp-high landscape screen without scrolling. Compact ([LocalCompact], §3.5): a
 * single scrolling Column (hero, then full-width buttons; one button per row below 480 dp).
 */
@Composable
fun TitleScreen(vm: AppViewModel) {
    val ready = vm.assetRoot != null
    var showFeedbackDialog by rememberSaveable { mutableStateOf(false) }
    // Every return to the title (gameplay, Save / Load, Settings…) re-reads the newest save so the
    // sync button's time and 「继续」 are never stale.
    LaunchedEffect(Unit) { vm.refreshContinuable() }
    BoxWithConstraints(
        Modifier
            .fillMaxSize()
            .background(Brush.verticalGradient(listOf(Color(0xFF1B2744), Wa2Colors.Night, Color(0xFF05070D)))),
    ) {
        if (LocalCompact.current) {
            // Compact (§3.5): one scrolling Column — hero on top, buttons full width below.
            val singleColumn = maxWidth < 480.dp
            Column(
                Modifier
                    .fillMaxSize()
                    .screenSafePadding()
                    .verticalScroll(rememberScrollState())
                    .padding(16.dp),
            ) {
                TitleHero(vm, ready, compact = true)
                Spacer(Modifier.height(16.dp))
                TitleButtons(vm, ready, singleColumn = singleColumn, modifier = Modifier.fillMaxWidth())
            }
        } else {
            Row(
                Modifier.fillMaxSize().screenSafePadding().padding(horizontal = 32.dp, vertical = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f).padding(end = 16.dp)) {
                    TitleHero(vm, ready, compact = false)
                }
                TitleButtons(
                    vm, ready, singleColumn = false,
                    modifier = Modifier.width(360.dp).fillMaxHeight().verticalScroll(rememberScrollState()),
                )
            }
        }
        vm.titleSync.feedback?.let { fb ->
            SyncFeedbackPill(fb, onDismiss = { vm.titleSync.consumeFeedback(fb.id) }, modifier = Modifier.align(Alignment.BottomCenter))
        }
        if (vm.update.dialogOpen) {
            UpdateDialog(
                vm.update,
                onDismiss = { vm.update.dialogOpen = false },
                onOpenFeedback = {
                    vm.update.dialogOpen = false
                    showFeedbackDialog = true
                },
            )
            BackHandler { vm.update.dialogOpen = false }
        }
        if (showFeedbackDialog) {
            AgentFeedbackDialog(
                settings = vm.settings,
                onChange = vm::updateSettings,
                onDismiss = { showFeedbackDialog = false },
                currentVersion = vm.update.currentVersion,
            )
        }
    }
}

/** Title, version line, pills (update · 同步存档 · ⟳ orientation) and the asset path. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TitleHero(vm: AppViewModel, ready: Boolean, compact: Boolean) {
    val strings = LocalAppStrings.current
    val isPortrait = LocalIsPortrait.current
    Text(
        "WHITE ALBUM 2", color = Wa2Colors.Text, fontSize = if (compact) 30.sp else 40.sp,
        fontWeight = FontWeight.Light, letterSpacing = if (compact) 4.sp else 6.sp,
    )
    Text(strings.titleSubtitle(vm.update.currentVersion), color = Wa2Colors.Accent, fontSize = 18.sp)
    Spacer(Modifier.height(10.dp))
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(Modifier.align(Alignment.CenterVertically)) {
            UpdatePill(vm.update) {
                vm.update.dialogOpen = true
                if (vm.update.state is UpdateState.Idle || vm.update.state is UpdateState.Error) vm.update.checkForUpdates()
            }
        }
        SyncSavesButton(vm, Modifier.align(Alignment.CenterVertically))
        TitlePill(
            if (isPortrait) strings.titleLandscapePill else strings.titlePortraitPill,
            Modifier.align(Alignment.CenterVertically),
        ) { vm.updateSettings { it.copy(orientation = it.orientation.toggle(isPortrait)) } }
    }
    Spacer(Modifier.height(12.dp))
    Text(
        if (ready) strings.titleAssetsReady(vm.assetRoot?.absolutePath.orEmpty()) else strings.titleAssetsMissing,
        color = if (ready) Wa2Colors.TextDim else Color(0xFFFFB0A0),
        fontSize = 12.sp,
        maxLines = if (compact) 2 else Int.MAX_VALUE,
        overflow = if (compact) TextOverflow.Ellipsis else TextOverflow.Clip,
    )
}

/**
 * 「同步存档 Sync Saves」: cloud-sync icon, label and the newest local save time (auto / quick /
 * manual — the 「继续」 set) as subtitle; spinner + 「同步中…」 while any sync runs (taps ignored).
 * Connected: syncs right here. Not connected: opens Settings → Cloud Sync. Texts may wrap (never
 * clipped) and the FlowRow moves the button to its own row on narrow (360 dp) screens.
 */
@Composable
private fun SyncSavesButton(vm: AppViewModel, modifier: Modifier = Modifier) {
    val strings = LocalAppStrings.current
    val syncState by vm.cloudSync.uiState.collectAsState()
    val busy = vm.titleSync.syncing || syncState.isSyncing || syncState.isResolvingConflict
    val subtitle = LatestSaveLabel.subtitle(vm.latestContinuable?.timestamp, System.currentTimeMillis(), strings, syncing = busy)
    val shape = RoundedCornerShape(24.dp)
    Row(
        modifier
            .heightIn(min = 48.dp)
            .clip(shape)
            .background(Color(0x66203A60))
            .border(1.dp, Wa2Colors.Accent, shape)
            .clickable(enabled = !busy) { vm.titleSync.onTap() }
            .clearAndSetSemantics {
                role = Role.Button
                contentDescription = "${strings.titleSyncSaves}, $subtitle"
            }
            .padding(start = 12.dp, end = 16.dp, top = 5.dp, bottom = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(Modifier.size(22.dp), contentAlignment = Alignment.Center) {
            if (busy) {
                CircularProgressIndicator(Modifier.size(18.dp), color = Wa2Colors.Accent, strokeWidth = 2.dp)
            } else {
                Icon(CloudSyncIcon, contentDescription = null, tint = Wa2Colors.Accent, modifier = Modifier.size(22.dp))
            }
        }
        Column {
            Text(strings.titleSyncSaves, color = Wa2Colors.Accent, fontSize = 13.sp, fontWeight = FontWeight.Medium)
            Text(subtitle, color = Wa2Colors.TextDim, fontSize = 11.sp)
        }
    }
}

/** Non-blocking sync result pill at the bottom of the title; auto-hides (tap to dismiss early). */
@Composable
private fun SyncFeedbackPill(fb: TitleSyncFeedback, onDismiss: () -> Unit, modifier: Modifier = Modifier) {
    LaunchedEffect(fb.id) {
        delay(if (fb.isError) 5_000L else 3_500L)
        onDismiss()
    }
    val shape = RoundedCornerShape(20.dp)
    Text(
        fb.message,
        color = if (fb.isError) Color(0xFFFFB0A0) else Wa2Colors.Text,
        fontSize = 13.sp,
        textAlign = TextAlign.Center,
        modifier = modifier
            .screenSafePadding()
            .padding(horizontal = 24.dp, vertical = 24.dp)
            .widthIn(max = 520.dp)
            .clip(shape)
            .background(Color(0xE6101A30))
            .border(1.dp, if (fb.isError) Color(0xFFFF8A80) else Wa2Colors.Accent, shape)
            .clickable(onClick = onDismiss)
            .semantics { liveRegion = LiveRegionMode.Polite }
            .padding(horizontal = 16.dp, vertical = 10.dp),
    )
}

/** Cloud outline with the Material sync arrows inside (one tint; no emoji). */
private val CloudSyncIcon: ImageVector by lazy {
    ImageVector.Builder(name = "CloudSync", defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f)
        .addGroup(name = "cloud", scaleX = 0.92f, scaleY = 0.92f, pivotX = 12f, pivotY = 12f)
        .addPath(
            pathData = addPathNodes(
                "M19.35,10.04C18.67,6.59 15.64,4 12,4 9.11,4 6.6,5.64 5.35,8.04 2.34,8.36 0,10.91 0,14c0,3.31 2.69,6 6,6h13c2.76,0 5,-2.24 5,-5 0,-2.64 -2.05,-4.78 -4.65,-4.96z",
            ),
            stroke = SolidColor(Color.White),
            strokeLineWidth = 1.7f,
            strokeLineCap = StrokeCap.Round,
            strokeLineJoin = StrokeJoin.Round,
        )
        .clearGroup()
        .addGroup(name = "arrows", scaleX = 0.4f, scaleY = 0.4f, pivotX = 12f, pivotY = 12f, translationY = 1.6f)
        .addPath(
            pathData = addPathNodes(
                "M12,4V1L8,5l4,4V6c3.31,0 6,2.69 6,6 0,1.01 -0.25,1.97 -0.7,2.8l1.46,1.46C19.54,15.03 20,13.57 20,12c0,-4.42 -3.58,-8 -8,-8zM12,18c-3.31,0 -6,-2.69 -6,-6 0,-1.01 0.25,-1.97 0.7,-2.8L5.24,7.74C4.46,8.97 4,10.43 4,12c0,4.42 3.58,8 8,8v3l4,-4 -4,-4v3z",
            ),
            fill = SolidColor(Color.White),
        )
        .clearGroup()
        .build()
}

/** Accent-bordered rounded pill on the title hero (⟳ orientation). */
@Composable
private fun TitlePill(label: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Box(
        modifier
            .heightIn(min = 38.dp)
            .clip(RoundedCornerShape(19.dp))
            .background(Color(0x66203A60))
            .border(1.dp, Wa2Colors.Accent, RoundedCornerShape(19.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 6.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = Wa2Colors.Accent, fontSize = 13.sp, fontWeight = FontWeight.Medium)
    }
}

/**
 * The title menu. WIDE: the 360 dp scrolling column passed in [modifier]; compact: full width inside
 * the outer scrolling Column (no scroll of its own). [singleColumn] stacks every button (< 480 dp).
 */
@Composable
private fun TitleButtons(vm: AppViewModel, ready: Boolean, singleColumn: Boolean, modifier: Modifier) {
    val strings = LocalAppStrings.current
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically)) {
        vm.latestContinuable?.let { latest ->
            TitleButton(
                strings.titleContinue,
                strings.titleContinueSub(sceneLabel(latest.scene, strings), relativeTimeText(latest.timestamp, strings = strings)),
                enabled = ready, primary = true, modifier = Modifier.fillMaxWidth(),
            ) { vm.continueLatest() }
        }
        TitleRow(
            singleColumn,
            { m -> TitleButton(strings.titleIc, strings.titleIcSub, enabled = ready, modifier = m) { vm.startGame("1001") } },
            { m -> TitleButton(strings.titleCc, strings.titleCcSub, enabled = ready, modifier = m) { vm.startGame("2001") } },
        )
        TitleRow(
            singleColumn,
            { m -> TitleButton(strings.titleLoad, null, enabled = ready, modifier = m) { vm.navigate(Screen.Load) } },
            { m -> TitleButton(strings.titleSceneReplay, null, enabled = ready, modifier = m) { vm.navigate(Screen.SceneReplay) } },
        )
        TitleRow(
            singleColumn,
            { m -> TitleButton(strings.titleCgGallery, null, enabled = ready, modifier = m) { vm.navigate(Screen.Gallery) } },
            { m -> TitleButton(strings.titleBgmGallery, null, enabled = ready, modifier = m) { vm.navigate(Screen.BgmGallery) } },
        )
        TitleRow(
            singleColumn,
            { m -> TitleButton(strings.titleConfig, null, modifier = m) { vm.openConfig(ConfigCategory.ALL) } },
            { m -> TitleButton(strings.titleAssets, null, modifier = m) { vm.navigate(Screen.Assets) } },
        )
    }
}

/** Two equal-width title buttons side by side, or stacked full width when [single] (compact < 480 dp). */
@Composable
private fun TitleRow(single: Boolean, left: @Composable (Modifier) -> Unit, right: @Composable (Modifier) -> Unit) {
    if (single) {
        left(Modifier.fillMaxWidth())
        right(Modifier.fillMaxWidth())
        return
    }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        left(Modifier.weight(1f))
        right(Modifier.weight(1f))
    }
}

/** Compact bilingual title button (≥ 48 dp touch height); [primary] = accent border (「继续」). */
@Composable
private fun TitleButton(
    title: String,
    subtitle: String?,
    enabled: Boolean = true,
    primary: Boolean = false,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(10.dp)
    val border = when {
        !enabled -> Color(0x33FFFFFF)
        primary -> Wa2Colors.Accent
        else -> Wa2Colors.AccentDim
    }
    Column(
        modifier
            .heightIn(min = 48.dp)
            .clip(shape)
            .background(if (!enabled) Color(0x33202030) else if (primary) Color(0x99203A60) else Color(0x66203050))
            .border(BorderStroke(if (primary) 1.5.dp else 1.dp, border), shape)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 5.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            title, color = if (enabled) Wa2Colors.Text else Wa2Colors.TextDim,
            fontSize = if (primary) 18.sp else 14.sp, fontWeight = FontWeight.Medium,
            textAlign = TextAlign.Center, maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
        if (subtitle != null) {
            Text(subtitle, color = Wa2Colors.TextDim, fontSize = 11.sp, textAlign = TextAlign.Center, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}
