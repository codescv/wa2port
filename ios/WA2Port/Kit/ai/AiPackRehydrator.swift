// Copyright 2026 Google LLC
//
// Re-hydration of Method 3A clean-room `ai-pack-v1` entries (decoded by the
// C++ `OfflineAiPack` reader and handed over as JSON) over the player's own
// script sentence (`PackEntry.toExplanation` parity), plus the explanation
// cache key and the tolerant parser for live LLM JSON answers.

import CryptoKit
import Foundation

public let kPromptVersion = "wa2-v1"
public let kTargetLanguage = "zh-CN"

/// Raw clean-room pack entry (`PackEntry.ToJson()` in core/aipack.cc).
public struct PackEntryJSON: Codable, Sendable {
  public struct Ruby: Codable, Sendable {
    public var start: Int
    public var end: Int
    public var reading: String
  }
  public struct Evolution: Codable, Sendable {
    public var kind: String
    public var derivation: String
    public var formality: Double?
  }
  public struct Vocab: Codable, Sendable {
    public var start: Int
    public var end: Int
    public var alignment: SpanAlignment
    public var unalignedSurface: String?
    public var lemma: String?
    public var lemmaReading: String
    public var pos: String
    public var meaning: String
    public var conjugation: String?
    public var jlpt: String?
    public var pitchAccent: Int?
    public var notes: String?
  }
  public struct Chunk: Codable, Sendable {
    public var start: Int
    public var end: Int
    public var alignment: SpanAlignment
    public var unalignedSurface: String?
    public var readingMode: Int
    public var reading: String?
    public var textbookDiff: String?
    public var spokenEvolution: Evolution?
    public var role: String
    public var meaning: String
    public var nuance: String?
    public var vocab: [Vocab]
  }
  public struct Grammar: Codable, Sendable {
    public var pattern: String
    public var chunkIndices: [Int]
    public var explanation: String
    public var jlpt: String?
  }
  public var sentenceLength: Int
  public var translation: String
  public var literalTranslation: String?
  public var officialTranslationNote: String?
  public var noteCnHash: Int
  public var register: String?
  public var tone: String?
  public var ruby: [Ruby]
  public var chunks: [Chunk]
  public var grammar: [Grammar]
}

public enum AiPackRehydrator {
  static let readingExplicit = 0
  static let readingSurface = 1
  static let readingHiragana = 2

