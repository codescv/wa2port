package com.wa2port.core.diag

/**
 * Scrubs secrets from diagnostic log lines before they enter the ring buffer and defensively on
 * export / crash capture. Pure JVM; matches the cross-platform Vibe redaction contract (§1.2).
 *
 * Invariant: strictly idempotent — `redact(redact(x)) == redact(x)`.
 * Uses unrolled possessive loops so long (4k–32k+ char) values never trigger JVM `StackOverflowError`.
 */
object DiagnosticLogRedactor {
    const val REDACTED = "<redacted>"
    const val ELLIPSIS = "\u2026"
    const val TOKEN_PREFIX_CHARS = 4

    private const val REDACTED_LITERAL = "<redacted>"

    private const val SECRET_KEY =
        "(?:[A-Za-z0-9]+[_-])*(?:pass|password|passwd|pwd|passphrase|psk|secret|client_secret|" +
            "access_token|refresh_token|id_token|api_key|api-key|apikey|x_api_key|x-api-key|" +
            "x_goog_api_key|x-goog-api-key|pin)"

    /** Unrolled possessive bodies avoid recursive backtracking on long values on desktop JVMs. */
    private const val JSON_STRING_BODY = """[^"\\]*+(?:\\.[^"\\]*+)*+"""
    private const val SINGLE_QUOTED_BODY = """[^'\\]*+(?:\\.[^'\\]*+)*+"""
    private const val WIFI_FIELD_BODY = """[^;\\]*+(?:\\.[^;\\]*+)*+"""

    /** Unquoted value: stops at whitespace, delimiters, or an escaped newline (`\n`). */
    private const val VALUE =
        """(?=(?:(?!\\n)[^\s&;,"'()}\]]))[^\s&;,"'()}\]\\]*+(?:\\(?!n)[^\s&;,"'()}\]\\]*+)*+"""

    /** URL query value: also stops at `#` fragment marker. */
    private const val QUERY_VALUE =
        """(?=(?:(?!\\n)[^\s&#;,"'()}\]]))[^\s&#;,"'()}\]\\]*+(?:\\(?!n)[^\s&#;,"'()}\]\\]*+)*+"""

    private const val URL_PASS_VALUE =
        """(?=(?:(?!\\n)[^/\s@]))[^/\s@\\]*+(?:\\(?!n)[^/\s@\\]*+)*+"""

    private const val TOKEN_KEY = "(?:tok|token)"

    private val wifiPassword = Regex(
        """(WIFI:(?:[A-Za-z]{1,8}:$WIFI_FIELD_BODY;)*?P:)$WIFI_FIELD_BODY""",
        RegexOption.IGNORE_CASE,
    )

    private val urlCredentials = Regex(
        """(https?|ftps?|webdavs?|wss?)://([^/\s:@]+):($URL_PASS_VALUE)@""",
        RegexOption.IGNORE_CASE,
    )

    private val authHeader = Regex(
        """(?:(?<=\\n)|\b)(Authorization\s*:\s*)(Bearer|Basic)(\s+)(?!$REDACTED_LITERAL)$VALUE""",
        RegexOption.IGNORE_CASE,
    )

    private val standaloneAuthScheme = Regex(
        """(?:(?<=\\n)|\b)(Bearer|Basic)\s+(?!$REDACTED_LITERAL)[A-Za-z0-9._~+/=-]{8,}""",
        RegexOption.IGNORE_CASE,
    )

    private val jsonSecret = Regex(
        """("$SECRET_KEY"\s*:\s*)"$JSON_STRING_BODY"""",
        RegexOption.IGNORE_CASE,
    )

    private val querySecret = Regex(
        """(?<=[?&])(key|api_key|api-key|apikey|access_token|refresh_token|id_token|client_secret|password|passwd|pwd|secret|code)=(?!$REDACTED_LITERAL)$QUERY_VALUE""",
        RegexOption.IGNORE_CASE,
    )

    private val kvSecretDoubleQuoted = Regex(
        """(?:(?<=\\n)|(?<![A-Za-z0-9_"-]))($SECRET_KEY)(\s*[=:]\s*)"$JSON_STRING_BODY"""",
        RegexOption.IGNORE_CASE,
    )

