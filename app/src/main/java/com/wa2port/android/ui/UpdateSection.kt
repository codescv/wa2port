package com.wa2port.android.ui

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ResolveInfo
import android.net.Uri
import android.os.Build
import android.os.Process
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.wa2port.android.BuildConfig
import com.wa2port.android.data.Settings
import com.wa2port.android.diag.AndroidLogcatReader
import com.wa2port.android.diag.CrashLogRecorder
import com.wa2port.android.game.GameSession
import com.wa2port.android.update.UpdateController
import com.wa2port.android.update.UpdateState
import com.wa2port.core.diag.CrashLogStorage
import com.wa2port.core.diag.ProcessLogcatReader
import com.wa2port.core.diag.Wa2DiagLog
import com.wa2port.core.i18n.Wa2I18n
import com.wa2port.core.update.AgentFeedbackHelper
import com.wa2port.core.update.AgentFeedbackMail
import com.wa2port.core.update.FeedbackEmailTargetResolver
import com.wa2port.core.update.FeedbackGameContext
import com.wa2port.core.update.FeedbackSendIntentSpec
import com.wa2port.core.update.ReleaseInfo
import com.wa2port.core.update.ResolvedEmailActivity
import java.io.File
import java.io.IOException
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val UPDATE_ERR = Color(0xFFFFB0A0)
private val UPDATE_OK = Color(0xFF8FD3A8)

/**
 * In-layout update overlay for the title screen (no window `Dialog`: a new window would steal focus
 * and flash the hidden system bars). Tapping the scrim dismisses it, except while downloading.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun UpdateDialog(
    update: UpdateController,
    onDismiss: () -> Unit,
    onOpenFeedback: (() -> Unit)? = null,
) {
    val noRipple = remember { MutableInteractionSource() }
    Box(
        Modifier
            .fillMaxSize()
            .background(Color(0xAA000000))
            .clickable(interactionSource = noRipple, indication = null) {
                if (update.state !is UpdateState.Downloading) onDismiss()
            }
            .screenSafePadding(),
        contentAlignment = Alignment.Center,
    ) {
        val shape = RoundedCornerShape(14.dp)
        val compact = LocalCompact.current
        Column(
            Modifier
                .padding(horizontal = if (compact) 12.dp else 24.dp, vertical = 24.dp)
                .widthIn(max = 560.dp)
                .fillMaxWidth()
                .clip(shape)
                .background(Wa2Colors.Panel)
                .border(BorderStroke(1.dp, Wa2Colors.AccentDim), shape)
                // Swallow taps so they do not reach the scrim.
                .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {}
                .padding(horizontal = if (compact) 16.dp else 20.dp, vertical = 12.dp),
        ) {
            val strings = LocalAppStrings.current
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(strings.updateDialogTitle, color = Wa2Colors.Text, fontSize = 20.sp, modifier = Modifier.weight(1f))
                CloseButton(onDismiss)
            }
            Text(strings.updateCurrentVersion(update.currentVersion), color = Wa2Colors.TextDim, fontSize = 12.sp)
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState())) {
                UpdateStatusBlock(update, compact = false, onDismiss = onDismiss)
                if (onOpenFeedback != null) {
                    FlowRow(Modifier.fillMaxWidth().padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        UpdateButton(strings.updateSendFeedbackBtn, onClick = onOpenFeedback)
                    }
                }
            }
        }
    }
}

/** Title-screen pill: shows the update state at a glance and opens [UpdateDialog]. */
@Composable
fun UpdatePill(update: UpdateController, onClick: () -> Unit) {
    val strings = LocalAppStrings.current
    val s = update.state
    val highlight = s is UpdateState.Available || s is UpdateState.Downloaded
    val label = when (s) {
        UpdateState.Idle, is UpdateState.Error -> strings.updatePillCheck
        UpdateState.Checking -> strings.updatePillChecking
        is UpdateState.UpToDate -> strings.updatePillUpToDate
        is UpdateState.Available -> strings.updatePillAvailable(s.latest.version)
        is UpdateState.Downloading -> strings.updatePillDownloading(s.fraction?.let { "${Math.round(it * 100)}%" } ?: mb(s.downloadedBytes))
        is UpdateState.Downloaded -> strings.updatePillInstall(s.latest.version)
    }
    val shape = RoundedCornerShape(18.dp)
    Box(
        Modifier
            .heightIn(min = 36.dp)
            .clip(shape)
            .background(if (highlight) Wa2Colors.Accent else Wa2Colors.Button)
            .border(BorderStroke(1.dp, Wa2Colors.AccentDim), shape)
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 6.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = if (highlight) Wa2Colors.Night else Wa2Colors.Text, fontSize = 13.sp, fontWeight = FontWeight.Medium)
    }
}

