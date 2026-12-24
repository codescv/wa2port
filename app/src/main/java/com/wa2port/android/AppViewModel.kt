package com.wa2port.android

import android.app.Application
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.wa2port.android.ai.AiLearningController
import com.wa2port.android.bridge.RenderBackend
import com.wa2port.android.bridge.RenderBackends
import com.wa2port.android.data.AssetCandidate
import com.wa2port.android.data.AssetLocator
import com.wa2port.android.data.AtomicFileWriter
import com.wa2port.android.data.ImportProgress
import com.wa2port.android.data.SafImporter
import com.wa2port.android.data.SaveStore
import com.wa2port.android.data.Settings
import com.wa2port.android.data.SlotMeta
import com.wa2port.android.data.SettingsStore
import com.wa2port.android.game.GameSession
import com.wa2port.android.sync.AndroidKeystoreSyncSecretStore
import com.wa2port.android.sync.CloudSyncManager
import com.wa2port.android.sync.TitleSyncController
import com.wa2port.android.ui.ConfigCategory
import com.wa2port.android.update.UpdateController
import com.wa2port.core.archive.Wa2Assets
import com.wa2port.core.diag.Wa2DiagLog
import com.wa2port.core.engine.SystemData
import com.wa2port.core.engine.Wa2Engine
import com.wa2port.core.i18n.Wa2I18n
import com.wa2port.core.sync.SystemDataMerger
import com.wa2port.core.update.AgentFeedbackHelper
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.Locale

/** Top-level destinations (simple back stack; no navigation library needed). */
sealed interface Screen {
    data object Title : Screen
    data object Game : Screen
    data object Config : Screen
    data object Assets : Screen
    data object Load : Screen
    data object Gallery : Screen
    data object BgmGallery : Screen
    data object SceneReplay : Screen
}

/** App-wide state: navigation, settings, asset location/import, engine and the active [GameSession]. */
class AppViewModel(app: Application) : AndroidViewModel(app) {
    private val ctx get() = getApplication<Application>()
    private val settingsStore = SettingsStore(File(app.filesDir, "settings.json"))
    private val feedbackPrefs = app.getSharedPreferences(AgentFeedbackHelper.PREFS_NAME, Context.MODE_PRIVATE)
    val saves = SaveStore(File(app.filesDir, "saves"))
    private val systemFile = File(app.filesDir, "system.json")

    var settings by mutableStateOf(loadInitialSettings())
        private set

    /** Initial tab selected when opening [Screen.Config] from the title screen or update overlay. */
    var initialConfigCategory by mutableStateOf(ConfigCategory.ALL)

    val backStack = mutableStateListOf<Screen>(Screen.Title)
    val screen: Screen get() = backStack.last()

    var assetRoot by mutableStateOf<File?>(null)
        private set
    var candidates by mutableStateOf<List<AssetCandidate>>(emptyList())
        private set
    var importProgress by mutableStateOf<ImportProgress?>(null)
        private set
    private var importJob: Job? = null

    var busy by mutableStateOf<String?>(null)
        private set
    var error by mutableStateOf<String?>(null)

    private var engine: Wa2Engine? = null
    private var backend: RenderBackend? = null
    var session by mutableStateOf<GameSession?>(null)
        private set

    /**
     * AI learning (Kotori-style breakdown); survives sessions, cache in `filesDir/ai_cache`, the
     * 📦 full-game offline AI pack in `filesDir/ai_pack` ([AiLearningController.packs]).
     */
    val ai = AiLearningController(File(app.filesDir, "ai_cache"), { settings }, viewModelScope)

    /** In-app update check / APK download (manual only); APKs live in `cacheDir/updates`. */
    val update = UpdateController(app, viewModelScope)

    /** Incremented whenever cloud sync updates local saves or locks so SaveLoadScreen refreshes. */
    var savesRevision by mutableIntStateOf(0)
        private set

