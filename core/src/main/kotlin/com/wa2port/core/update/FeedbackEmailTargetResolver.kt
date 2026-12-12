package com.wa2port.core.update

/**
 * Pure-JVM view of an Android `ResolveInfo.activityInfo` (`packageName` + activity class `name`).
 */
data class ResolvedEmailActivity(
    val packageName: String,
    val activityName: String,
)

/** An email client's explicit `ACTION_SEND` or `ACTION_SEND_MULTIPLE` compose activity. */
data class EmailComposeTarget(
    val packageName: String,
    val activityName: String,
    val mimeType: String,
    val action: String = FeedbackEmailTargetResolver.ACTION_SEND,
)

/**
 * Pure-JVM description of the explicit `ACTION_SEND` (1 attachment) or `ACTION_SEND_MULTIPLE`
 * (2+ attachments) intent used to open an email client's compose page directly.
 *
 * Invariants:
 * - [hasSelector] is always `false`. Never attach a `mailto:` selector to a typed `ACTION_SEND` /
 *   `ACTION_SEND_MULTIPLE` intent (Android 15–17 `ENFORCE_INTENTS_TO_MATCH_INTENT_FILTERS` rejects
 *   it / ColorOS hijacks it into the generic share sheet).
 * - [text] is always a plain `String` (never `ArrayList<CharSequence>`).
 * - [streamUris] contains ALL attachment URIs (1 for `ACTION_SEND`, 2+ for `ACTION_SEND_MULTIPLE`).
 */
data class FeedbackSendIntentSpec(
    val action: String,
    val packageName: String,
    val className: String?,
    val mimeType: String,
    val recipients: List<String>,
    val subject: String,
    val text: String,
    val streamUris: List<String>,
    val clipLabel: String,
    val grantReadUriPermission: Boolean,
    val hasSelector: Boolean,
) {
    /** Primary stream URI for single-attachment callers. */
    val streamUri: String get() = streamUris.firstOrNull().orEmpty()
}

/**
 * Resolves installed email clients' `ACTION_SEND` / `ACTION_SEND_MULTIPLE` compose activities so a
 * feedback email with image and/or diagnostic log attachments launches the email app's compose page
 * directly (explicit `ComponentName`, no selector) instead of the system share sheet.
 */
object FeedbackEmailTargetResolver {
    const val ACTION_SEND = "android.intent.action.SEND"
    const val ACTION_SEND_MULTIPLE = "android.intent.action.SEND_MULTIPLE"
    const val GMAIL_PACKAGE = "com.google.android.gm"
    const val DEFAULT_IMAGE_MIME = "image/*"
    const val TEXT_PLAIN_MIME = "text/plain"
    const val WILDCARD_MIME = "*/*"
    const val RFC822_MIME = "message/rfc822"
    const val CLIP_LABEL = "feedback_attachment"
    const val MULTI_CLIP_LABEL = "feedback_attachments"

    /** Packages that only ever host the system disambiguation/chooser UI, never an email client. */
    private val RESOLVER_PACKAGES = setOf(
        "android",
        "com.android.intentresolver",
        "com.google.android.intentresolver",
        "com.android.internal.app",
        "com.android.systemui",
        "com.oplus.resolver",
        "com.coloros.resolver",
        "com.heytap.resolver",
        "com.oneplus.resolver",
        "com.miui.resolver",
        "com.huawei.android.internal.app",
    )

    /** OEM system namespaces that may host resolvers; only trusted if they truly answer `mailto:`. */
    private val OEM_SYSTEM_PREFIXES = listOf(
        "com.android.internal.app",
        "com.oplus.",
        "com.coloros.",
        "com.heytap.",
    )

    /** Matches `ResolverActivity`, `OplusResolverActivity`, `ChooserActivity`, `ChooserActivityLauncher`, … */
    private val RESOLVER_ACTIVITY_MARKERS = listOf("ResolverActivity", "ChooserActivity")

    fun isSystemResolver(activity: ResolvedEmailActivity): Boolean {
        val pkg = activity.packageName.trim()
        if (pkg.isEmpty()) return true
        if (pkg in RESOLVER_PACKAGES) return true
        if (pkg.endsWith(".resolver") || pkg.endsWith(".intentresolver")) return true
        val name = activity.activityName
        if (name.startsWith("com.android.internal.app.")) return true
        return RESOLVER_ACTIVITY_MARKERS.any { name.contains(it) }
    }