/**
 * The per-state body shared by the dialog and the config section: progress, release notes and the
 * actions available in that state. [compact] (config) omits the long release notes.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun UpdateStatusBlock(update: UpdateController, compact: Boolean, onDismiss: (() -> Unit)? = null) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                update.onHostResume(context)
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    val strings = LocalAppStrings.current
    // Action rows wrap (FlowRow) instead of scrolling sideways, so no button hides off-screen.
    val actions = Modifier.fillMaxWidth().padding(vertical = 6.dp)
    val rowGap = Arrangement.spacedBy(6.dp)
    Column(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        when (val s = update.state) {
            UpdateState.Idle -> if (!compact) {
                Text(strings.updateIdleHint, color = Wa2Colors.TextDim, fontSize = 13.sp)
                FlowRow(actions, horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = rowGap) {
                    UpdateButton(strings.updateCheckBtn, primary = true) { update.checkForUpdates() }
                }
            }
            UpdateState.Checking -> {
                LinearProgressIndicator(Modifier.fillMaxWidth().padding(vertical = 6.dp), color = Wa2Colors.Accent, trackColor = Wa2Colors.Button)
                Text(strings.updateCheckingHint, color = Wa2Colors.TextDim, fontSize = 13.sp)
                FlowRow(actions, verticalArrangement = rowGap) { UpdateButton(strings.commonCancel) { update.cancelDownload() } }
            }
            is UpdateState.UpToDate -> {
                Text(strings.updateUpToDateMsg(update.currentVersion), color = UPDATE_OK, fontSize = 14.sp)
                Text(strings.updateLatestRelease(s.latest.tagName), color = Wa2Colors.TextDim, fontSize = 12.sp)
                FlowRow(actions, horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = rowGap) {
                    UpdateButton(strings.updateCheckAgainBtn) { update.checkForUpdates() }
                    UpdateButton(strings.updateOpenGithubBtn) { update.openInBrowser(context) }
                }
            }
            is UpdateState.Available -> {
                Text(strings.updateNewVersion(s.latest.version), color = Wa2Colors.Accent, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                ReleaseMeta(s.latest)
                if (!compact) ReleaseNotes(s.latest)
                if (s.latest.apkAsset == null) {
                    Text(strings.updateNoApk, color = UPDATE_ERR, fontSize = 13.sp)
                }
                FlowRow(actions, horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = rowGap) {
                    if (s.latest.apkAsset != null) {
                        UpdateButton(if (compact) strings.updateDownloadInstallBtn else strings.updateDownloadInstallNowBtn, primary = true) {
                            update.downloadUpdate(context)
                        }
                    }
                    UpdateButton(strings.updateOpenBrowserBtn) { update.openInBrowser(context) }
                    if (onDismiss != null) UpdateButton(strings.updateLaterBtn) { onDismiss() }
                }
            }
            is UpdateState.Downloading -> {
                val f = s.fraction
                if (f != null) {
                    LinearProgressIndicator(progress = { f }, modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp), color = Wa2Colors.Accent, trackColor = Wa2Colors.Button)
                } else {
                    LinearProgressIndicator(Modifier.fillMaxWidth().padding(vertical = 6.dp), color = Wa2Colors.Accent, trackColor = Wa2Colors.Button)
                }
                val progText = mb(s.downloadedBytes) +
                    (if (s.totalBytes > 0) " / ${mb(s.totalBytes)}" else "") +
                    (f?.let { " · ${Math.round(it * 100)}%" } ?: "")
                Text(
                    strings.updateDownloadingLine(s.latest.version, progText),
                    color = Wa2Colors.Text, fontSize = 13.sp,
                )
                FlowRow(actions, verticalArrangement = rowGap) { UpdateButton(strings.updateCancelDownloadBtn) { update.cancelDownload() } }
            }
            is UpdateState.Downloaded -> {
                Text(strings.updateDownloadedMsg(s.latest.version), color = UPDATE_OK, fontSize = 14.sp)
                Text(
                    strings.updateDownloadedHint,
                    color = Wa2Colors.TextDim, fontSize = 12.sp,
                )
                if (!compact) ReleaseNotes(s.latest)
                FlowRow(actions, horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = rowGap) {
                    UpdateButton(strings.updateReinstallBtn, primary = true) { update.installApk(context) }
                    if (s.latest.apkAsset != null) {
                        UpdateButton(strings.updateRedownloadBtn) { update.downloadUpdate(context) }
                    } else {
                        UpdateButton(strings.updateCheckBtn) { update.checkForUpdates() }
                    }
                }
            }
            is UpdateState.Error -> {
                Text("✗ ${s.message}", color = UPDATE_ERR, fontSize = 13.sp)
                FlowRow(actions, horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = rowGap) {
                    UpdateButton(strings.commonRetry, primary = true) {
                        if (s.lastRelease?.apkAsset != null) update.downloadUpdate(context) else update.checkForUpdates()
                    }
                    UpdateButton(strings.updateOpenGithubBtn) { update.openInBrowser(context) }
                }
            }
        }
    }
}

/** 设置 → 版本与更新: current version + 检查更新 and the shared status block (GitHub releases only). */
@Composable
fun UpdateSettingsSection(update: UpdateController) {
    val strings = LocalAppStrings.current
    SectionTitle(strings.updateSectionTitle)
    OptionRow(strings.updateVersionRow) {
        Text("v${update.currentVersion}", color = Wa2Colors.Text, fontSize = 15.sp, modifier = Modifier.padding(end = 12.dp))
        UpdateButton(if (update.state is UpdateState.Checking) strings.updatePillChecking else strings.updateCheckUpdateBtn, enabled = !update.busy) {
            update.checkForUpdates()
        }
    }
    UpdateStatusBlock(update, compact = true)
}

/**
 * 设置 → Agent 反馈: a compact single-row trigger (local email status + one button).
 * [onOpenFeedback] opens the in-layout [AgentFeedbackDialog].
 */
