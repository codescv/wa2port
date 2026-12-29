// Copyright 2026 Google LLC
//
// Live LLM client for the Kotori-style breakdown: Gemini API (AI Studio key),
// Vertex AI (access token / Express key / service-account RS256 JWT) and any
// OpenAI-compatible chat-completions endpoint, all honouring the custom
// proxy base URL (自定义服务器地址), proxy auth style and extra headers.

import Foundation
import Security

public struct AiProviderSettings: Codable, Equatable, Sendable {
  public static let providerGemini = "gemini-api"
  public static let providerVertex = "vertex-ai"
  public static let providerOpenAI = "openai-compatible"
  public static let authHeader = "x-goog-api-key"
  public static let authBearer = "bearer"
  public static let authQuery = "query-key"
  public static let vertexServiceAccount = "service-account"
  public static let vertexAccessToken = "access-token"
  public static let vertexExpress = "express-api-key"
  public static let defaultModel = "gemini-3.5-flash-lite"
  public static let modelPresets = ["gemini-3.5-flash-lite", "gemini-3.8-flash"]
  public static let defaultGeminiBase = "https://generativelanguage.googleapis.com"

  public var providerType = providerGemini
  public var geminiApiKey = ""
  public var geminiApiVersion = "v1beta"
  public var customBaseUrl = ""
  public var proxyAuthStyle = authHeader
  public var extraHeaders = ""
  public var vertexProject = ""
  public var vertexLocation = "global"
  public var vertexAuthMode = vertexAccessToken
  public var vertexServiceAccountJson = ""
  public var vertexAccessTokenValue = ""
  public var vertexApiKey = ""
  public var openAIApiKey = ""
  public var model = defaultModel
  public var temperature = 0.2
  /// -1 = model default, 0 = off, > 0 tokens (follow-ups use it as-is).
  public var thinkingBudget = -1
  public var timeoutSeconds = 60.0
  public var cacheEnabled = true
  public var personaId = "custom"
  public var customPersonaName = AiPersona.customDefault.name
  public var customPersonaSoul = AiPersona.customDefault.soul

  public init() {}

  public var isVertex: Bool { providerType == Self.providerVertex }
  public var isOpenAI: Bool { providerType == Self.providerOpenAI }
  public var explainThinkingBudget: Int { thinkingBudget < 0 ? 0 : thinkingBudget }

  public var persona: AiPersona {
    if personaId == AiPersona.kazusa.id { return .kazusa }
    if personaId == AiPersona.setsuna.id { return .setsuna }
    return AiPersona(id: "custom", name: customPersonaName, soul: customPersonaSoul)
  }

  public var validationError: String? {
    if AiEndpoints.sanitizeModel(model).isEmpty { return L10n.tr(.aiErrEmptyModel) }
    let hasBase = !AiEndpoints.normalizeBaseUrl(customBaseUrl).isEmpty
    switch providerType {
    case Self.providerOpenAI:
      return hasBase ? nil : L10n.tr(.aiErrEmptyBaseUrl)
    case Self.providerVertex:
      switch vertexAuthMode {
      case Self.vertexExpress:
        return AiEndpoints.sanitize(vertexApiKey).isEmpty ? L10n.tr(.aiErrEmptyVertexKey) : nil
      case Self.vertexAccessToken:
        if AiEndpoints.sanitize(vertexProject).isEmpty { return L10n.tr(.aiErrEmptyVertexProject) }
        return AiEndpoints.sanitize(vertexAccessTokenValue).isEmpty
          ? L10n.tr(.aiErrEmptyAccessToken) : nil
      default:
        if AiEndpoints.sanitize(vertexProject).isEmpty { return L10n.tr(.aiErrEmptyVertexProject) }
        return vertexServiceAccountJson.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
          ? L10n.tr(.aiErrEmptyServiceAccount) : nil
      }
    default:
      // A proxy may inject the key server-side, so a custom base URL alone is enough.
      return AiEndpoints.sanitize(geminiApiKey).isEmpty && !hasBase
        ? L10n.tr(.aiErrEmptyGeminiKey) : nil
    }
  }
  public var isConfigured: Bool { validationError == nil }

  /// Strips paste artefacts / `models/` and migrates retired 1.x/2.0/2.5 ids.
  public func withNormalizedModel() -> AiProviderSettings {
    var c = self
    let cleaned = AiEndpoints.sanitizeModel(model)
    let retired = cleaned.range(
      of: "^gemini-(?:1\\.[05]|2\\.[05])(?:$|[-.].*)",
      options: [.regularExpression, .caseInsensitive])
    c.model = (cleaned.isEmpty || (retired != nil && !isOpenAI)) ? Self.defaultModel : cleaned
    return c
  }