  /// Re-hydrates `json` over `req.sentence`; nil on mismatch / bad spans.
  /// `noteScopeHash` computes the CK-GAL scope hash (whitespace-insensitive).
  public static func explanation(
    json: String, request req: ExplainRequest, id: String, model: String,
    promptVersion: String, createdAt: Int64, noteScopeHash: (String) -> Int32
  ) -> SentenceExplanation? {
    guard let data = json.data(using: .utf8),
      let e = try? JSONDecoder().decode(PackEntryJSON.self, from: data)
    else { return nil }
    let sentence = req.sentence
    let len = sentence.utf16Count
    guard e.sentenceLength == len else { return nil }
    func ok(_ s: Int, _ t: Int) -> Bool { s >= 0 && s <= t && t <= len }
    for r in e.ruby where !ok(r.start, r.end) || r.start == r.end { return nil }
    for c in e.chunks {
      if !ok(c.start, c.end) { return nil }
      for v in c.vocab where !ok(v.start, v.end) { return nil }
    }
    for g in e.grammar {
      for i in g.chunkIndices where i < 0 || i >= e.chunks.count { return nil }
    }

    var base: [RubyToken] = []
    var pos = 0
    for r in e.ruby.sorted(by: { $0.start < $1.start }) {
      if r.start < pos { continue }
      if r.start > pos {
        base += RubyBuilder.plainRuns(sentence.utf16Slice(pos, r.start), offset: pos)
      }
      base.append(
        RubyToken(
          base: sentence.utf16Slice(r.start, r.end), ruby: r.reading,
          span: CharSpan(r.start, r.end)))
      pos = r.end
    }
    if pos < len { base += RubyBuilder.plainRuns(sentence.utf16Slice(pos, len), offset: pos) }
    let fullRuby = RubyBuilder.overlayScriptRuby(
      sentence: sentence, ruby: base, script: req.scriptRuby)

    var vocab: [VocabEntry] = []
    var chunks: [SemanticChunk] = []
    for (ci, c) in e.chunks.enumerated() {
      let span = CharSpan(c.start, c.end)
      let surface =
        c.alignment == .unaligned
        ? (c.unalignedSurface ?? "") : sentence.utf16Slice(c.start, c.end)
      let reading: String
      switch c.readingMode {
      case readingSurface: reading = surface
      case readingHiragana: reading = JapaneseText.katakanaToHiragana(surface)
      default: reading = c.reading ?? ""
      }
      var ids: [String] = []
      for v in c.vocab {
        let vSurface =
          v.alignment == .unaligned
          ? (v.unalignedSurface ?? "") : sentence.utf16Slice(v.start, v.end)
        let lemma = v.lemma.nilIfBlank ?? vSurface
        let vid = "v\(vocab.count)"
        vocab.append(
          VocabEntry(
            id: vid, span: CharSpan(v.start, v.end), alignment: v.alignment, surface: vSurface,
            lemma: lemma, lemmaReading: v.lemmaReading,
            lemmaRuby: RubyBuilder.computeWordRuby(lemma, reading: v.lemmaReading),
            partOfSpeech: v.pos, meaning: v.meaning, conjugation: v.conjugation.nilIfBlank,
            jlpt: v.jlpt.nilIfBlank, pitchAccent: v.pitchAccent, notes: v.notes.nilIfBlank))
        ids.append(vid)
      }
      let evo = c.spokenEvolution.map {
        SpokenEvolution(kind: $0.kind, derivation: $0.derivation, formality: $0.formality)
      }
      chunks.append(
        SemanticChunk(
          id: "c\(ci)", span: span, alignment: c.alignment, surface: surface, reading: reading,
          ruby: RubyBuilder.sliceRuby(fullRuby, span: span),
          textbookForm: c.textbookDiff.nilIfEmpty ?? surface,
          spokenEvolution: evo, role: c.role, meaning: c.meaning, nuance: c.nuance.nilIfBlank,
          vocabIds: ids))
    }
    let grammar = e.grammar.enumerated().map { gi, g in
      GrammarPoint(
        id: "g\(gi)", pattern: g.pattern,
        chunkIds: Array(NSOrderedSet(array: g.chunkIndices.map { "c\($0)" })) as? [String] ?? [],
        explanation: g.explanation, jlpt: g.jlpt.nilIfBlank)
    }
    let official = req.officialCnTranslation.nilIfBlank
    var note = e.officialTranslationNote.nilIfBlank
    if note != nil, e.noteCnHash != 0 {
      if official == nil || Int(noteScopeHash(official!)) != e.noteCnHash { note = nil }
    }
    return SentenceExplanation(
      id: id, sentence: sentence, ruby: fullRuby, translation: e.translation,
      literalTranslation: e.literalTranslation.nilIfBlank, officialCnTranslation: official,
      officialTranslationNote: note, chunks: chunks, vocab: vocab, grammar: grammar,
      register: RegisterTag.parse(e.register), tone: e.tone.nilIfBlank,
      speakerJp: req.speakerJp, speakerCn: req.speakerCn, model: model,
      promptVersion: promptVersion, createdAt: createdAt, fromCache: true)
  }
}

extension Optional where Wrapped == String {
  var nilIfEmpty: String? {
    guard let s = self, !s.isEmpty else { return nil }
    return s
  }
  var nilIfBlank: String? {
    guard let s = self, !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      return nil
    }
    return s
  }
}

public enum ExplainCacheKey {
  public static func sha256Hex(_ s: String) -> String {
    SHA256.hash(data: Data(s.utf8)).map { String(format: "%02x", $0) }.joined()
  }

  /// `ex_<sha256>` over the canonical JSON array (ExplainCache.key parity).
  public static func key(_ req: ExplainRequest, model: String) -> String {
    let ruby = req.scriptRuby.map { "\($0.span.start)-\($0.span.end)=\($0.reading)" }
      .joined(separator: "|")
    let parts = [
      kPromptVersion, model, kTargetLanguage,
      (req.speakerJp ?? "").trimmingCharacters(in: .whitespacesAndNewlines), req.sentence,
      (req.officialCnTranslation ?? "").trimmingCharacters(in: .whitespacesAndNewlines), ruby,
    ]
    let data =
      (try? JSONSerialization.data(withJSONObject: parts, options: [.withoutEscapingSlashes]))
      ?? Data()
    return "ex_" + sha256Hex(String(decoding: data, as: UTF8.self))
  }
}

/// Monotonic surface -> span alignment (exact, then NFKC/kana-folded fuzzy).
public enum SpanAlign {
  public struct Result {
    public var spans: [CharSpan]
    public var alignment: [SpanAlignment]
  }

  static func fold(_ s: String) -> String {
    JapaneseText.katakanaToHiragana(s.precomposedStringWithCompatibilityMapping)
      .replacingOccurrences(of: "〜", with: "～")
  }