@Composable
fun AgentFeedbackSection(
    settings: Settings,
    onOpenFeedback: () -> Unit,
) {
    val strings = LocalAppStrings.current
    val email = settings.agentFeedbackEmail
    val emailError = if (email.isEmpty()) null else AgentFeedbackHelper.validateEmail(email, strings)
    SectionTitle(strings.feedbackSectionTitle)
    val compact = LocalCompact.current
    val status: @Composable (Modifier) -> Unit = { extra ->
        Text(
            when {
                email.isEmpty() -> strings.feedbackEmailNotSet
                emailError == null -> "✓ $email"
                else -> strings.feedbackEmailInvalid
            },
            color = when {
                email.isEmpty() -> Wa2Colors.TextDim
                emailError == null -> UPDATE_OK
                else -> UPDATE_ERR
            },
            fontSize = 13.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.widthIn(max = 280.dp).padding(end = 12.dp).then(extra),
        )
    }
    OptionRow(strings.feedbackRowLabel) {
        if (compact) {
            // Narrow panels: the button wraps below the status instead of being crushed.
            WrapRow(compact = true, gap = 0.dp) {
                status(Modifier.align(Alignment.CenterVertically))
                UpdateButton(strings.feedbackWriteBtn, primary = true, onClick = onOpenFeedback)
            }
        } else {
            status(Modifier)
            UpdateButton(strings.feedbackWriteBtn, primary = true, onClick = onOpenFeedback)
        }
    }
}