    /** Google Drive Cloud Save Sync manager (Android OAuth 2.0 PKCE + Drive REST v3 + conflict queue). */
    val cloudSync = CloudSyncManager(
        secretStore = AndroidKeystoreSyncSecretStore(app),
        isAutoSyncEnabled = { settings.cloudSyncAutoEnabled },
        filesDir = app.filesDir,
        scope = viewModelScope,
        defaultClientId = BuildConfig.DEFAULT_GDRIVE_CLIENT_ID,
        onBeforeSync = { flushSystemDataBeforeSync() },
        onLocalDataUpdated = { systemChanged, savesChanged ->
            handleCloudDataUpdated(systemChanged, savesChanged)
        },
    )

    /**
     * Newest resumable save (auto / quick / 1..36, never undo) for the title 「继续 Continue」 and the
     * 「同步存档 Sync Saves」 button's newest-save time.
     */
    var latestContinuable by mutableStateOf<SlotMeta?>(null)
        private set

    /** Bumped per re-scan; only the newest re-scan may publish [latestContinuable] (Main thread). */
    private var continuableGeneration = 0

    /** Pending `auto.json` write from [exitToTitle]; title re-scans wait for it. */
    private var pendingTitleSave: Job? = null

    /** Title 「同步存档 Sync Saves」: one-tap sync (Google Drive / WebDAV) + post-sync / post-conflict refresh. */
    val titleSync = TitleSyncController(
        scope = viewModelScope,
        isConnected = { cloudSync.uiState.value.isActiveProviderConnected },
        isExternallyBusy = { cloudSync.uiState.value.let { it.isSyncing || it.isResolvingConflict } },
        sync = { cloudSync.syncNow() },
        refreshLocalSaves = { reloadLocalSaves() },
        openCloudSyncSettings = { hint ->
            Toast.makeText(ctx, hint, Toast.LENGTH_SHORT).show()
            openConfig(ConfigCategory.CLOUD_SYNC)
        },
        resolveOne = { conflict, choice -> cloudSync.resolveConflict(conflict, choice) },
        resolveAll = { choice -> cloudSync.resolveAllConflicts(choice) },
    )

    init {
        rescanAssets()
        refreshContinuable()
        cloudSync.triggerAutoSync(reason = "launch", debounce = false)
    }

    /** Called from `MainActivity.onResume()` to cancel abandoned browser sign-ins and trigger foreground sync. */
    fun onHostResume() {
        refreshContinuable()
        cloudSync.onHostResume()
        cloudSync.triggerAutoSync(reason = "resume", debounce = true)
    }

    /** Called when local saves/locks were edited (e.g. delete or lock toggle in SaveLoadScreen). */
    fun notifyLocalSavesMutated() {
        refreshContinuable()
        cloudSync.triggerAutoSync(reason = "local_edit", debounce = true)
    }

    private fun handleCloudDataUpdated(systemChanged: Boolean, savesChanged: Boolean) {
        viewModelScope.launch(Dispatchers.Main) {
            if (systemChanged) {
                reloadSystemDataSafely()
            }
            if (savesChanged) {
                savesRevision++
                refreshContinuable()
            }
        }
    }

    /**
     * Flushes live in-memory [Wa2Engine.system] progress (read lines, CG/BGM/gflags) to `system.json`
     * via union-merge before [CloudSyncEngine] inspects disk, matching iOS `WA2App.onBeforeSync`.
     */
    private suspend fun flushSystemDataBeforeSync() {
        val snapshot = withContext(Dispatchers.Main.immediate) {
            engine?.system?.toJson()
        } ?: return
        withContext(Dispatchers.IO) {
            runCatching { GameSession.mergeAndWriteSystemSync(systemFile, snapshot) }
        }
    }

    /**
     * Safely merges updated `system.json` from disk into the live engine without losing in-memory
     * progress, and persists the merged payload back to disk when in-memory progress was merged in
     * (matching iOS `WA2App.reloadSystemDataSafely`).
     */
    private suspend fun reloadSystemDataSafely() {
        val eng = engine ?: return
        val inMemoryJson = eng.system.toJson()
        val merged = withContext(Dispatchers.IO) {
            mergeDiskSystemAndPersistIfChanged(systemFile, inMemoryJson)
        } ?: return
        runCatching { eng.system.loadJson(merged) }
    }