    private fun isOemSystemPackage(pkg: String): Boolean =
        OEM_SYSTEM_PREFIXES.any { pkg == it.trimEnd('.') || pkg.startsWith(it) }

    /**
     * Returns the user's default `mailto:` email package from `resolveActivity(..., MATCH_DEFAULT_ONLY)`,
     * or `null` when it resolved to a system resolver/chooser (no default chosen) or to an OEM system
     * package that is not itself a genuine `mailto:` handler in [mailtoActivities].
     */
    fun defaultEmailPackage(
        defaultMailto: ResolvedEmailActivity?,
        mailtoActivities: List<ResolvedEmailActivity>,
    ): String? {
        val candidate = defaultMailto ?: return null
        if (isSystemResolver(candidate)) return null
        val pkg = candidate.packageName.trim()
        if (isOemSystemPackage(pkg)) {
            val isRealHandler = mailtoActivities.any { it.packageName == pkg && !isSystemResolver(it) }
            if (!isRealHandler) return null
        }
        return pkg
    }

    /**
     * Deterministic candidate order: (1) user's default `mailto:` app (if a real email client),
     * (2) Gmail (if installed — callers drop it later when no matching compose activity is found),
     * (3) the remaining discovered `mailto:` handlers in query order.
     */
    fun orderEmailPackages(
        defaultMailto: ResolvedEmailActivity?,
        mailtoActivities: List<ResolvedEmailActivity>,
        includeGmailIfInstalled: Boolean = true,
    ): List<String> {
        val ordered = LinkedHashSet<String>()
        defaultEmailPackage(defaultMailto, mailtoActivities)?.let { ordered += it }
        val discovered = mailtoActivities
            .filterNot { isSystemResolver(it) }
            .map { it.packageName.trim() }
            .filter { it.isNotEmpty() }
        if (GMAIL_PACKAGE in discovered || includeGmailIfInstalled) {
            ordered += GMAIL_PACKAGE
        }
        ordered += discovered
        return ordered.toList()
    }

    /**
     * `ACTION_SEND` MIME candidates for a single attachment:
     * primary MIME, major-type wildcard (if concrete subtype), wildcard, and `message/rfc822` (distinct).
     * Never clamps non-image MIME types (such as `text/plain`) to `image/any`.
     */
    fun sendMimeCandidates(attachmentMime: String?): List<String> {
        val primary = attachmentMime?.trim().orEmpty().ifBlank { WILDCARD_MIME }
        val typeWildcard = majorTypeWildcard(primary)
        return buildList {
            add(primary)
            if (typeWildcard != null) add(typeWildcard)
            add(WILDCARD_MIME)
            add(RFC822_MIME)
        }.distinct()
    }

    /**
     * `ACTION_SEND_MULTIPLE` MIME candidates for 2+ attachments:
     * common MIME (wildcard if mixed types), major-type wildcard (if concrete), wildcard, and `message/rfc822`.
     */
    fun sendMultipleMimeCandidates(attachmentMimes: List<String>): List<String> {
        val cleaned = attachmentMimes.mapNotNull { it.trim().ifEmpty { null } }
        val commonMime = commonMimeType(cleaned)
        val typeWildcard = majorTypeWildcard(commonMime)
        return buildList {
            add(commonMime)
            if (typeWildcard != null) add(typeWildcard)
            add(WILDCARD_MIME)
            add(RFC822_MIME)
        }.distinct()
    }

    /** Computes the tightest shared MIME type across [mimes], returning wildcard for mixed types. */
    fun commonMimeType(mimes: List<String>): String {
        val cleaned = mimes.mapNotNull { it.trim().ifEmpty { null } }
        if (cleaned.isEmpty()) return WILDCARD_MIME
        val distinct = cleaned.distinct()
        if (distinct.size == 1) return distinct.first()
        val majors = distinct.map { it.substringBefore('/', "") }.distinct()
        if (majors.size == 1 && majors.first().isNotEmpty() && majors.first() != "*") {
            return "${majors.first()}/*"
        }
        return WILDCARD_MIME
    }

    private fun majorTypeWildcard(mime: String): String? {
        val slash = mime.indexOf('/')
        if (slash <= 0 || slash == mime.lastIndex) return null
        val major = mime.substring(0, slash)
        val subtype = mime.substring(slash + 1)
        if (major == "*" || subtype == "*") return null
        return "$major/*"
    }