/**
 * Horizontal group that wraps on narrow ([compact]) panels: a [FlowRow] (items wrap to the next line
 * instead of crushing each other), otherwise today's single centred [Row].
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun WrapRow(compact: Boolean, modifier: Modifier = Modifier, gap: Dp = 8.dp, content: @Composable RowScope.() -> Unit) {
    if (compact) {
        FlowRow(
            modifier,
            horizontalArrangement = Arrangement.spacedBy(gap),
            verticalArrangement = Arrangement.spacedBy(6.dp),
            content = content,
        )
    } else {
        Row(modifier, horizontalArrangement = Arrangement.spacedBy(gap), verticalAlignment = Alignment.CenterVertically, content = content)
    }
}

/**
 * In-layout Agent feedback overlay (no window `Dialog` / `AlertDialog`, styled like [UpdateDialog],
 * so immersive system bars never flash). Fields: **Agent 反馈邮箱** (saved locally to
 * `settings.agentFeedbackEmail`), **标题**, **问题描述**, **增加图片** (system picker) and the
 * optional active WA2 scene/line context. Sends `wa2port: [v1.4.7] <title>`:
 * - text only → `Intent.ACTION_SENDTO` `mailto:`;
 * - with an image → `Intent.ACTION_SEND` carrying a FileProvider copy (`cacheDir/feedback`) as
 *   `EXTRA_STREAM`, sent as an explicit `ACTION_SEND` to the resolved email client's compose activity
 *   (no selector; chooser fallback only when no email client is found).
 *
 * Tapping the scrim dismisses only while the draft is empty, so a half-written report is not lost.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun AgentFeedbackDialog(
    settings: Settings,
    onChange: ((Settings) -> Settings) -> Unit,
    onDismiss: () -> Unit,
    currentVersion: String = AgentFeedbackHelper.DEFAULT_APP_VERSION,
    session: GameSession? = null,
) {
    val strings = LocalAppStrings.current
    val context = LocalContext.current
    val focusManager = LocalFocusManager.current
    val scope = rememberCoroutineScope()
    val resolvedVersion = AgentFeedbackHelper.normalizeVersion(currentVersion)
    val email = settings.agentFeedbackEmail
    val emailError = AgentFeedbackHelper.validateEmail(email, strings)

    var title by rememberSaveable { mutableStateOf("") }
    var feedbackText by rememberSaveable { mutableStateOf("") }
    var attachedImageUri by rememberSaveable { mutableStateOf<Uri?>(null) }
    var attachedImageName by rememberSaveable { mutableStateOf<String?>(null) }
    var includeGameContext by rememberSaveable { mutableStateOf(true) }
    var includeDiagnosticLogs by rememberSaveable { mutableStateOf(true) }
    var statusMessage by remember { mutableStateOf<Pair<String, Boolean>?>(null) }
    var sending by remember { mutableStateOf(false) }

    val pickImage = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) {
            attachedImageUri = uri
            attachedImageName = queryImageDisplayName(context, uri)
            statusMessage = null
        }
    }

    val gameContext = remember(
        session,
        session?.engine?.scene,
        session?.line,
        session?.inReplayMode,
        settings.windowMode,
        settings.lang,
        settings.textScale,
    ) {
        session?.let { s ->
            FeedbackGameContext.fromDialogue(
                scene = s.engine.scene,
                line = s.line,
                decoder = s.engine.decoder,
                sceneTitle = sceneLabel(s.engine.scene),
                windowMode = settings.windowMode.label,
                displayLang = settings.lang.label,
                textScalePercent = settings.textScale,
                inReplayMode = s.inReplayMode,
            )
        }
    }

    val hasDraft = title.isNotBlank() || feedbackText.isNotBlank() || attachedImageUri != null
    BackHandler(onBack = onDismiss)

    fun send() {
        focusManager.clearFocus()
        if (sending) return
        if (emailError != null) {
            statusMessage = emailError to true
            return
        }
        // Toggling diagnostic logs ON never bypasses the content gate (title, description, or image required).
        if (title.isBlank() && feedbackText.isBlank() && attachedImageUri == null) {
            statusMessage = strings.feedbackErrEnterContent to true
            return
        }
        val imageUri = attachedImageUri
        val attachLogs = includeDiagnosticLogs
        val deviceInfo = "${Build.MANUFACTURER} ${Build.MODEL} (Android ${Build.VERSION.RELEASE}, SDK ${Build.VERSION.SDK_INT})"
        val osInfo = "Android ${Build.VERSION.RELEASE} (SDK ${Build.VERSION.SDK_INT})"
        val localeTag = Locale.getDefault().toLanguageTag()
        val effectiveGameContext = if (includeGameContext) gameContext else null
        val imageLabel = if (imageUri != null) attachedImageName ?: "image" else null

        if (imageUri == null && !attachLogs) {
            val mail = AgentFeedbackHelper.prepareMail(
                email = email,
                feedbackText = feedbackText,
                version = resolvedVersion,
                deviceInfo = deviceInfo,
                gameContext = effectiveGameContext,
                title = title,
            )
            statusMessage = launchMailto(context, mail)
            return
        }

        sending = true
        statusMessage = null
        scope.launch {
            val stagedResult = runCatching {
                withContext(Dispatchers.IO) {
                    val staged = ArrayList<StagedFeedbackAttachment>(2)
                    var feedbackDir: File? = null
                    if (imageUri != null) {
                        val dir = prepareFeedbackCacheDir(context)
                        feedbackDir = dir
                        val (file, mimeType) = copyFeedbackImage(context, dir, imageUri, attachedImageName)
                        val contentUri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
                        staged += StagedFeedbackAttachment(
                            contentUri = contentUri,
                            mimeType = mimeType,
                            displayName = imageLabel ?: file.name,
                        )
                    }
                    var logFileName: String? = null
                    if (attachLogs) {
                        // Degrade gracefully if diagnostic log staging fails so feedback still sends.
                        runCatching {
                            val dir = feedbackDir ?: prepareFeedbackCacheDir(context)
                            val nowMs = System.currentTimeMillis()
                            val subjectForLog = AgentFeedbackHelper.buildSubject(
                                feedbackText = feedbackText,
                                version = resolvedVersion,
                                title = title,
                            )
                            val systemLines = AndroidLogcatReader().readRecent(
                                pid = Process.myPid(),
                                windowMs = ProcessLogcatReader.DEFAULT_WINDOW_MS,
                                maxLines = ProcessLogcatReader.DEFAULT_MAX_LINES,
                                timeoutMs = ProcessLogcatReader.DEFAULT_TIMEOUT_MS,
                            )
                            val recentCrash = CrashLogRecorder.readRecentCrashIfFresh(context, nowMs = nowMs)
                            val stateLines = buildList {
                                effectiveGameContext?.let { gc ->
                                    add("scene=${gc.scene} line=${gc.lineNo ?: -1} replay=${gc.inReplayMode}")
                                    gc.windowMode?.let { add("windowMode=$it") }
                                    gc.displayLang?.let { add("displayLang=$it") }
                                    gc.textScalePercent?.let { add("textScale=$it%") }
                                }
                                add("appLanguage=${settings.appLanguage.name}")
                                add("orientation=${settings.orientation.name}")
                            }
                            val reportText = Wa2DiagLog.buildExportReport(
                                subject = subjectForLog,
                                versionName = resolvedVersion,
                                versionCode = BuildConfig.VERSION_CODE,
                                osInfo = osInfo,
                                deviceInfo = deviceInfo,
                                locale = localeTag,
                                userTitle = title,
                                userDescription = feedbackText,
                                stateLines = stateLines,
                                previousCrash = recentCrash,
                                systemLogLines = systemLines,
                                nowMs = nowMs,
                            )
                            val name = Wa2DiagLog.formatAttachmentFilename(nowMs = nowMs)
                            val logFile = File(dir, name)
                            logFile.writeText(reportText, Charsets.UTF_8)
                            val logUri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", logFile)
                            staged += StagedFeedbackAttachment(
                                contentUri = logUri,
                                mimeType = FeedbackEmailTargetResolver.TEXT_PLAIN_MIME,
                                displayName = name,
                            )
                            logFileName = name
                        }
                    }
                    staged to logFileName
                }
            }
            sending = false
            statusMessage = stagedResult.fold(
                onSuccess = { (attachments, logFileName) ->
                    try {
                        val mail = AgentFeedbackHelper.prepareMail(
                            email = email,
                            feedbackText = feedbackText,
                            version = resolvedVersion,
                            deviceInfo = deviceInfo,
                            gameContext = effectiveGameContext,
                            title = title,
                            attachmentName = imageLabel,
                            logAttachmentName = logFileName,
                        )
                        launchAttachmentsMail(context, mail, attachments)
                    } catch (e: Exception) {
                        strings.feedbackErrShareImage(e.message ?: e.javaClass.simpleName) to true
                    }
                },
                onFailure = { e ->
                    val detail = e.message ?: e.javaClass.simpleName
                    val msg = if (imageUri != null) {
                        strings.feedbackErrReadImage(detail)
                    } else {
                        strings.feedbackErrWriteLog(detail)
                    }
                    msg to true
                },
            )
        }
    }

    val noRipple = remember { MutableInteractionSource() }
    Box(
        Modifier
            .fillMaxSize()
            .background(Color(0xAA000000))
            .clickable(interactionSource = noRipple, indication = null) {
                focusManager.clearFocus()
                if (!hasDraft && !sending) onDismiss()
            }
            .screenSafePadding(),
        contentAlignment = Alignment.Center,
    ) {
        val shape = RoundedCornerShape(14.dp)
        val compact = LocalCompact.current
        Column(
            Modifier
                .padding(horizontal = if (compact) 12.dp else 24.dp, vertical = 12.dp)
                .widthIn(max = 640.dp)
                .fillMaxWidth()
                .clip(shape)
                .background(Wa2Colors.Panel)
                .border(BorderStroke(1.dp, Wa2Colors.AccentDim), shape)
                // Swallow taps so they do not reach the scrim.
                .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {}
                .padding(horizontal = if (compact) 16.dp else 20.dp, vertical = 10.dp),
        ) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(strings.feedbackDialogTitle, color = Wa2Colors.Text, fontSize = 20.sp, modifier = Modifier.weight(1f))
                CloseButton(onDismiss)
            }
            Text(
                strings.feedbackDialogHint(resolvedVersion),
                color = Wa2Colors.TextDim,
                fontSize = 12.sp,
            )
            Column(
                Modifier
                    .fillMaxWidth()
                    .weight(1f, fill = false)
                    .verticalScroll(rememberScrollState())
                    .padding(top = 4.dp),
            ) {
                OutlinedTextField(
                    value = email,
                    onValueChange = { next ->
                        statusMessage = null
                        onChange { it.copy(agentFeedbackEmail = AgentFeedbackHelper.normalizeEmail(next)) }
                    },
                    modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
                    singleLine = true,
                    label = { Text(strings.feedbackEmailFieldLabel, fontSize = 12.sp) },
                    placeholder = { Text(AgentFeedbackHelper.PLACEHOLDER_EMAIL, fontSize = 13.sp, color = Wa2Colors.TextDim) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next),
                    colors = feedbackFieldColors(),
                )
                Text(
                    when {
                        email.isEmpty() -> strings.feedbackEmailHelperEmpty(AgentFeedbackHelper.PLACEHOLDER_EMAIL)
                        emailError == null -> strings.feedbackEmailHelperSaved(email)
                        else -> "✗ $emailError"
                    },
                    color = when {
                        email.isEmpty() -> Wa2Colors.TextDim
                        emailError == null -> UPDATE_OK
                        else -> UPDATE_ERR
                    },
                    fontSize = 11.sp,
                    modifier = Modifier.padding(start = 4.dp, bottom = 2.dp),
                )

                OutlinedTextField(
                    value = title,
                    onValueChange = {
                        title = it.replace('\n', ' ').replace('\r', ' ')
                        statusMessage = null
                    },
                    modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
                    singleLine = true,
                    label = { Text(strings.feedbackTitleFieldLabel, fontSize = 12.sp) },
                    placeholder = { Text(strings.feedbackTitlePlaceholder, fontSize = 12.sp, color = Wa2Colors.TextDim) },
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
                    colors = feedbackFieldColors(),
                )

                OutlinedTextField(
                    value = feedbackText,
                    onValueChange = {
                        feedbackText = it
                        statusMessage = null
                    },
                    modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
                    label = { Text(strings.feedbackDescFieldLabel, fontSize = 12.sp) },
                    placeholder = {
                        Text(
                            strings.feedbackDescPlaceholder,
                            fontSize = 12.sp,
                            color = Wa2Colors.TextDim,
                        )
                    },
                    minLines = 3,
                    maxLines = 6,
                    colors = feedbackFieldColors(),
                )

                WrapRow(compact, Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
                    UpdateButton(
                        if (attachedImageUri == null) strings.feedbackAddImage else strings.feedbackChangeImage,
                        enabled = !sending,
                    ) {
                        focusManager.clearFocus()
                        try {
                            pickImage.launch("image/*")
                        } catch (_: ActivityNotFoundException) {
                            statusMessage = strings.feedbackNoImagePicker to true
                        }
                    }
                    if (attachedImageUri != null) {
                        Text(
                            "🖼 ${attachedImageName ?: "image"}",
                            color = Wa2Colors.Text,
                            fontSize = 13.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false).align(Alignment.CenterVertically),
                        )
                        UpdateButton(strings.commonRemove, enabled = !sending) {
                            attachedImageUri = null
                            attachedImageName = null
                            statusMessage = null
                        }
                    }
                }

                if (gameContext != null && gameContext.scene.isNotBlank()) {
                    OptionRow(strings.feedbackSceneContextLabel) {
                        val toggle = @Composable {
                            Segmented(
                                options = listOf(true to strings.feedbackAttachOn, false to strings.feedbackAttachOff),
                                selected = includeGameContext,
                                onSelect = { includeGameContext = it },
                            )
                        }
                        if (compact) {
                            // Narrow: the scene badge becomes a caption below the toggle.
                            Column {
                                toggle()
                                Text(gameContext.summaryBadge(strings), color = Wa2Colors.TextDim, fontSize = 12.sp, modifier = Modifier.padding(top = 4.dp))
                            }
                        } else {
                            toggle()
                            Text(
                                "  ${gameContext.summaryBadge(strings)}",
                                color = Wa2Colors.TextDim,
                                fontSize = 12.sp,
                            )
                        }
                    }
                }

                OptionRow(strings.feedbackIncludeLogsLabel) {
                    val toggle = @Composable {
                        Segmented(
                            options = listOf(true to strings.feedbackAttachOn, false to strings.feedbackAttachOff),
                            selected = includeDiagnosticLogs,
                            onSelect = { includeDiagnosticLogs = it },
                        )
                    }
                    if (compact) {
                        Column {
                            toggle()
                            Text(strings.feedbackIncludeLogsHint, color = Wa2Colors.TextDim, fontSize = 11.sp, modifier = Modifier.padding(top = 4.dp))
                        }
                    } else {
                        toggle()
                        Text(
                            "  ${strings.feedbackIncludeLogsHint}",
                            color = Wa2Colors.TextDim,
                            fontSize = 11.sp,
                        )
                    }
                }

                val previewSubject = AgentFeedbackHelper.buildSubject(
                    feedbackText = feedbackText,
                    version = resolvedVersion,
                    title = title,
                )
                Text(
                    strings.feedbackSubjectPreview(previewSubject),
                    color = Wa2Colors.TextDim,
                    fontSize = 11.sp,
                    modifier = Modifier.padding(start = 4.dp, top = 2.dp, bottom = 2.dp),
                )
            }

            statusMessage?.let { (msg, isError) ->
                Text(
                    (if (isError) "✗ " else "✓ ") + msg,
                    color = if (isError) UPDATE_ERR else UPDATE_OK,
                    fontSize = 13.sp,
                    modifier = Modifier.padding(top = 4.dp),
                )
            }
            val canSend = emailError == null && (title.isNotBlank() || feedbackText.isNotBlank() || attachedImageUri != null) && !sending
            FlowRow(
                Modifier.fillMaxWidth().padding(vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                UpdateButton(
                    when {
                        sending -> strings.feedbackPreparingBtn
                        attachedImageUri != null && includeDiagnosticLogs -> strings.feedbackSendWithAttachmentsBtn
                        attachedImageUri != null -> strings.feedbackSendWithImageBtn
                        else -> strings.feedbackSendBtn
                    },
                    primary = canSend,
                    enabled = !sending,
                ) { send() }
                if (hasDraft) {
                    UpdateButton(strings.commonClear, enabled = !sending) {
                        title = ""
                        feedbackText = ""
                        attachedImageUri = null
                        attachedImageName = null
                        statusMessage = null
                    }
                }
                UpdateButton(strings.commonClose, onClick = onDismiss)
            }
        }
    }
}

/** FileProvider-shared cache subdirectory for feedback attachments (see `res/xml/file_paths.xml`). */
private const val FEEDBACK_CACHE_DIR = "feedback"