  public static func align(_ sentence: String, _ surfaces: [String]) -> Result {
    let ns = sentence as NSString
    var cursor = 0
    var spans: [CharSpan] = []
    var alignment: [SpanAlignment] = []
    for s in surfaces {
      guard !s.isEmpty else {
        spans.append(CharSpan(cursor, cursor))
        alignment.append(.unaligned)
        continue
      }
      let range = NSRange(location: cursor, length: ns.length - cursor)
      let hit = ns.range(of: s, options: [], range: range)
      if hit.location != NSNotFound {
        spans.append(CharSpan(hit.location, hit.location + hit.length))
        alignment.append(.exact)
        cursor = hit.location + hit.length
        continue
      }
      let fuzzy = ns.range(
        of: s, options: [.caseInsensitive, .widthInsensitive, .diacriticInsensitive], range: range)
      if fuzzy.location != NSNotFound {
        spans.append(CharSpan(fuzzy.location, fuzzy.location + fuzzy.length))
        alignment.append(.fuzzy)
        cursor = fuzzy.location + fuzzy.length
        continue
      }
      // Kana-folded search over code-unit windows of the same length.
      let target = fold(s)
      var found: CharSpan? = nil
      let n = s.utf16Count
      if n > 0, cursor + n <= ns.length {
        for start in cursor...(ns.length - n) {
          if fold(ns.substring(with: NSRange(location: start, length: n))) == target {
            found = CharSpan(start, start + n)
            break
          }
        }
      }
      if let f = found {
        spans.append(f)
        alignment.append(.fuzzy)
        cursor = f.end
      } else {
        spans.append(CharSpan(cursor, cursor))
        alignment.append(.unaligned)
      }
    }
    return Result(spans: spans, alignment: alignment)
  }
}

/// Tolerant parser of the model's JSON answer into a SentenceExplanation.
public enum ExplainJSONParser {
  static func stripFence(_ text: String) -> String {
    var t = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if t.hasPrefix("```") {
      if let nl = t.firstIndex(of: "\n") { t = String(t[t.index(after: nl)...]) }
      if t.hasSuffix("```") { t = String(t.dropLast(3)) }
    }
    if let a = t.firstIndex(of: "{"), let b = t.lastIndex(of: "}"), a < b {
      t = String(t[a...b])
    }
    return t
  }

