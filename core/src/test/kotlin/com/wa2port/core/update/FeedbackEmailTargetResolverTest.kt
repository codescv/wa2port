package com.wa2port.core.update

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class FeedbackEmailTargetResolverTest {

    private val gmailCompose = ResolvedEmailActivity(
        FeedbackEmailTargetResolver.GMAIL_PACKAGE,
        "com.google.android.gm.ComposeActivityGmailExternal",
    )
    private val gmailMultiCompose = ResolvedEmailActivity(
        FeedbackEmailTargetResolver.GMAIL_PACKAGE,
        "com.google.android.gm.ComposeActivityGmailExternalMulti",
    )
    private val outlookCompose = ResolvedEmailActivity(
        "com.microsoft.office.outlook",
        "com.microsoft.office.outlook.compose.ComposeLauncherActivity",
    )
    private val qqMailCompose = ResolvedEmailActivity(
        "com.tencent.androidqqmail",
        "com.tencent.qqmail.launcher.third.LaunchComposeMail",
    )
    private val aospResolver = ResolvedEmailActivity("android", "com.android.internal.app.ResolverActivity")
    private val oplusResolver = ResolvedEmailActivity("com.oplus.resolver", "com.oplus.resolver.OplusResolverActivity")
    private val intentResolver = ResolvedEmailActivity(
        "com.android.intentresolver",
        "com.android.intentresolver.ChooserActivity",
    )

    private fun payload() = AgentFeedbackHelper.prepareMail(
        email = "agent@example.com",
        feedbackText = "ColorOS 弹出 分享1张图片",
        version = "1.4.22",
        title = "发送反馈包含图片时弹出分享页面",
        attachmentName = "screenshot.jpg",
        logAttachmentName = "wa2port-android-diag-20261212-090000.txt",
    )

    @Test
    fun `system resolvers including AOSP Oplus ColorOS and intentresolver are filtered`() {
        assertTrue(FeedbackEmailTargetResolver.isSystemResolver(aospResolver))
        assertTrue(FeedbackEmailTargetResolver.isSystemResolver(oplusResolver))
        assertTrue(FeedbackEmailTargetResolver.isSystemResolver(intentResolver))
        assertTrue(
            FeedbackEmailTargetResolver.isSystemResolver(
                ResolvedEmailActivity("com.coloros.resolver", "com.coloros.resolver.ResolverActivity"),
            ),
        )
        assertTrue(
            FeedbackEmailTargetResolver.isSystemResolver(
                ResolvedEmailActivity("com.heytap.share", "com.heytap.share.ChooserActivityProxy"),
            ),
        )
        assertTrue(FeedbackEmailTargetResolver.isSystemResolver(ResolvedEmailActivity("", "x")))
        assertFalse(FeedbackEmailTargetResolver.isSystemResolver(gmailCompose))
        assertFalse(FeedbackEmailTargetResolver.isSystemResolver(outlookCompose))
    }

    @Test
    fun `default mailto package ignores resolver and untrusted OEM packages`() {
        val mailto = listOf(gmailCompose, outlookCompose)
        assertNull(FeedbackEmailTargetResolver.defaultEmailPackage(aospResolver, mailto))
        assertNull(FeedbackEmailTargetResolver.defaultEmailPackage(oplusResolver, mailto))
        assertNull(FeedbackEmailTargetResolver.defaultEmailPackage(null, mailto))
        assertNull(
            FeedbackEmailTargetResolver.defaultEmailPackage(
                ResolvedEmailActivity("com.oplus.share", "com.oplus.share.ShareEntry"),
                mailto,
            ),
        )
        val coloros = ResolvedEmailActivity("com.coloros.email", "com.coloros.email.ComposeActivity")
        assertEquals(
            "com.coloros.email",
            FeedbackEmailTargetResolver.defaultEmailPackage(coloros, mailto + coloros),
        )
        assertEquals(
            "com.microsoft.office.outlook",
            FeedbackEmailTargetResolver.defaultEmailPackage(outlookCompose, mailto),
        )
    }

    @Test
    fun `packages ordered default first then Gmail then other mailto handlers deduplicated`() {
        val mailto = listOf(qqMailCompose, aospResolver, outlookCompose, gmailCompose, qqMailCompose)
        assertEquals(
            listOf("com.microsoft.office.outlook", "com.google.android.gm", "com.tencent.androidqqmail"),
            FeedbackEmailTargetResolver.orderEmailPackages(outlookCompose, mailto),
        )
        assertEquals(
            listOf("com.google.android.gm", "com.tencent.androidqqmail", "com.microsoft.office.outlook"),
            FeedbackEmailTargetResolver.orderEmailPackages(oplusResolver, mailto),
        )
        assertEquals(
            listOf("com.google.android.gm", "com.tencent.androidqqmail", "com.microsoft.office.outlook"),
            FeedbackEmailTargetResolver.orderEmailPackages(gmailCompose, mailto),
        )
        assertEquals(
            listOf("com.tencent.androidqqmail"),
            FeedbackEmailTargetResolver.orderEmailPackages(null, listOf(qqMailCompose), includeGmailIfInstalled = false),
        )
    }

    @Test
    fun `send mime candidates never clamp text plain or blank to image wildcard`() {
        assertEquals(
            listOf("image/jpeg", "image/*", "*/*", "message/rfc822"),
            FeedbackEmailTargetResolver.sendMimeCandidates("image/jpeg"),
        )
        assertEquals(
            listOf("text/plain", "text/*", "*/*", "message/rfc822"),
            FeedbackEmailTargetResolver.sendMimeCandidates("text/plain"),
        )
        assertFalse(FeedbackEmailTargetResolver.sendMimeCandidates("text/plain").contains("image/*"))
        assertEquals(
            listOf("*/*", "message/rfc822"),
            FeedbackEmailTargetResolver.sendMimeCandidates("  "),
        )
        assertEquals(
            listOf("*/*", "message/rfc822"),
            FeedbackEmailTargetResolver.sendMimeCandidates(null),
        )
    }

    @Test
    fun `send multiple mime candidates compute tightest common mime`() {
        assertEquals(
            listOf("*/*", "message/rfc822"),
            FeedbackEmailTargetResolver.sendMultipleMimeCandidates(listOf("image/png", "text/plain")),
        )
        assertEquals(
            listOf("image/*", "*/*", "message/rfc822"),
            FeedbackEmailTargetResolver.sendMultipleMimeCandidates(listOf("image/png", "image/jpeg")),
        )
        assertEquals(
            listOf("text/plain", "text/*", "*/*", "message/rfc822"),
            FeedbackEmailTargetResolver.sendMultipleMimeCandidates(listOf("text/plain", "text/plain")),
        )
    }

    @Test
    fun `single text plain log attachment uses ACTION_SEND text plain and never probes image wildcard`() {
        val queried = mutableListOf<Triple<String, String, String>>()
        val targets = FeedbackEmailTargetResolver.resolveComposeTargets(
            defaultMailto = gmailCompose,
            mailtoActivities = listOf(gmailCompose),
            attachmentMimes = listOf("text/plain"),
        ) { pkg, action, mime ->
            queried += Triple(pkg, action, mime)
            if (pkg == FeedbackEmailTargetResolver.GMAIL_PACKAGE &&
                action == FeedbackEmailTargetResolver.ACTION_SEND &&
                mime == "text/plain"
            ) {
                listOf(gmailCompose)
            } else {
                emptyList()
            }
        }
        assertEquals(
            listOf(
                EmailComposeTarget(
                    FeedbackEmailTargetResolver.GMAIL_PACKAGE,
                    gmailCompose.activityName,
                    "text/plain",
                    FeedbackEmailTargetResolver.ACTION_SEND,
                ),
            ),
            targets,
        )
        assertTrue(queried.all { it.second == FeedbackEmailTargetResolver.ACTION_SEND })
        assertTrue(queried.none { it.third == "image/*" })

        val logUri = "content://com.wa2port.android.fileprovider/feedback/wa2port-android-diag-20261212-090000.txt"
        val spec = FeedbackEmailTargetResolver.buildAttachmentsSendSpec(payload(), targets.first(), listOf(logUri))
        assertEquals(FeedbackEmailTargetResolver.ACTION_SEND, spec.action)
        assertEquals("text/plain", spec.mimeType)
        assertEquals(listOf(logUri), spec.streamUris)
        assertFalse(spec.hasSelector)
        assertTrue(spec.grantReadUriPermission)
    }

    @Test
    fun `finds ACTION_SEND image activity inside discovered mailto packages in priority order`() {
        val mailto = listOf(outlookCompose, gmailCompose, aospResolver)
        val queried = mutableListOf<Triple<String, String, String>>()
        val sendIndex = mapOf(
            Triple(FeedbackEmailTargetResolver.GMAIL_PACKAGE, FeedbackEmailTargetResolver.ACTION_SEND, "image/jpeg") to listOf(
                ResolvedEmailActivity(FeedbackEmailTargetResolver.GMAIL_PACKAGE, "com.google.android.gm.ComposeActivityGmail"),
                gmailCompose,
            ),
            Triple("com.microsoft.office.outlook", FeedbackEmailTargetResolver.ACTION_SEND, "*/*") to listOf(outlookCompose),
        )
        val targets = FeedbackEmailTargetResolver.resolveComposeTargets(
            defaultMailto = oplusResolver,
            mailtoActivities = mailto,
            attachmentMime = "image/jpeg",
        ) { pkg, action, mime ->
            queried += Triple(pkg, action, mime)
            sendIndex[Triple(pkg, action, mime)].orEmpty()
        }

        assertEquals(
            listOf(
                EmailComposeTarget(FeedbackEmailTargetResolver.GMAIL_PACKAGE, gmailCompose.activityName, "image/jpeg"),
                EmailComposeTarget("com.microsoft.office.outlook", outlookCompose.activityName, "image/jpeg"),
            ),
            targets,
        )
        assertTrue(queried.none { it.first == "android" || it.first.startsWith("com.oplus") })
    }

    @Test
    fun `multi attachment queries ACTION_SEND_MULTIPLE and resolves distinct activity class`() {
        val queried = mutableListOf<Triple<String, String, String>>()
        val targets = FeedbackEmailTargetResolver.resolveComposeTargets(
            defaultMailto = gmailCompose,
            mailtoActivities = listOf(gmailCompose),
            attachmentMimes = listOf("image/jpeg", "text/plain"),
        ) { pkg, action, mime ->
            queried += Triple(pkg, action, mime)
            when {
                pkg == FeedbackEmailTargetResolver.GMAIL_PACKAGE &&
                    action == FeedbackEmailTargetResolver.ACTION_SEND -> listOf(gmailCompose)
                pkg == FeedbackEmailTargetResolver.GMAIL_PACKAGE &&
                    action == FeedbackEmailTargetResolver.ACTION_SEND_MULTIPLE &&
                    mime == "*/*" -> listOf(gmailMultiCompose)
                else -> emptyList()
            }
        }
        assertEquals(
            listOf(
                EmailComposeTarget(
                    FeedbackEmailTargetResolver.GMAIL_PACKAGE,
                    gmailMultiCompose.activityName,
                    "*/*",
                    FeedbackEmailTargetResolver.ACTION_SEND_MULTIPLE,
                ),
            ),
            targets,
        )
        assertTrue(queried.all { it.second == FeedbackEmailTargetResolver.ACTION_SEND_MULTIPLE })

        val imgUri = "content://com.wa2port.android.fileprovider/feedback/wa2port_feedback_1.jpg"
        val logUri = "content://com.wa2port.android.fileprovider/feedback/wa2port-android-diag-20261212-090000.txt"
        val spec = FeedbackEmailTargetResolver.buildAttachmentsSendSpec(
            mail = payload(),
            target = targets.first(),
            attachmentUris = listOf(imgUri, logUri),
        )
        assertEquals(FeedbackEmailTargetResolver.ACTION_SEND_MULTIPLE, spec.action)
        assertEquals(FeedbackEmailTargetResolver.GMAIL_PACKAGE, spec.packageName)
        assertEquals(gmailMultiCompose.activityName, spec.className)
        assertEquals("*/*", spec.mimeType)
        assertEquals(listOf("agent@example.com"), spec.recipients)
        assertEquals(payload().subject, spec.subject)
        assertEquals(payload().body, spec.text)
        assertEquals(listOf(imgUri, logUri), spec.streamUris)
        assertEquals(FeedbackEmailTargetResolver.MULTI_CLIP_LABEL, spec.clipLabel)
        assertTrue(spec.grantReadUriPermission)
        assertFalse(spec.hasSelector)
    }

    @Test
    fun `package lacking ACTION_SEND_MULTIPLE falls through to next email client and empty when none support it`() {
        // Default client (Outlook) only handles ACTION_SEND, NOT ACTION_SEND_MULTIPLE; Gmail handles ACTION_SEND_MULTIPLE.
        val mailto = listOf(outlookCompose, gmailCompose, qqMailCompose)
        val targets = FeedbackEmailTargetResolver.resolveComposeTargets(
            defaultMailto = outlookCompose,
            mailtoActivities = mailto,
            attachmentMimes = listOf("image/png", "text/plain"),
        ) { pkg, action, mime ->
            when {
                pkg == outlookCompose.packageName && action == FeedbackEmailTargetResolver.ACTION_SEND -> listOf(outlookCompose)
                pkg == gmailCompose.packageName && action == FeedbackEmailTargetResolver.ACTION_SEND_MULTIPLE && mime == "*/*" -> listOf(gmailCompose)
                else -> emptyList()
            }
        }
        assertEquals(listOf(gmailCompose.packageName), targets.map { it.packageName })

        // When NO email client supports ACTION_SEND_MULTIPLE, resolve returns empty (triggering chooser fallback).
        val none = FeedbackEmailTargetResolver.resolveComposeTargets(
            defaultMailto = outlookCompose,
            mailtoActivities = mailto,
            attachmentMimes = listOf("image/png", "text/plain"),
        ) { pkg, action, _ ->
            if (action == FeedbackEmailTargetResolver.ACTION_SEND) {
                mailto.filter { it.packageName == pkg }
            } else {
                emptyList()
            }
        }
        assertTrue(none.isEmpty())
    }

    @Test
    fun `rfc822 only composer keeps rfc822 type and resolver hits within package are ignored`() {
        val pkg = "com.example.mail"
        val target = FeedbackEmailTargetResolver.findSendActivity(
            packageName = pkg,
            action = FeedbackEmailTargetResolver.ACTION_SEND,
            mimeCandidates = FeedbackEmailTargetResolver.sendMimeCandidates("image/png"),
            mailtoActivities = emptyList(),
        ) { p, _, mime ->
            when (mime) {
                "image/png" -> listOf(ResolvedEmailActivity(p, "com.example.mail.ResolverActivity"))
                "message/rfc822" -> listOf(
                    ResolvedEmailActivity("other.pkg", "other.Compose"),
                    ResolvedEmailActivity(p, "com.example.mail.Compose"),
                )
                else -> emptyList()
            }
        }
        assertEquals(EmailComposeTarget(pkg, "com.example.mail.Compose", "message/rfc822"), target)
    }

    @Test
    fun `uninstalled Gmail without send activity is dropped`() {
        val targets = FeedbackEmailTargetResolver.resolveComposeTargets(
            defaultMailto = null,
            mailtoActivities = listOf(qqMailCompose),
            attachmentMime = "image/jpeg",
        ) { pkg, _, _ -> if (pkg == qqMailCompose.packageName) listOf(qqMailCompose) else emptyList() }
        assertEquals(listOf(qqMailCompose.packageName), targets.map { it.packageName })
        assertTrue(
            FeedbackEmailTargetResolver.resolveComposeTargets(null, emptyList(), "image/jpeg") { _, _, _ -> emptyList() }
                .isEmpty(),
        )
    }

    @Test
    fun `blank activity name falls back to package scoped intent and blank mime to wildcard`() {
        val spec = FeedbackEmailTargetResolver.buildAttachmentSendSpec(
            mail = payload(),
            target = EmailComposeTarget("com.example.mail", "", ""),
            attachmentUri = "content://x/y",
        )
        assertEquals("com.example.mail", spec.packageName)
        assertNull(spec.className)
        assertEquals("*/*", spec.mimeType)
        assertFalse(spec.hasSelector)
    }
}