private data class StagedFeedbackAttachment(
    val contentUri: Uri,
    val mimeType: String,
    val displayName: String,
)

/** Ensures `cacheDir/feedback` exists and purges ONLY stale files older than 24h (keeps fresh siblings). */
private fun prepareFeedbackCacheDir(context: Context): File {
    val dir = File(context.cacheDir, FEEDBACK_CACHE_DIR)
    if (!dir.isDirectory && !dir.mkdirs()) throw IOException(Wa2I18n.s.feedbackErrCreateCacheDir)
    CrashLogStorage.purgeStaleFiles(dir)
    return dir
}

/** Display name of a picked document (`OpenableColumns.DISPLAY_NAME`), sanitized for the email body. */
private fun queryImageDisplayName(context: Context, uri: Uri): String? {
    val name = runCatching {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            val idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (idx >= 0 && c.moveToFirst()) c.getString(idx) else null
        }
    }.getOrNull()
    return AgentFeedbackHelper.normalizeAttachmentName(name)
        ?: AgentFeedbackHelper.normalizeAttachmentName(uri.lastPathSegment)
}

/**
 * Copies the picked image into `cacheDir/feedback` without wiping sibling staged files (such as
 * diagnostic `.txt` logs). Returns the copy and its MIME type. Runs on [Dispatchers.IO].
 */