    internal companion object {
        /**
         * Reads on-disk [systemFile], union-merges [inMemoryJson] with it, and atomically writes
         * the merged payload back to [systemFile] whenever in-memory progress added fields not yet
         * present on disk. Returns the merged JSON to load into the live engine, or `null` when
         * [systemFile] is absent/unreadable.
         */
        internal fun mergeDiskSystemAndPersistIfChanged(systemFile: File, inMemoryJson: String): String? =
            AtomicFileWriter.withFileLock(systemFile) {
                val disk = if (systemFile.isFile) runCatching { systemFile.readText(Charsets.UTF_8) }.getOrNull() else null
                if (disk == null) return@withFileLock null
                val combined = SystemDataMerger.mergeJson(inMemoryJson, disk) ?: disk
                if (combined != disk) {
                    runCatching {
                        AtomicFileWriter.writeBytesLocked(systemFile, combined.toByteArray(Charsets.UTF_8))
                    }
                }
                combined
            }
    }

    /**
     * Re-reads [latestContinuable] after [after] (e.g. a pending autosave write) — and any pending
     * title autosave — has finished. Called on every return to the title screen.
     */
    fun refreshContinuable(after: Job? = null) {
        viewModelScope.launch {
            after?.join()
            reloadLocalSaves(bumpRevision = false)
        }
    }

    /**
     * Suspending re-scan of the local saves: publishes [latestContinuable] (unless a newer re-scan
     * started meanwhile) and, with [bumpRevision], refreshes open save grids via [savesRevision].
     */
    suspend fun reloadLocalSaves(bumpRevision: Boolean = true) {
        pendingTitleSave?.takeIf { it.isActive }?.join()
        val generation = ++continuableGeneration
        val latest = runCatching { saves.latestContinuable() }.getOrNull()
        if (generation == continuableGeneration) latestContinuable = latest
        if (bumpRevision) savesRevision++
    }

    /** Title 「继续」: loads the newest save. */
    fun continueLatest() {
        latestContinuable?.let { loadGame(it.slot) }
    }

    // ------------------------------------------------------------------ navigation

    fun navigate(s: Screen) {
        backStack += s
    }

    fun back(): Boolean {
        if (backStack.size <= 1) return false
        backStack.removeAt(backStack.size - 1)
        return true
    }

    private fun resetTo(s: Screen) {
        backStack.clear()
        backStack += s
    }

    fun openConfig(category: ConfigCategory = ConfigCategory.ALL) {
        initialConfigCategory = category
        navigate(Screen.Config)
    }

    // ------------------------------------------------------------------ settings

    private fun systemLocale(): Locale =
        ctx.resources.configuration.locales[0] ?: Locale.getDefault()

    private fun loadInitialSettings(): Settings {
        val loaded = settingsStore.load()
        val prefEmail = feedbackPrefs.getString(AgentFeedbackHelper.PREF_KEY_EMAIL, "")
            ?.let(AgentFeedbackHelper::normalizeEmail)
            .orEmpty()
        val resolved = if (loaded.agentFeedbackEmail.isEmpty() && prefEmail.isNotEmpty()) {
            loaded.copy(agentFeedbackEmail = prefEmail).also(settingsStore::save)
        } else {
            if (loaded.agentFeedbackEmail != prefEmail) {
                feedbackPrefs.edit().putString(AgentFeedbackHelper.PREF_KEY_EMAIL, loaded.agentFeedbackEmail).apply()
            }
            loaded
        }
        Wa2I18n.applyPreference(resolved.appLanguage, systemLocale())
        return resolved
    }