    private val kvSecretSingleQuoted = Regex(
        """(?:(?<=\\n)|(?<![A-Za-z0-9_'-]))($SECRET_KEY)(\s*[=:]\s*)'$SINGLE_QUOTED_BODY'""",
        RegexOption.IGNORE_CASE,
    )

    private val kvSecret = Regex(
        """(?:(?<=\\n)|(?<![A-Za-z0-9_-]))($SECRET_KEY)(\s*[=:]\s*)(?!$REDACTED_LITERAL)$VALUE""",
        RegexOption.IGNORE_CASE,
    )

    private val googleApiKey = Regex("""AIza[0-9A-Za-z_-]{20,}""")

    private val jsonToken = Regex(
        """("$TOKEN_KEY"\s*:\s*)"($JSON_STRING_BODY)"""",
        RegexOption.IGNORE_CASE,
    )

    private val kvTokenDoubleQuoted = Regex(
        """(?:(?<=\\n)|(?<![A-Za-z0-9_"-]))($TOKEN_KEY)(\s*=\s*)"($JSON_STRING_BODY)"""",
        RegexOption.IGNORE_CASE,
    )

    private val kvTokenSingleQuoted = Regex(
        """(?:(?<=\\n)|(?<![A-Za-z0-9_'-]))($TOKEN_KEY)(\s*=\s*)'($SINGLE_QUOTED_BODY)'""",
        RegexOption.IGNORE_CASE,
    )

    private val kvToken = Regex(
        """(?:(?<=\\n)|(?<![A-Za-z0-9_-]))($TOKEN_KEY)(\s*=\s*)($VALUE)""",
        RegexOption.IGNORE_CASE,
    )

    fun redact(input: String): String {
        if (input.isEmpty()) return input
        var s = input
        s = wifiPassword.replace(s) { m -> m.groupValues[1] + REDACTED }
        s = urlCredentials.replace(s) { m -> "${m.groupValues[1]}://${m.groupValues[2]}:$REDACTED@" }
        s = authHeader.replace(s) { m -> "${m.groupValues[1]}${m.groupValues[2]}${m.groupValues[3]}$REDACTED" }
        s = standaloneAuthScheme.replace(s) { m -> "${m.groupValues[1]} $REDACTED" }
        s = jsonSecret.replace(s) { m -> m.groupValues[1] + "\"" + REDACTED + "\"" }
        s = querySecret.replace(s) { m -> "${m.groupValues[1]}=$REDACTED" }
        s = kvSecretDoubleQuoted.replace(s) { m -> m.groupValues[1] + m.groupValues[2] + "\"" + REDACTED + "\"" }
        s = kvSecretSingleQuoted.replace(s) { m -> m.groupValues[1] + m.groupValues[2] + "'" + REDACTED + "'" }
        s = kvSecret.replace(s) { m -> "${m.groupValues[1]}${m.groupValues[2]}$REDACTED" }
        s = googleApiKey.replace(s, REDACTED)
        s = jsonToken.replace(s) { m -> m.groupValues[1] + "\"" + tokenPrefix(m.groupValues[2]) + "\"" }
        s = kvTokenDoubleQuoted.replace(s) { m -> m.groupValues[1] + m.groupValues[2] + "\"" + tokenPrefix(m.groupValues[3]) + "\"" }
        s = kvTokenSingleQuoted.replace(s) { m -> m.groupValues[1] + m.groupValues[2] + "'" + tokenPrefix(m.groupValues[3]) + "'" }
        s = kvToken.replace(s) { m -> "${m.groupValues[1]}${m.groupValues[2]}${tokenPrefix(m.groupValues[3])}" }
        return s
    }

    /**
     * `abcdef123` → `abcd…`; values of ≤4 chars collapse to `…`; empty stays empty.
     * Already-truncated values (`abcd…` or `…`) and `<redacted>` are returned unchanged.
     */
    fun tokenPrefix(token: String?): String {
        if (token.isNullOrEmpty()) return ""
        if (token == REDACTED) return token
        if (token.endsWith(ELLIPSIS) && token.length <= TOKEN_PREFIX_CHARS + ELLIPSIS.length) return token
        if (token.length <= TOKEN_PREFIX_CHARS) return ELLIPSIS
        return token.take(TOKEN_PREFIX_CHARS) + ELLIPSIS
    }
}