private fun copyFeedbackImage(context: Context, dir: File, source: Uri, displayName: String?): Pair<File, String> {
    val resolver = context.contentResolver
    val mimeType = resolver.getType(source)?.takeIf { it.startsWith("image/") } ?: "image/*"
    val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mimeType)
        ?: displayName?.substringAfterLast('.', "")?.lowercase(Locale.ROOT)?.takeIf { it.matches(Regex("[a-z0-9]{1,5}")) }
        ?: "jpg"
    val out = File(dir, "wa2port_feedback_${System.currentTimeMillis()}.$ext")
    val input = resolver.openInputStream(source) ?: throw IOException(Wa2I18n.s.feedbackErrOpenImage)
    input.use { inp -> out.outputStream().use { inp.copyTo(it) } }
    return out to mimeType
}

/** Text-only feedback: `Intent.ACTION_SENDTO` with the encoded `mailto:` URI, fallback `ACTION_SEND` `message/rfc822` chooser. */
private fun launchMailto(context: Context, mail: AgentFeedbackMail): Pair<String, Boolean> {
    val intent = Intent(Intent.ACTION_SENDTO, Uri.parse(mail.mailtoUri)).apply {
        if (context !is Activity) addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    return try {
        context.startActivity(intent)
        Wa2I18n.s.feedbackOpenedEmail(mail.toEmail) to false
    } catch (_: ActivityNotFoundException) {
        val fallback = Intent(Intent.ACTION_SEND).apply {
            type = FeedbackEmailTargetResolver.RFC822_MIME
            putExtra(Intent.EXTRA_EMAIL, arrayOf(mail.toEmail))
            putExtra(Intent.EXTRA_SUBJECT, mail.subject)
            putExtra(Intent.EXTRA_TEXT, mail.body)
        }
        val chooser = Intent.createChooser(fallback, Wa2I18n.s.feedbackShareChooserTitle).apply {
            if (context !is Activity) addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        try {
            context.startActivity(chooser)
            Wa2I18n.s.feedbackOpenedShareSheet to false
        } catch (_: ActivityNotFoundException) {
            Wa2I18n.s.feedbackNoEmailApp to true
        } catch (e: Exception) {
            Wa2I18n.s.feedbackCannotOpenEmail(e.message ?: e.javaClass.simpleName) to true
        }
    } catch (e: Exception) {
        Wa2I18n.s.feedbackCannotOpenEmail(e.message ?: e.javaClass.simpleName) to true
    }
}

/**
 * Feedback with 1 attachment (`ACTION_SEND`) or 2+ attachments (`ACTION_SEND_MULTIPLE`).
 * Probes `mailto:` handlers, resolves each package's matching compose activity using action-aware
 * queries (`(pkg, action, mime)`), grants read permission on EVERY attachment URI, populates
 * `ClipData` with ALL URIs, keeps `EXTRA_TEXT` as a plain `String`, and NEVER sets a `selector`.
 * Falls back to a chooser only when no email client exposes a matching compose activity.
 */
private fun launchAttachmentsMail(
    context: Context,
    mail: AgentFeedbackMail,
    attachments: List<StagedFeedbackAttachment>,
): Pair<String, Boolean> {
    if (attachments.isEmpty()) return launchMailto(context, mail)
    val uris = attachments.map { it.contentUri }
    val mimes = attachments.map { it.mimeType }
    val isMultiple = attachments.size >= 2

    val pm = context.packageManager
    val mailtoProbe = Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:"))
    val defaultMailto = pm.resolveDefaultActivity(mailtoProbe)
    val mailtoActivities = (
        pm.queryActivitiesSafe(mailtoProbe, PackageManager.MATCH_DEFAULT_ONLY) +
            pm.queryActivitiesSafe(mailtoProbe, 0)
        ).distinct()

    val targets = FeedbackEmailTargetResolver.resolveComposeTargets(
        defaultMailto = defaultMailto,
        mailtoActivities = mailtoActivities,
        attachmentMimes = mimes,
    ) { pkg, action, mime ->
        val probe = Intent(action).setType(mime).setPackage(pkg)
        pm.queryActivitiesSafe(probe, PackageManager.MATCH_DEFAULT_ONLY)
            .ifEmpty { pm.queryActivitiesSafe(probe, 0) }
    }
    for (target in targets) {
        val spec = FeedbackEmailTargetResolver.buildAttachmentsSendSpec(mail, target, uris.map { it.toString() })
        for (uri in uris) {
            runCatching { context.grantUriPermission(target.packageName, uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
        }
        val intent = spec.toIntent(uris).apply {
            if (context !is Activity) addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        if (context.tryStart(intent)) {
            val status = if (isMultiple || mail.logAttachmentName != null) {
                Wa2I18n.s.feedbackOpenedAttachmentsEmail(mail.toEmail)
            } else {
                Wa2I18n.s.feedbackOpenedImageEmail(mail.toEmail)
            }
            return status to false
        }
    }

    // Last resort: no email client exposes a visible compose activity for the required action/MIME.
    val fallbackMime = if (isMultiple) {
        FeedbackEmailTargetResolver.commonMimeType(mimes)
    } else {
        mimes.firstOrNull()?.ifBlank { FeedbackEmailTargetResolver.WILDCARD_MIME }
            ?: FeedbackEmailTargetResolver.WILDCARD_MIME
    }
    val fallbackAction = if (isMultiple) Intent.ACTION_SEND_MULTIPLE else Intent.ACTION_SEND
    val clipLabel = if (isMultiple) FeedbackEmailTargetResolver.MULTI_CLIP_LABEL else FeedbackEmailTargetResolver.CLIP_LABEL
    val fallbackSend = Intent(fallbackAction).apply {
        type = fallbackMime
        putExtra(Intent.EXTRA_EMAIL, arrayOf(mail.toEmail))
        putExtra(Intent.EXTRA_SUBJECT, mail.subject)
        putExtra(Intent.EXTRA_TEXT, mail.body)
        if (isMultiple) {
            putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(uris))
        } else {
            putExtra(Intent.EXTRA_STREAM, uris.first())
        }
        clipData = buildAttachmentsClipData(clipLabel, uris)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    val chooser = Intent.createChooser(fallbackSend, Wa2I18n.s.feedbackShareChooserTitle).apply {
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        if (context !is Activity) addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    return try {
        context.startActivity(chooser)
        Wa2I18n.s.feedbackOpenedShareSheet to false
    } catch (_: ActivityNotFoundException) {
        Wa2I18n.s.feedbackNoEmailApp to true
    } catch (e: Exception) {
        Wa2I18n.s.feedbackCannotOpenEmail(e.message ?: e.javaClass.simpleName) to true
    }
}

private fun buildAttachmentsClipData(label: String, uris: List<Uri>): ClipData {
    val clip = ClipData.newRawUri(label, uris[0])
    for (i in 1 until uris.size) {
        clip.addItem(ClipData.Item(uris[i]))
    }
    return clip
}

/** Maps the pure [FeedbackSendIntentSpec] 1:1 onto an explicit `ACTION_SEND` / `ACTION_SEND_MULTIPLE` (never a selector). */
private fun FeedbackSendIntentSpec.toIntent(streamUris: List<Uri>): Intent {
    val intent = Intent(action)
    val explicitClass = className
    if (explicitClass != null) intent.component = ComponentName(packageName, explicitClass) else intent.setPackage(packageName)
    intent.type = mimeType
    intent.putExtra(Intent.EXTRA_EMAIL, recipients.toTypedArray())
    intent.putExtra(Intent.EXTRA_SUBJECT, subject)
    intent.putExtra(Intent.EXTRA_TEXT, text)
    if (action == FeedbackEmailTargetResolver.ACTION_SEND_MULTIPLE) {
        intent.putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(streamUris))
    } else {
        intent.putExtra(Intent.EXTRA_STREAM, streamUris.first())
    }
    intent.clipData = buildAttachmentsClipData(clipLabel, streamUris)
    if (grantReadUriPermission) intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    // hasSelector is always false by contract.
    return intent
}

private fun Context.tryStart(intent: Intent): Boolean =
    try {
        startActivity(intent)
        true
    } catch (_: ActivityNotFoundException) {
        false
    } catch (_: SecurityException) {
        false
    }

private fun PackageManager.resolveDefaultActivity(intent: Intent): ResolvedEmailActivity? {
    val info = runCatching {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            resolveActivity(intent, PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_DEFAULT_ONLY.toLong()))
        } else {
            @Suppress("DEPRECATION")
            resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY)
        }
    }.getOrNull()
    return info?.toResolvedEmailActivity()
}

private fun PackageManager.queryActivitiesSafe(intent: Intent, flags: Int): List<ResolvedEmailActivity> =
    runCatching {
        val infos = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            queryIntentActivities(intent, PackageManager.ResolveInfoFlags.of(flags.toLong()))
        } else {
            @Suppress("DEPRECATION")
            queryIntentActivities(intent, flags)
        }
        infos.mapNotNull { it.toResolvedEmailActivity() }
    }.getOrDefault(emptyList())

private fun ResolveInfo.toResolvedEmailActivity(): ResolvedEmailActivity? {
    val ai = activityInfo ?: return null
    val pkg = ai.packageName ?: return null
    val name = ai.name ?: return null
    return ResolvedEmailActivity(packageName = pkg, activityName = name)
}

@Composable
private fun feedbackFieldColors() = OutlinedTextFieldDefaults.colors(
    focusedTextColor = Wa2Colors.Text,
    unfocusedTextColor = Wa2Colors.Text,
    focusedBorderColor = Wa2Colors.Accent,
    unfocusedBorderColor = Wa2Colors.AccentDim,
    focusedLabelColor = Wa2Colors.Accent,
    unfocusedLabelColor = Wa2Colors.TextDim,
    cursorColor = Wa2Colors.Accent,
)

@Composable
private fun ReleaseMeta(release: ReleaseInfo) {
    val strings = LocalAppStrings.current
    val parts = buildList {
        release.apkAsset?.let { a -> add(a.name + if (a.sizeBytes > 0) " · ${mb(a.sizeBytes)}" else "") }
        release.publishedAt?.takeIf { it.length >= 10 }?.let { add(strings.updatePublishedAt(it.substring(0, 10))) }
        if (release.isPreRelease) add(strings.updatePreRelease)
    }
    if (parts.isNotEmpty()) Text(parts.joinToString("  ·  "), color = Wa2Colors.TextDim, fontSize = 12.sp)
}

@Composable
private fun ReleaseNotes(release: ReleaseInfo) {
    val body = release.body.trim()
    if (body.isEmpty()) return
    Column(
        Modifier
            .fillMaxWidth()
            .padding(vertical = 6.dp)
            .heightIn(max = 180.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(Color(0x33000000))
            .verticalScroll(rememberScrollState())
            .padding(10.dp),
    ) {
        Text(release.title, color = Wa2Colors.Text, fontSize = 13.sp, fontWeight = FontWeight.Medium)
        Text(body, color = Wa2Colors.TextDim, fontSize = 12.sp, lineHeight = 17.sp)
    }
}

/** Compact rounded action button (≥ 44 dp tall) in the Wa2 style; [primary] = filled accent. */
@Composable
private fun UpdateButton(label: String, primary: Boolean = false, enabled: Boolean = true, onClick: () -> Unit) {
    val shape = RoundedCornerShape(10.dp)
    Box(
        Modifier
            .heightIn(min = 44.dp)
            .clip(shape)
            .background(
                when {
                    !enabled -> Color(0x33202030)
                    primary -> Wa2Colors.Accent
                    else -> Wa2Colors.Button
                },
            )
            .border(BorderStroke(1.dp, if (enabled) Wa2Colors.AccentDim else Color(0x33FFFFFF)), shape)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            label,
            color = when {
                !enabled -> Wa2Colors.TextDim
                primary -> Wa2Colors.Night
                else -> Wa2Colors.Text
            },
            fontSize = 14.sp, fontWeight = if (primary) FontWeight.Bold else FontWeight.Normal,
        )
    }
}

private fun mb(bytes: Long): String = "%.1f MB".format(Locale.ROOT, bytes / (1024.0 * 1024.0))