    fun updateSettings(f: (Settings) -> Settings) {
        val rawNext = f(settings)
        val normalizedEmail = AgentFeedbackHelper.normalizeEmail(rawNext.agentFeedbackEmail)
        val next = if (normalizedEmail == rawNext.agentFeedbackEmail) rawNext else rawNext.copy(agentFeedbackEmail = normalizedEmail)
        if (next == settings) return
        val emailChanged = next.agentFeedbackEmail != settings.agentFeedbackEmail
        if (next.appLanguage != settings.appLanguage) {
            Wa2I18n.applyPreference(next.appLanguage, systemLocale())
        }
        settings = next
        settingsStore.save(next)
        if (emailChanged) {
            feedbackPrefs.edit().putString(AgentFeedbackHelper.PREF_KEY_EMAIL, next.agentFeedbackEmail).apply()
        }
        session?.audio?.setVolumes(next.bgmVolume / 100f, next.seVolume / 100f, next.voiceVolume / 100f)
    }

    // ------------------------------------------------------------------ assets

    fun rescanAssets() {
        viewModelScope.launch {
            val list = withContext(Dispatchers.IO) { AssetLocator.candidates(ctx, settings) }
            candidates = list
            val root = list.firstOrNull { it.valid }?.dir
            if (root?.absolutePath != assetRoot?.absolutePath) {
                closeEngine()
                assetRoot = root
                Wa2DiagLog.log("APP", "assets root=${root?.name ?: "none"} candidates=${list.size}")
            }
        }
    }

    fun useCustomPath(path: String) {
        updateSettings { it.copy(assetPath = path.trim().ifEmpty { null }) }
        rescanAssets()
    }