  static func str(_ o: [String: Any], _ k: String) -> String {
    (o[k] as? String) ?? ((o[k] as? NSNumber)?.stringValue ?? "")
  }
  static func opt(_ o: [String: Any], _ k: String) -> String? {
    let s = str(o, k).trimmingCharacters(in: .whitespacesAndNewlines)
    return s.isEmpty ? nil : s
  }
  static func objects(_ o: [String: Any], _ k: String) -> [[String: Any]] {
    (o[k] as? [Any])?.compactMap { $0 as? [String: Any] } ?? []
  }
  static func normPos(_ v: String?) -> String {
    let k = (v ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      .replacingOccurrences(of: "_", with: "-").replacingOccurrences(of: " ", with: "-")
    return kPartsOfSpeech.contains(k) ? k : "other"
  }
  static func normJlpt(_ v: String?) -> String? {
    let k = (v ?? "").trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
    return kJlptLevels.contains(k) ? k : nil
  }

  public static func parse(
    _ text: String, request req: ExplainRequest, id: String, model: String, createdAt: Int64
  ) throws -> SentenceExplanation {
    guard let data = stripFence(text).data(using: .utf8),
      let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    else { throw AiError(.invalidResponse, L10n.tr(.aiErrOutputNotObject)) }
    let translation = str(root, "translation")
    if translation.isEmpty {
      throw AiError(.invalidResponse, L10n.tr(.aiErrMissingTranslation))
    }
    let sentence = req.sentence
    let rawChunks = objects(root, "chunks")
    let chunkAlign = SpanAlign.align(sentence, rawChunks.map { str($0, "surface") })
    var vocab: [VocabEntry] = []
    var chunks: [SemanticChunk] = []
    // Sentence ruby: model segments laid over the sentence; fall back to runs.
    var ruby: [RubyToken] = []
    var cursor = 0
    var concatOK = true
    for r in objects(root, "ruby") {
      let b = str(r, "base")
      let n = b.utf16Count
      if n == 0 { continue }
      if cursor + n > sentence.utf16Count || sentence.utf16Slice(cursor, cursor + n) != b {
        concatOK = false
        break
      }
      ruby.append(
        RubyToken(
          base: b, ruby: RubyBuilder.cleanReading(opt(r, "ruby"), base: b),
          span: CharSpan(cursor, cursor + n)))
      cursor += n
    }
    if !concatOK || cursor != sentence.utf16Count {
      ruby = RubyBuilder.plainRuns(sentence, offset: 0)
    }
    ruby = RubyBuilder.overlayScriptRuby(sentence: sentence, ruby: ruby, script: req.scriptRuby)
    for (ci, rc) in rawChunks.enumerated() {
      let span = chunkAlign.spans[ci]
      let alignment = chunkAlign.alignment[ci]
      let surface =
        alignment == .unaligned ? str(rc, "surface") : sentence.utf16Slice(span.start, span.end)
      let chunkText = sentence.utf16Slice(span.start, span.end)
      let rawVocab = objects(rc, "vocab")
      let vAlign = SpanAlign.align(chunkText, rawVocab.map { str($0, "surface") })
      var ids: [String] = []
      for (vi, rv) in rawVocab.enumerated() {
        let local = vAlign.spans[vi]
        let vAlignment: SpanAlignment = alignment == .unaligned ? .unaligned : vAlign.alignment[vi]
        let vSpan = CharSpan(span.start + local.start, span.start + local.end)
        let vSurface =
          vAlignment == .unaligned
          ? str(rv, "surface") : sentence.utf16Slice(vSpan.start, vSpan.end)
        let lemma = opt(rv, "lemma") ?? vSurface
        let lemmaReading = str(rv, "lemmaReading")
        let vid = "v\(vocab.count)"
        vocab.append(
          VocabEntry(
            id: vid, span: vSpan, alignment: vAlignment, surface: vSurface, lemma: lemma,
            lemmaReading: lemmaReading,
            lemmaRuby: RubyBuilder.computeWordRuby(lemma, reading: lemmaReading),
            partOfSpeech: normPos(opt(rv, "partOfSpeech")), meaning: str(rv, "meaning"),
            conjugation: opt(rv, "conjugation"), jlpt: normJlpt(opt(rv, "jlpt")),
            pitchAccent: (rv["pitchAccent"] as? NSNumber)?.intValue, notes: opt(rv, "notes")))
        ids.append(vid)
      }
      let textbook = opt(rc, "textbookForm") ?? surface
      var evo: SpokenEvolution? = nil
      if let e = rc["spokenEvolution"] as? [String: Any], textbook != surface {
        evo = SpokenEvolution(
          kind: str(e, "kind"), derivation: str(e, "derivation"),
          formality: (e["formality"] as? NSNumber).map { min(1, max(0, $0.doubleValue)) })
      }
      chunks.append(
        SemanticChunk(
          id: "c\(ci)", span: span, alignment: alignment, surface: surface,
          reading: str(rc, "reading"), ruby: RubyBuilder.sliceRuby(ruby, span: span),
          textbookForm: textbook, spokenEvolution: evo, role: str(rc, "role"),
          meaning: str(rc, "meaning"), nuance: opt(rc, "nuance"), vocabIds: ids))
    }
    let grammar = objects(root, "grammar").enumerated().map { gi, g -> GrammarPoint in
      let surfaces = (g["chunkSurfaces"] as? [Any])?.compactMap { $0 as? String } ?? []
      var ids: [String] = []
      for s in surfaces {
        if let hit = chunks.first(where: {
          $0.surface == s || $0.surface.contains(s) || s.contains($0.surface)
        }),
          !ids.contains(hit.id)
        {
          ids.append(hit.id)
        }
      }
      return GrammarPoint(
        id: "g\(gi)", pattern: str(g, "pattern"), chunkIds: ids,
        explanation: str(g, "explanation"), jlpt: normJlpt(opt(g, "jlpt")))
    }
    return SentenceExplanation(
      id: id, sentence: sentence, ruby: ruby, translation: translation,
      literalTranslation: opt(root, "literalTranslation"),
      officialCnTranslation: req.officialCnTranslation.nilIfBlank,
      officialTranslationNote: opt(root, "officialTranslationNote"), chunks: chunks,
      vocab: vocab, grammar: grammar, register: RegisterTag.parse(opt(root, "register")),
      tone: opt(root, "tone"), speakerJp: req.speakerJp, speakerCn: req.speakerCn,
      model: model, promptVersion: kPromptVersion, createdAt: createdAt, fromCache: false)
  }

  /// Instant offline skeleton (sentence ruby only) shown while loading.
  public static func skeleton(_ req: ExplainRequest) -> SentenceExplanation {
    let ruby = RubyBuilder.overlayScriptRuby(
      sentence: req.sentence, ruby: RubyBuilder.plainRuns(req.sentence, offset: 0),
      script: req.scriptRuby)
    return SentenceExplanation(
      id: "skeleton", sentence: req.sentence, ruby: ruby, translation: "",
      literalTranslation: nil, officialCnTranslation: req.officialCnTranslation.nilIfBlank,
      officialTranslationNote: nil, chunks: [], vocab: [], grammar: [], register: nil,
      tone: nil, speakerJp: req.speakerJp, speakerCn: req.speakerCn, model: "skeleton",
      promptVersion: kPromptVersion, createdAt: 0, fromCache: false)
  }
}