  var placeholderKey: String {
    if isVertex { return vertexApiKey }
    if isOpenAI { return openAIApiKey }
    return geminiApiKey
  }
}

public enum AiEndpoints {
  /// Removes control chars, CR/LF, zero-width / format / odd spaces; trims.
  public static func sanitize(_ v: String) -> String {
    let filtered = v.unicodeScalars.filter { sc in
      let c = sc.value
      if c < 0x20 || (0x7F...0x9F).contains(c) { return false }
      if c == 0xA0 || c == 0x180E || (0x2000...0x200F).contains(c) || (0x2028...0x202F).contains(c)
        || (0x205F...0x206F).contains(c) || c == 0x3000 || c == 0xFEFF
      {
        return false
      }
      return sc.properties.generalCategory != .format
    }
    var s = String.UnicodeScalarView()
    s.append(contentsOf: filtered)
    return String(s).trimmingCharacters(in: .whitespaces)
  }

  public static func sanitizeModel(_ v: String) -> String {
    var s = sanitize(v).filter { !$0.isWhitespace }
    if s.lowercased().hasPrefix("models/") { s = String(s.dropFirst(7)) }
    return s
  }

  static func cleanBase(_ raw: String) -> String {
    var s = sanitize(raw).filter { !$0.isWhitespace }
    if s.isEmpty { return s }
    if let i = s.firstIndex(of: "#") { s = String(s[..<i]) }
    if let i = s.firstIndex(of: "?") { s = String(s[..<i]) }
    if let r = s.range(of: "://") {
      s = s[..<r.lowerBound].lowercased() + "://" + s[r.upperBound...]
    } else {
      s = "https://" + s
    }
    while s.hasSuffix("/") { s.removeLast() }
    if let schemeEnd = s.range(of: "://")?.upperBound {
      let rest = s[schemeEnd...]
      if let slash = rest.firstIndex(of: "/") {
        let path = String(s[slash...])
        if let tail = path.range(
          of: "/(models|publishers|projects|chat)(/.*)?$",
          options: [.regularExpression, .caseInsensitive])
        {
          s = String(s[..<slash]) + path[..<tail.lowerBound]
        }
      }
    }
    while s.hasSuffix("/") { s.removeLast() }
    return s
  }

  /// Normalised base without a trailing `/v1`, `/v1beta`, `/v1beta1`, `/v1alpha`.
  public static func normalizeBaseUrl(_ raw: String) -> String {
    let s = cleanBase(raw)
    guard !s.isEmpty, let schemeEnd = s.range(of: "://")?.upperBound,
      s[schemeEnd...].contains("/")
    else { return s }
    var out = s.replacingOccurrences(
      of: "/(v1beta1|v1beta|v1alpha|v1)$", with: "",
      options: [.regularExpression, .caseInsensitive])
    while out.hasSuffix("/") { out.removeLast() }
    return out
  }

  /// Version pasted at the end of the custom URL (wins over the setting).
  public static func pastedVersion(_ raw: String) -> String? {
    let s = cleanBase(raw)
    guard !s.isEmpty, let schemeEnd = s.range(of: "://")?.upperBound, s[schemeEnd...].contains("/"),
      let r = s.range(
        of: "(v1beta1|v1beta|v1alpha|v1)$", options: [.regularExpression, .caseInsensitive])
    else { return nil }
    return s[r].lowercased()
  }