    fun startImport(uri: Uri) {
        runCatching {
            ctx.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        updateSettings { it.copy(importTreeUri = uri.toString()) }
        importJob?.cancel()
        importJob = viewModelScope.launch {
            val dest = AssetLocator.importDir(ctx)
            val result = SafImporter(ctx).import(uri, dest) { p -> viewModelScope.launch(Dispatchers.Main) { importProgress = p } }
            importProgress = result
            if (result.phase == ImportProgress.Phase.DONE) {
                if (!AssetLocator.isValid(dest)) {
                    importProgress = result.copy(
                        phase = ImportProgress.Phase.FAILED,
                        message = Wa2I18n.s.importErrNoScriptPak,
                    )
                }
                rescanAssets()
            }
        }
    }

    fun resumeImport() {
        settings.importTreeUri?.let { startImport(Uri.parse(it)) }
    }

    fun cancelImport() {
        importJob?.cancel()
        importJob = null
    }

    // ------------------------------------------------------------------ game

    private suspend fun ensureEngine(): Wa2Engine? {
        engine?.let { return it }
        val root = assetRoot ?: return null
        val e = withContext(Dispatchers.IO) {
            val eng = Wa2Engine(Wa2Assets(root))
            if (systemFile.isFile) runCatching { eng.system.loadJson(systemFile.readText()) }
            eng
        }
        engine = e
        val b = RenderBackends.create(ctx, e)
        backend = b
        runCatching { b.preload() }
        return e
    }

    private suspend fun newSession(): GameSession? {
        val e = ensureEngine() ?: run {
            error = Wa2I18n.s.commonAssetNotFound
            return null
        }
        ai.close(session)
        session?.dispose()
        val s = GameSession(
            engine = e,
            backend = backend!!,
            saves = saves,
            systemFile = systemFile,
            ioScope = viewModelScope,
            onSaveCompleted = { isAuto ->
                cloudSync.triggerAutoSync(
                    reason = if (isAuto) "autosave" else "save",
                    debounce = isAuto,
                )
            },
            settings = { settings },
        )
        s.audio.setVolumes(settings.bgmVolume / 100f, settings.seVolume / 100f, settings.voiceVolume / 100f)
        session = s
        return s
    }

    /** Starts a new game at [scene] (`1001` = IC, `2001` = CC). */
    fun startGame(scene: String) {
        if (busy != null) return
        viewModelScope.launch {
            busy = Wa2I18n.s.vmLoading
            try {
                val s = newSession() ?: return@launch
                if (!s.startNew(scene)) {
                    Wa2DiagLog.log("ENGINE", "startNew failed scene=$scene")
                    error = Wa2I18n.s.vmCannotStartScene(scene)
                    return@launch
                }
                Wa2DiagLog.log("ENGINE", "startNew ok scene=$scene")
                resetTo(Screen.Title)
                navigate(Screen.Game)
            } catch (t: Throwable) {
                Wa2DiagLog.log("ENGINE", "startNew error scene=$scene: ${t.javaClass.simpleName}: ${t.message}")
                error = Wa2I18n.s.vmStartFailed(t.message ?: t.javaClass.simpleName)
            } finally {
                busy = null
            }
        }
    }

    /** Loads [slot] from the title screen. */
    fun loadGame(slot: Int) {
        if (busy != null) return
        viewModelScope.launch {
            busy = Wa2I18n.s.vmLoading
            try {
                val data = saves.read(slot) ?: run {
                    Wa2DiagLog.log("ENGINE", "loadGame unreadable slot=$slot")
                    error = Wa2I18n.s.vmSaveUnreadable
                    return@launch
                }
                val s = newSession() ?: return@launch
                s.loadData(data)
                Wa2DiagLog.log("ENGINE", "loadGame ok slot=$slot scene=${s.engine.scene}")
                resetTo(Screen.Title)
                navigate(Screen.Game)
            } catch (t: Throwable) {
                Wa2DiagLog.log("ENGINE", "loadGame error slot=$slot: ${t.javaClass.simpleName}: ${t.message}")
                error = Wa2I18n.s.vmLoadFailed(t.message ?: t.javaClass.simpleName)
            } finally {
                busy = null
            }
        }
    }

    /** Starts Scene Replay slot [slotNumber] (`1..24`) and returns to [Screen.SceneReplay] when finished. */
    fun startReplay(slotNumber: Int, fallbackScript: String? = null) {
        if (busy != null) return
        viewModelScope.launch {
            busy = Wa2I18n.s.vmLoadingReplay
            try {
                val s = newSession() ?: return@launch
                if (!s.startReplay(slotNumber, fallbackScript)) {
                    Wa2DiagLog.log("ENGINE", "startReplay failed slot=$slotNumber")
                    error = Wa2I18n.s.vmCannotStartReplay(slotNumber)
                    return@launch
                }
                Wa2DiagLog.log("ENGINE", "startReplay ok slot=$slotNumber scene=${s.engine.scene}")
                if (backStack.lastOrNull() != Screen.Game) navigate(Screen.Game)
            } catch (t: Throwable) {
                Wa2DiagLog.log("ENGINE", "startReplay error slot=$slotNumber: ${t.javaClass.simpleName}: ${t.message}")
                error = Wa2I18n.s.vmStartFailed(t.message ?: t.javaClass.simpleName)
            } finally {
                busy = null
            }
        }
    }

    /**
     * Leaves the game. [autoSave] = true (menu 「返回标题」 only — never the engine-failure path)
     * first writes `auto.json` so 「继续」 resumes exactly here.
     */
    fun exitToTitle(autoSave: Boolean = false) {
        ai.close(session)
        val saveJob = if (autoSave) session?.autoSave(captureThumb = true) else null
        if (saveJob != null) pendingTitleSave = saveJob
        val wasReplay = session?.inReplayMode == true
        session?.dispose()
        session = null
        if (wasReplay && Screen.SceneReplay in backStack) {
            while (backStack.size > 1 && backStack.last() != Screen.SceneReplay) {
                backStack.removeAt(backStack.size - 1)
            }
        } else {
            resetTo(Screen.Title)
        }
        refreshContinuable(saveJob)
    }

    /** Memory pressure: drop decoded bitmaps. */
    fun trimMemory() {
        backend?.trimMemory()
    }

    /** Returns the current [SystemData] (live from the engine if initialized, otherwise read from disk). */
    fun currentSystemData(): SystemData {
        engine?.system?.let { return it }
        val sys = SystemData()
        if (systemFile.isFile) runCatching { sys.loadJson(systemFile.readText()) }
        return sys
    }

    private fun closeEngine() {
        ai.close(session)
        session?.dispose()
        session = null
        backend?.release()
        backend = null
        engine?.assets?.close()
        engine = null
    }

    override fun onCleared() {
        cloudSync.cancelSignIn()
        update.cancelDownload()
        ai.packs.close()
        closeEngine()
        super.onCleared()
    }
}