    /**
     * Finds [packageName]'s compose activity for [action] (`ACTION_SEND` or `ACTION_SEND_MULTIPLE`).
     * [querySend] MUST receive `(packageName, action, mimeType)` so `ACTION_SEND_MULTIPLE` resolves
     * independently of `ACTION_SEND` (some email clients register a distinct activity for
     * `ACTION_SEND_MULTIPLE` or do not support it at all).
     */
    fun findSendActivity(
        packageName: String,
        action: String,
        mimeCandidates: List<String>,
        mailtoActivities: List<ResolvedEmailActivity>,
        querySend: (packageName: String, action: String, mimeType: String) -> List<ResolvedEmailActivity>,
    ): EmailComposeTarget? {
        val candidates = mimeCandidates.ifEmpty { listOf(WILDCARD_MIME, RFC822_MIME) }
        val primaryMime = candidates.first()
        val mailtoNames = mailtoActivities
            .filter { it.packageName == packageName }
            .map { it.activityName }
            .toSet()
        for (mime in candidates) {
            val matches = querySend(packageName, action, mime)
                .filter { it.packageName == packageName && !isSystemResolver(it) && it.activityName.isNotBlank() }
            if (matches.isEmpty()) continue
            val best = matches.firstOrNull { it.activityName in mailtoNames } ?: matches.first()
            return EmailComposeTarget(
                packageName = packageName,
                activityName = best.activityName,
                mimeType = if (mime == RFC822_MIME) mime else primaryMime,
                action = action,
            )
        }
        return null
    }

    /** Resolves single-attachment (`ACTION_SEND`) targets in priority order. */
    fun resolveComposeTargets(
        defaultMailto: ResolvedEmailActivity?,
        mailtoActivities: List<ResolvedEmailActivity>,
        attachmentMime: String?,
        querySend: (packageName: String, action: String, mimeType: String) -> List<ResolvedEmailActivity>,
    ): List<EmailComposeTarget> =
        resolveComposeTargets(
            defaultMailto = defaultMailto,
            mailtoActivities = mailtoActivities,
            attachmentMimes = listOfNotNull(attachmentMime),
            querySend = querySend,
        )

    /**
     * Resolves compose targets for 1 attachment (`ACTION_SEND`) or 2+ attachments
     * (`ACTION_SEND_MULTIPLE`). Packages that do not declare a matching filter for the required
     * action are skipped so the next email client (or chooser fallback) handles delivery.
     */
    fun resolveComposeTargets(
        defaultMailto: ResolvedEmailActivity?,
        mailtoActivities: List<ResolvedEmailActivity>,
        attachmentMimes: List<String>,
        querySend: (packageName: String, action: String, mimeType: String) -> List<ResolvedEmailActivity>,
    ): List<EmailComposeTarget> {
        val isMultiple = attachmentMimes.size >= 2
        val action = if (isMultiple) ACTION_SEND_MULTIPLE else ACTION_SEND
        val candidates = if (isMultiple) {
            sendMultipleMimeCandidates(attachmentMimes)
        } else {
            sendMimeCandidates(attachmentMimes.firstOrNull())
        }
        return orderEmailPackages(defaultMailto, mailtoActivities)
            .mapNotNull { pkg -> findSendActivity(pkg, action, candidates, mailtoActivities, querySend) }
    }

    fun buildAttachmentSendSpec(
        mail: AgentFeedbackMail,
        target: EmailComposeTarget,
        attachmentUri: String,
    ): FeedbackSendIntentSpec = buildAttachmentsSendSpec(mail, target, listOf(attachmentUri))

    fun buildAttachmentsSendSpec(
        mail: AgentFeedbackMail,
        target: EmailComposeTarget,
        attachmentUris: List<String>,
    ): FeedbackSendIntentSpec {
        require(attachmentUris.isNotEmpty()) { "At least one attachment URI is required" }
        val isMultiple = attachmentUris.size >= 2
        val action = if (isMultiple) ACTION_SEND_MULTIPLE else ACTION_SEND
        val defaultMime = WILDCARD_MIME
        return FeedbackSendIntentSpec(
            action = action,
            packageName = target.packageName,
            className = target.activityName.takeIf { it.isNotBlank() },
            mimeType = target.mimeType.ifBlank { defaultMime },
            recipients = listOf(mail.toEmail),
            subject = mail.subject,
            text = mail.body,
            streamUris = attachmentUris,
            clipLabel = if (isMultiple) MULTI_CLIP_LABEL else CLIP_LABEL,
            grantReadUriPermission = true,
            hasSelector = false,
        )
    }
}