  static func enc(_ v: String) -> String {
    v.trimmingCharacters(in: .whitespaces).addingPercentEncoding(
      withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~"))) ?? v
  }

  public static func generateContentURL(_ s: AiProviderSettings) -> String {
    let m = enc(sanitizeModel(s.model))
    if s.isOpenAI {
      let base = normalizeBaseUrl(s.customBaseUrl)
      return "\(base)/\(pastedVersion(s.customBaseUrl) ?? "v1")/chat/completions"
    }
    if !s.isVertex {
      let base =
        normalizeBaseUrl(s.customBaseUrl).isEmpty
        ? AiProviderSettings.defaultGeminiBase
        : normalizeBaseUrl(s.customBaseUrl)
      let version =
        pastedVersion(s.customBaseUrl)
        ?? (sanitize(s.geminiApiVersion).isEmpty ? "v1beta" : sanitize(s.geminiApiVersion))
      let url = "\(base)/\(version)/models/\(m):generateContent"
      let key = sanitize(s.geminiApiKey)
      return s.proxyAuthStyle == AiProviderSettings.authQuery && !key.isEmpty
        ? "\(url)?key=\(enc(key))" : url
    }
    let custom = normalizeBaseUrl(s.customBaseUrl)
    let loc = sanitize(s.vertexLocation).isEmpty ? "global" : sanitize(s.vertexLocation)
    let host =
      !custom.isEmpty
      ? custom
      : (loc == "global"
        ? "https://aiplatform.googleapis.com" : "https://\(loc)-aiplatform.googleapis.com")
    let base = "\(host)/\(pastedVersion(s.customBaseUrl) ?? "v1")"
    if s.vertexAuthMode == AiProviderSettings.vertexExpress {
      return
        "\(base)/publishers/google/models/\(m):generateContent?key=\(enc(sanitize(s.vertexApiKey)))"
    }
    return
      "\(base)/projects/\(enc(sanitize(s.vertexProject)))/locations/\(enc(loc))/publishers/google/models/\(m):generateContent"
  }

  public static func redactURL(_ url: String) -> String {
    url.replacingOccurrences(of: "([?&]key=)[^&#]*", with: "$1***", options: .regularExpression)
  }

  public static func headers(_ s: AiProviderSettings, bearer: String?) -> [(String, String)] {
    var h: [(String, String)] = [("Content-Type", "application/json")]
    if s.isOpenAI {
      let key = sanitize(s.openAIApiKey)
      if !key.isEmpty { h.append(("Authorization", "Bearer \(key)")) }
    } else if !s.isVertex {
      let key = sanitize(s.geminiApiKey)
      if !key.isEmpty {
        switch s.proxyAuthStyle {
        case AiProviderSettings.authBearer: h.append(("Authorization", "Bearer \(key)"))
        case AiProviderSettings.authQuery: break
        default: h.append(("x-goog-api-key", key))
        }
      }
    } else if s.vertexAuthMode != AiProviderSettings.vertexExpress, let t = bearer.map(sanitize),
      !t.isEmpty
    {
      h.append(("Authorization", "Bearer \(t)"))
    }
    for (name, value) in parseExtraHeaders(s.extraHeaders, apiKey: sanitize(s.placeholderKey)) {
      h.removeAll { $0.0.caseInsensitiveCompare(name) == .orderedSame }
      h.append((name, value))
    }
    return h
  }

  /// `Name: value` lines with `{apiKey}` substituted; malformed lines skipped.
  public static func parseExtraHeaders(_ text: String, apiKey: String) -> [(String, String)] {
    text.split(whereSeparator: { $0 == "\n" || $0 == "\r" }).compactMap { raw in
      let line = sanitize(String(raw))
      guard let colon = line.firstIndex(of: ":"), colon != line.startIndex else { return nil }
      let name = line[..<colon].trimmingCharacters(in: .whitespaces)
      guard name.range(of: "^[!#$%&'*+.^_`|~0-9A-Za-z-]+$", options: .regularExpression) != nil
      else { return nil }
      let value = sanitize(
        String(line[line.index(after: colon)...]).replacingOccurrences(of: "{apiKey}", with: apiKey)
      )
      return (name, value)
    }
  }
}

/// Google service-account RS256 JWT -> OAuth access token (Vertex AI).
enum ServiceAccountAuth {
  static func base64url(_ d: Data) -> String {
    d.base64EncodedString().replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }

  /// Strips the PKCS#8 wrapper (if any) to get the PKCS#1 RSAPrivateKey DER.
  static func pkcs1(fromPEM pem: String) -> Data? {
    let body = pem.components(separatedBy: "\n").filter { !$0.hasPrefix("-----") }.joined()
    guard var der = Data(base64Encoded: body) else { return nil }
    let rsaOID: [UInt8] = [0x06, 0x09, 0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x01]
    if let r = der.range(of: Data(rsaOID)) {
      // OCTET STRING after the AlgorithmIdentifier holds the PKCS#1 key.
      var i = r.upperBound
      while i < der.count, der[i] != 0x04 { i += 1 }
      guard i + 1 < der.count else { return nil }
      var len = Int(der[i + 1])
      var start = i + 2
      if len & 0x80 != 0 {
        let n = len & 0x7F
        guard start + n <= der.count else { return nil }
        len = 0
        for k in 0..<n { len = (len << 8) | Int(der[start + k]) }
        start += n
      }
      guard start + len <= der.count else { return nil }
      der = der.subdata(in: start..<(start + len))
    }
    return der
  }

  static func accessToken(serviceAccountJSON: String, timeout: Double) async throws -> String {
    guard let data = serviceAccountJSON.data(using: .utf8),
      let sa = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let email = sa["client_email"] as? String, let pem = sa["private_key"] as? String
    else { throw AiError(.auth, L10n.tr(.aiErrInvalidSaJson)) }
    let tokenURI = (sa["token_uri"] as? String) ?? "https://oauth2.googleapis.com/token"
    guard let der = pkcs1(fromPEM: pem) else {
      throw AiError(.auth, L10n.tr(.aiErrInvalidPrivateKey))
    }
    let attrs: [String: Any] = [
      kSecAttrKeyType as String: kSecAttrKeyTypeRSA,
      kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
    ]
    var cfErr: Unmanaged<CFError>?
    guard let key = SecKeyCreateWithData(der as CFData, attrs as CFDictionary, &cfErr) else {
      throw AiError(.auth, L10n.tr(.aiErrInvalidPrivateKey))
    }
    let now = Int(Date().timeIntervalSince1970)
    let header = base64url(Data(#"{"alg":"RS256","typ":"JWT"}"#.utf8))
    let claims: [String: Any] = [
      "iss": email, "scope": "https://www.googleapis.com/auth/cloud-platform", "aud": tokenURI,
      "iat": now, "exp": now + 3600,
    ]
    let payload = base64url(try JSONSerialization.data(withJSONObject: claims))
    let signingInput = "\(header).\(payload)"
    guard
      let sig = SecKeyCreateSignature(
        key, .rsaSignatureMessagePKCS1v15SHA256, Data(signingInput.utf8) as CFData, &cfErr) as Data?
    else { throw AiError(.auth, L10n.tr(.aiErrJwtSignFailed)) }
    let jwt = "\(signingInput).\(base64url(sig))"
    guard let tokenURL = URL(string: tokenURI) else {
      throw AiError(.auth, L10n.tr(.aiErrInvalidTokenUri))
    }
    var req = URLRequest(url: tokenURL, timeoutInterval: timeout)
    req.httpMethod = "POST"
    req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
    req.httpBody = Data(
      "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=\(jwt)".utf8)
    let (body, resp) = try await URLSession.shared.data(for: req)
    guard (resp as? HTTPURLResponse)?.statusCode == 200,
      let obj = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
      let token = obj["access_token"] as? String
    else { throw AiError(.auth, L10n.tr(.aiErrTokenExchangeFailed)) }
    return token
  }
}

/// Prompt builders (kotori 10 rules + WA2 notes, zh-CN output).
public enum Wa2Prompts {
  public static let maxContextLines = 3
  public static let invalidJSONNudge =
    "Your previous answer was not valid JSON for the required schema. Return ONLY one valid JSON object matching the schema, with no prose and no code fences."
  public static let schemaHint = """
    Required JSON object shape (omit optional fields when not applicable; never wrap in markdown fences):
    {"translation": "string (required)", "literalTranslation": "string (optional)", "officialTranslationNote": "string (optional)",
     "register": "polite|plain|casual|rough|honorific|humble|dialect|literary (optional)", "tone": "string (optional)",
     "ruby": [{"base": "string", "ruby": "string (hiragana on kanji segments only, optional)"}],
     "chunks": [{"surface": "string", "reading": "string", "textbookForm": "string",
       "spokenEvolution": {"kind": "string", "derivation": "string", "formality": 0.0},
       "role": "string", "meaning": "string", "nuance": "string (optional)",
       "vocab": [{"surface": "string", "lemma": "string", "lemmaReading": "string", "partOfSpeech": "noun|verb|i-adjective|na-adjective|adverb|particle|auxiliary|conjunction|pronoun|counter|interjection|expression|prefix|suffix|proper-noun|onomatopoeia|other", "meaning": "string", "conjugation": "string (optional)", "jlpt": "N5|N4|N3|N2|N1 (optional)", "notes": "string (optional)"}]}],
     "grammar": [{"pattern": "string", "chunkSurfaces": ["string"], "explanation": "string", "jlpt": "N5|N4|N3|N2|N1 (optional)"}]}
    """

  public static let systemInstruction = [
    "You are an expert Japanese teacher who explains real, spoken Japanese from anime, manga and visual novels to learners.",
    "Break the TARGET sentence down and answer ONLY with JSON matching the response schema.",
    "",
    "Rules:",
    "1. `chunks` are semantic chunks (意群/phrases) that cover the TARGET sentence from left to right, in order, without gaps or overlaps (punctuation may be left out).",
    "2. Every `surface` (chunk and vocab) MUST be a verbatim substring of the TARGET sentence, copied character-for-character (same kana/kanji, same width, same small kana, same long-vowel marks). Never normalise, never correct typos, never output indices.",
    "3. Each vocab `surface` lies inside its chunk's `surface`; list vocab in left-to-right order. `lemma` is the dictionary form.",
    "4. `ruby` segments the WHOLE TARGET sentence: concatenating every `base` must reproduce the sentence exactly. Give `ruby` (hiragana reading) ONLY on segments containing kanji; omit it for kana, Latin, digits and punctuation. Prefer short kanji-run segments (e.g. 食|べて, not 食べて).",
    "5. `textbookForm` is always present: the standard/textbook form of the chunk (e.g. surface てんじゃねぇ → textbookForm ているのではない). If the chunk is already standard, repeat the surface.",
    "6. `spokenEvolution` ONLY when surface differs from textbookForm: `kind` (short label such as 縮約, 音便, 俗语, 方言), `derivation` as steps \"A → B → C\", `formality` from 0 (very rough) to 1 (formal). Omit it otherwise.",
    "7. Write every explanation field (translation, literalTranslation, officialTranslationNote, tone, role, meaning, nuance, derivation, conjugation, notes, grammar explanation) in Simplified Chinese (简体中文).",
    "8. Context lines are for understanding only. Explain ONLY the TARGET sentence.",
    "9. `grammar.chunkSurfaces` lists the chunk surfaces (verbatim) that instantiate each pattern; write `pattern` in textbook notation such as 〜ばかりに.",
    "10. Add `literalTranslation` only when it differs meaningfully from `translation`.",
    "",
    "WHITE ALBUM 2 notes:",
    "- The TARGET sentence is a line from the visual novel WHITE ALBUM 2 (Leaf, 2010-2011): spoken dialogue or the inner monologue of 北原春希. The speaker, when known, is given; treat lines without a speaker as narration/monologue.",
    "- If an official fan Chinese translation (CK-GAL) is provided, use it only to disambiguate meaning; still write your own natural `translation`. When the official translation omits, softens or changes a nuance worth learning, explain it briefly in `officialTranslationNote` (简体中文); otherwise omit that field.",
    "- Script furigana may appear in the sentence as plain kanji; always produce `ruby` yourself.",
  ].joined(separator: "\n")

  public static func explainUserPrompt(_ req: ExplainRequest) -> String {
    var lines: [String] = []
    if let hint = req.sceneHint, !hint.isEmpty { lines.append("Scene: \(hint)") }
    let jp = (req.speakerJp ?? "").trimmingCharacters(in: .whitespaces)
    let cn = (req.speakerCn ?? "").trimmingCharacters(in: .whitespaces)
    if !jp.isEmpty && !cn.isEmpty && cn != jp {
      lines.append("Speaker: \(jp) (\(cn))")
    } else if !jp.isEmpty {
      lines.append("Speaker: \(jp)")
    } else if !cn.isEmpty {
      lines.append("Speaker: \(cn)")
    } else {
      lines.append("Speaker: (narration / inner monologue)")
    }
    let ctx = req.contextBefore.filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
      .suffix(maxContextLines)
    if !ctx.isEmpty {
      lines.append("Context before (do not explain):")
      ctx.forEach { lines.append("- \($0)") }
    }
    if let off = req.officialCnTranslation, !off.trimmingCharacters(in: .whitespaces).isEmpty {
      lines.append(
        "Official Chinese translation (CK-GAL, reference only): \(off.trimmingCharacters(in: .whitespaces))"
      )
    }
    let script = req.scriptRuby.filter {
      $0.span.start >= 0 && $0.span.end <= req.sentence.utf16Count && !$0.span.isEmpty
    }
    if !script.isEmpty {
      lines.append(
        "Script furigana (authoritative, keep these readings): "
          + script.map { "\(req.sentence.utf16Slice($0.span.start, $0.span.end))=\($0.reading)" }
          .joined(separator: ", "))
    }
    lines += ["TARGET sentence (between the markers, verbatim):", "<<<", req.sentence, ">>>"]
    return lines.joined(separator: "\n")
  }

  public static func followUpSystem(_ expl: SentenceExplanation, persona: AiPersona) -> String {
    var lines = [
      "You are a friendly, precise Japanese teacher answering follow-up questions about one sentence a learner is studying (from the visual novel WHITE ALBUM 2)."
    ]
    let name = persona.name.trimmingCharacters(in: .whitespaces)
    if !name.isEmpty { lines.append("Your name/nickname is \"\(name)\".") }
    let soul = persona.soul.trimmingCharacters(in: .whitespacesAndNewlines)
    lines.append(
      "Your persona / soul (stay in character while keeping Japanese grammatical and lexical explanations accurate):\n"
        + (soul.isEmpty ? "" : soul + "\n") + AiPersona.accuracyClause)
    lines.append(
      "Answer in Simplified Chinese (简体中文). Be concise. Markdown-light only: **bold**, lists and `inline code`; no HTML, no headings, no tables."
    )
    lines.append(
      "Quote Japanese verbatim. If the question is unrelated to Japanese learning, answer briefly and steer back."
    )
    lines.append("")
    lines.append("Breakdown of the sentence being discussed (JSON):")
    let summary: [String: Any] = [
      "sentence": expl.sentence, "translation": expl.translation,
      "chunks": expl.chunks.map {
        [
          "surface": $0.surface, "reading": $0.reading, "textbookForm": $0.textbookForm,
          "role": $0.role,
          "meaning": $0.meaning,
        ]
      },
      "vocab": expl.vocab.map {
        [
          "surface": $0.surface, "lemma": $0.lemma, "reading": $0.lemmaReading,
          "pos": $0.partOfSpeech,
          "meaning": $0.meaning,
        ]
      },
      "grammar": expl.grammar.map { ["pattern": $0.pattern, "explanation": $0.explanation] },
    ]
    let data = (try? JSONSerialization.data(withJSONObject: summary)) ?? Data()
    lines.append(String(decoding: data, as: UTF8.self))
    return lines.joined(separator: "\n")
  }

  /// Gemini `responseSchema` (OpenAPI subset), identical to kotori's.
  public static var responseSchema: [String: Any] {
    func str() -> [String: Any] { ["type": "STRING"] }
    let ruby: [String: Any] = [
      "type": "ARRAY",
      "items": [
        "type": "OBJECT", "properties": ["base": str(), "ruby": str()], "required": ["base"],
        "propertyOrdering": ["base", "ruby"],
      ],
    ]
    let vocab: [String: Any] = [
      "type": "ARRAY",
      "items": [
        "type": "OBJECT",
        "properties": [
          "surface": str(), "lemma": str(), "lemmaReading": str(),
          "partOfSpeech": ["type": "STRING", "enum": kPartsOfSpeech], "meaning": str(),
          "conjugation": str(), "jlpt": ["type": "STRING", "enum": kJlptLevels], "notes": str(),
        ],
        "required": ["surface", "lemma", "lemmaReading", "partOfSpeech", "meaning"],
        "propertyOrdering": [
          "surface", "lemma", "lemmaReading", "partOfSpeech", "meaning", "conjugation", "jlpt",
          "notes",
        ],
      ],
    ]
    let chunks: [String: Any] = [
      "type": "ARRAY",
      "items": [
        "type": "OBJECT",
        "properties": [
          "surface": str(), "reading": str(), "textbookForm": str(),
          "spokenEvolution": [
            "type": "OBJECT",
            "properties": ["kind": str(), "derivation": str(), "formality": ["type": "NUMBER"]],
            "required": ["kind", "derivation"],
            "propertyOrdering": ["kind", "derivation", "formality"],
          ],
          "role": str(), "meaning": str(), "nuance": str(), "vocab": vocab,
        ],
        "required": ["surface", "reading", "textbookForm", "role", "meaning", "vocab"],
        "propertyOrdering": [
          "surface", "reading", "textbookForm", "spokenEvolution", "role", "meaning", "nuance",
          "vocab",
        ],
      ],
    ]
    let grammar: [String: Any] = [
      "type": "ARRAY",
      "items": [
        "type": "OBJECT",
        "properties": [
          "pattern": str(), "chunkSurfaces": ["type": "ARRAY", "items": str()],
          "explanation": str(),
          "jlpt": ["type": "STRING", "enum": kJlptLevels],
        ],
        "required": ["pattern", "chunkSurfaces", "explanation"],
        "propertyOrdering": ["pattern", "chunkSurfaces", "explanation", "jlpt"],
      ],
    ]
    return [
      "type": "OBJECT",
      "properties": [
        "translation": str(), "literalTranslation": str(), "officialTranslationNote": str(),
        "register": ["type": "STRING", "enum": RegisterTag.allCases.map(\.rawValue)], "tone": str(),
        "ruby": ruby, "chunks": chunks, "grammar": grammar,
      ],
      "required": ["translation", "ruby", "chunks", "grammar"],
      "propertyOrdering": [
        "translation", "literalTranslation", "officialTranslationNote", "register", "tone", "ruby",
        "chunks", "grammar",
      ],
    ]
  }
}

/// One generation turn.
public struct ChatTurn: Sendable {
  public var role: String  // "user" | "model"
  public var text: String
  public init(role: String, text: String) {
    self.role = role
    self.text = text
  }
}

public final class AiClient: @unchecked Sendable {
  public let settings: AiProviderSettings
  private let session: URLSession
  private var vertexToken: (String, Date)?
  private let lock = NSLock()

  public init(settings: AiProviderSettings, session: URLSession = .shared) {
    self.settings = settings.withNormalizedModel()
    self.session = session
  }

  /// Builds the HTTP request body for a turn list (exposed for tests).
  public func requestBody(
    system: String, turns: [ChatTurn], json: Bool, schema: Bool, thinking: Int?
  ) -> [String: Any] {
    if settings.isOpenAI {
      var messages: [[String: Any]] = [["role": "system", "content": system]]
      for t in turns {
        messages.append(["role": t.role == "model" ? "assistant" : "user", "content": t.text])
      }
      var body: [String: Any] = [
        "model": AiEndpoints.sanitizeModel(settings.model), "messages": messages,
        "temperature": settings.temperature,
      ]
      if json { body["response_format"] = ["type": "json_object"] }
      return body
    }
    var gen: [String: Any] = ["temperature": settings.temperature]
    if json {
      gen["responseMimeType"] = "application/json"
      if schema { gen["responseSchema"] = Wa2Prompts.responseSchema }
    }
    if let thinking, thinking >= 0 { gen["thinkingConfig"] = ["thinkingBudget": thinking] }
    return [
      "systemInstruction": ["parts": [["text": system]]],
      "contents": turns.map { ["role": $0.role, "parts": [["text": $0.text]]] },
      "generationConfig": gen,
    ]
  }

  private func bearer() async throws -> String? {
    guard settings.isVertex else { return nil }
    if settings.vertexAuthMode == AiProviderSettings.vertexAccessToken {
      return AiEndpoints.sanitize(settings.vertexAccessTokenValue)
    }
    if settings.vertexAuthMode == AiProviderSettings.vertexExpress { return nil }
    if let cached = lock.withLock({ vertexToken }), cached.1 > Date() { return cached.0 }
    let token = try await ServiceAccountAuth.accessToken(
      serviceAccountJSON: settings.vertexServiceAccountJson, timeout: settings.timeoutSeconds)
    lock.withLock { vertexToken = (token, Date().addingTimeInterval(3000)) }
    return token
  }

  func send(_ body: [String: Any]) async throws -> String {
    guard let url = URL(string: AiEndpoints.generateContentURL(settings)) else {
      throw AiError(.invalidArgument, L10n.tr(.aiErrInvalidUrl))
    }
    var req = URLRequest(url: url, timeoutInterval: settings.timeoutSeconds)
    req.httpMethod = "POST"
    for (k, v) in AiEndpoints.headers(settings, bearer: try await bearer()) {
      req.setValue(v, forHTTPHeaderField: k)
    }
    req.httpBody = try JSONSerialization.data(withJSONObject: body)
    let data: Data
    let resp: URLResponse
    do {
      (data, resp) = try await session.data(for: req)
    } catch let e as URLError where e.code == .timedOut {
      VibeDiagnosticLog.shared.log(
        "AI", "timeout provider=\(settings.providerType) model=\(settings.model)")
      throw AiError(.timeout, L10n.tr(.aiErrTimeout))
    } catch is CancellationError {
      throw AiError(.cancelled, L10n.tr(.aiErrCancelled))
    } catch {
      VibeDiagnosticLog.shared.log(
        "AI",
        "network error provider=\(settings.providerType) model=\(settings.model) err=\(error.localizedDescription)"
      )
      throw AiError(.network, L10n.tr(.aiErrNetwork, error.localizedDescription))
    }
    let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
    let text = String(decoding: data, as: UTF8.self)
    guard status == 200 else {
      VibeDiagnosticLog.shared.log(
        "AI", "http status=\(status) provider=\(settings.providerType) model=\(settings.model)")
      let code: AiErrorCode =
        status == 400
        ? .invalidArgument
        : (status == 401 || status == 403)
          ? .auth
          : status == 404 ? .notFound : status == 429 ? .quota : .network
      throw AiError(code, "HTTP \(status): \(text.prefix(300))", httpStatus: status)
    }
    guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      throw AiError(.invalidResponse, L10n.tr(.aiErrNotJson))
    }
    if settings.isOpenAI {
      let choices = obj["choices"] as? [[String: Any]]
      let msg = choices?.first?["message"] as? [String: Any]
      guard let content = msg?["content"] as? String, !content.isEmpty else {
        throw AiError(.invalidResponse, L10n.tr(.aiErrEmptyResponse))
      }
      return content
    }
    let cands = obj["candidates"] as? [[String: Any]]
    if let reason = cands?.first?["finishReason"] as? String,
      ["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION"].contains(reason)
    {
      throw AiError(.safety, L10n.tr(.aiErrSafetyBlocked, reason))
    }
    let parts = (cands?.first?["content"] as? [String: Any])?["parts"] as? [[String: Any]] ?? []
    let out = parts.filter { ($0["thought"] as? Bool) != true }.compactMap { $0["text"] as? String }
      .joined()
    guard !out.isEmpty else { throw AiError(.invalidResponse, L10n.tr(.aiErrEmptyResponse)) }
    return out
  }

  /// JSON generation with the HTTP 400 fallbacks (drop thinkingConfig, then
  /// responseSchema + schema hint in systemInstruction).
  func generateJSON(system: String, turns: [ChatTurn], thinking: Int?) async throws -> String {
    do {
      return try await send(
        requestBody(system: system, turns: turns, json: true, schema: true, thinking: thinking))
    } catch let e as AiError where e.httpStatus == 400 && !settings.isOpenAI {
      do {
        return try await send(
          requestBody(system: system, turns: turns, json: true, schema: true, thinking: nil))
      } catch let e2 as AiError where e2.httpStatus == 400 {
        return try await send(
          requestBody(
            system: system + "\n\n" + Wa2Prompts.schemaHint, turns: turns, json: true,
            schema: false, thinking: nil))
      }
    }
  }

  public func explain(_ req: ExplainRequest, id: String) async throws -> SentenceExplanation {
    guard settings.isConfigured else {
      throw AiError(.notConfigured, settings.validationError ?? L10n.tr(.aiErrNotConfigured))
    }
    let turns = [ChatTurn(role: "user", text: Wa2Prompts.explainUserPrompt(req))]
    let now = Int64(Date().timeIntervalSince1970 * 1000)
    let text = try await generateJSON(
      system: Wa2Prompts.systemInstruction, turns: turns, thinking: settings.explainThinkingBudget)
    do {
      return try ExplainJSONParser.parse(
        text, request: req, id: id, model: settings.model, createdAt: now)
    } catch {
      // One retry with the invalid-JSON nudge.
      let retry =
        turns + [
          ChatTurn(role: "model", text: text),
          ChatTurn(role: "user", text: Wa2Prompts.invalidJSONNudge),
        ]
      let again = try await generateJSON(
        system: Wa2Prompts.systemInstruction, turns: retry, thinking: settings.explainThinkingBudget
      )
      return try ExplainJSONParser.parse(
        again, request: req, id: id, model: settings.model, createdAt: now)
    }
  }

  public func askFollowUp(
    _ expl: SentenceExplanation, history: [FollowUpMessage], question: String
  ) async throws -> String {
    guard settings.isConfigured else {
      throw AiError(.notConfigured, settings.validationError ?? L10n.tr(.aiErrNotConfigured))
    }
    var turns = history.filter { !$0.text.isEmpty }.map {
      ChatTurn(role: $0.role == "model" ? "model" : "user", text: $0.text)
    }
    turns.append(ChatTurn(role: "user", text: question))
    let body = requestBody(
      system: Wa2Prompts.followUpSystem(expl, persona: settings.persona), turns: turns, json: false,
      schema: false, thinking: settings.thinkingBudget >= 0 ? settings.thinkingBudget : nil)
    do {
      return try await send(body)
    } catch let e as AiError where e.httpStatus == 400 {
      return try await send(
        requestBody(
          system: Wa2Prompts.followUpSystem(expl, persona: settings.persona), turns: turns,
          json: false, schema: false, thinking: nil))
    }
  }

  /// Round-trip connection test ("Reply with the single word: OK").
  public func testConnection() async -> (ok: Bool, latencyMs: Int, message: String) {
    let t0 = Date()
    do {
      let out = try await send(
        requestBody(
          system: "You are a connectivity probe.",
          turns: [ChatTurn(role: "user", text: "Reply with the single word: OK")], json: false,
          schema: false, thinking: settings.isOpenAI ? nil : settings.explainThinkingBudget))
      let ms = Int(Date().timeIntervalSince(t0) * 1000)
      return (true, ms, L10n.tr(.aiTestSuccess, settings.model, ms, String(out.prefix(20))))
    } catch {
      return (false, Int(Date().timeIntervalSince(t0) * 1000), error.localizedDescription)
    }
  }
}
