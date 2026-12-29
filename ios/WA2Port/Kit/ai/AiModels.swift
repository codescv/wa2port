// Copyright 2026 Google LLC
//
// Kotori-style AI Japanese learning breakdown models (parity with the
// Android `com.wa2port.core.ai.AiTypes`): sentence ruby, semantic chunks
// with 📘 textbook vs 🔥 spoken evolution, vocabulary and grammar cards,
// plus `SpanAlign` character-tap chunk lookup (`findChunkAtChar`).

import Foundation

/// UTF-16 span over the sentence (matches Java/Kotlin `String` indices).
public struct CharSpan: Codable, Hashable, Sendable {
  public var start: Int
  public var end: Int
  public init(_ start: Int, _ end: Int) {
    self.start = start
    self.end = end
  }
  public var isEmpty: Bool { end <= start }
  public var length: Int { max(0, end - start) }
  public func contains(_ index: Int) -> Bool { !isEmpty && index >= start && index < end }
}

public enum SpanAlignment: String, Codable, Sendable {
  case exact = "EXACT"
  case fuzzy = "FUZZY"
  case unaligned = "UNALIGNED"
}

/// One furigana token: `base` (with optional `ruby` reading) at `span`.
public struct RubyToken: Codable, Hashable, Sendable {
  public var base: String
  public var ruby: String?
  public var span: CharSpan
  public init(base: String, ruby: String? = nil, span: CharSpan) {
    self.base = base
    self.ruby = ruby
    self.span = span
  }
}

/// 🔥 How a colloquial surface evolved from its textbook form.
public struct SpokenEvolution: Codable, Hashable, Sendable {
  public var kind: String
  public var derivation: String
  /// 0 = very casual … 1 = very formal.
  public var formality: Double?
  public init(kind: String, derivation: String, formality: Double? = nil) {
    self.kind = kind
    self.derivation = derivation
    self.formality = formality
  }
  /// 5-pill formality bar level (1…5), or 0 when unknown.
  public var formalityLevel: Int {
    guard let f = formality else { return 0 }
    return min(5, max(1, Int((f * 5).rounded(.down)) + 1))
  }
}

public struct SemanticChunk: Codable, Hashable, Identifiable, Sendable {
  public var id: String
  public var span: CharSpan
  public var alignment: SpanAlignment
  public var surface: String
  public var reading: String
  public var ruby: [RubyToken]
  /// 📘 textbook / dictionary form.
  public var textbookForm: String
  public var spokenEvolution: SpokenEvolution?
  public var role: String
  public var meaning: String
  public var nuance: String?
  public var vocabIds: [String]
  public var isEvolved: Bool { spokenEvolution != nil }

  public init(
    id: String, span: CharSpan, alignment: SpanAlignment = .exact, surface: String,
    reading: String = "", ruby: [RubyToken] = [], textbookForm: String = "",
    spokenEvolution: SpokenEvolution? = nil, role: String = "", meaning: String = "",
    nuance: String? = nil, vocabIds: [String] = []
  ) {
    self.id = id
    self.span = span
    self.alignment = alignment
    self.surface = surface
    self.reading = reading
    self.ruby = ruby
    self.textbookForm = textbookForm.isEmpty ? surface : textbookForm
    self.spokenEvolution = spokenEvolution
    self.role = role
    self.meaning = meaning
    self.nuance = nuance
    self.vocabIds = vocabIds
  }
}

public struct VocabEntry: Codable, Hashable, Identifiable, Sendable {
  public var id: String
  public var span: CharSpan
  public var alignment: SpanAlignment
  public var surface: String
  public var lemma: String
  public var lemmaReading: String
  public var lemmaRuby: [RubyToken]
  public var partOfSpeech: String
  public var meaning: String
  public var conjugation: String?
  public var jlpt: String?
  public var pitchAccent: Int?
  public var notes: String?

  public init(
    id: String, span: CharSpan, alignment: SpanAlignment = .exact, surface: String,
    lemma: String, lemmaReading: String, lemmaRuby: [RubyToken] = [], partOfSpeech: String,
    meaning: String, conjugation: String? = nil, jlpt: String? = nil, pitchAccent: Int? = nil,
    notes: String? = nil
  ) {
    self.id = id
    self.span = span
    self.alignment = alignment
    self.surface = surface
    self.lemma = lemma
    self.lemmaReading = lemmaReading
    self.lemmaRuby = lemmaRuby
    self.partOfSpeech = partOfSpeech
    self.meaning = meaning
    self.conjugation = conjugation
    self.jlpt = jlpt
    self.pitchAccent = pitchAccent
    self.notes = notes
  }
}

public struct GrammarPoint: Codable, Hashable, Identifiable, Sendable {
  public var id: String
  public var pattern: String
  public var chunkIds: [String]
  public var explanation: String
  public var jlpt: String?

  public init(
    id: String, pattern: String, chunkIds: [String] = [], explanation: String,
    jlpt: String? = nil
  ) {
    self.id = id
    self.pattern = pattern
    self.chunkIds = chunkIds
    self.explanation = explanation
    self.jlpt = jlpt
  }
}

public enum RegisterTag: String, Codable, CaseIterable, Sendable {
  case polite, plain, casual, rough, honorific, humble, dialect, literary

  public var labelCn: String {
    switch self {
    case .polite: return L10n.tr(.regPolite)
    case .plain: return L10n.tr(.regPlain)
    case .casual: return L10n.tr(.regCasual)
    case .rough: return L10n.tr(.regRough)
    case .honorific: return L10n.tr(.regHonorific)
    case .humble: return L10n.tr(.regHumble)
    case .dialect: return L10n.tr(.regDialect)
    case .literary: return L10n.tr(.regLiterary)
    }
  }

  public static func parse(_ s: String?) -> RegisterTag? {
    guard let k = s?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !k.isEmpty
    else { return nil }
    return RegisterTag(rawValue: k)
  }
}

/// A full Kotori-style breakdown of one Japanese line.
public struct SentenceExplanation: Codable, Hashable, Identifiable, Sendable {
  public var id: String
  public var sentence: String
  public var ruby: [RubyToken]
  public var translation: String
  public var literalTranslation: String?
  public var officialCnTranslation: String?
  public var officialTranslationNote: String?
  public var chunks: [SemanticChunk]
  public var vocab: [VocabEntry]
  public var grammar: [GrammarPoint]
  public var register: RegisterTag?
  public var tone: String?
  public var speakerJp: String?
  public var speakerCn: String?
  public var model: String
  public var promptVersion: String
  public var createdAt: Int64
  public var fromCache: Bool

  public static let offlineModelPrefix = "offline-pack:"
  public var isFromOfflinePack: Bool { model.hasPrefix(Self.offlineModelPrefix) }

  public init(
    id: String, sentence: String, ruby: [RubyToken], translation: String,
    literalTranslation: String? = nil, officialCnTranslation: String? = nil,
    officialTranslationNote: String? = nil, chunks: [SemanticChunk], vocab: [VocabEntry],
    grammar: [GrammarPoint], register: RegisterTag? = nil, tone: String? = nil,
    speakerJp: String? = nil, speakerCn: String? = nil, model: String, promptVersion: String,
    createdAt: Int64, fromCache: Bool
  ) {
    self.id = id
    self.sentence = sentence
    self.ruby = ruby
    self.translation = translation
    self.literalTranslation = literalTranslation
    self.officialCnTranslation = officialCnTranslation
    self.officialTranslationNote = officialTranslationNote
    self.chunks = chunks
    self.vocab = vocab
    self.grammar = grammar
    self.register = register
    self.tone = tone
    self.speakerJp = speakerJp
    self.speakerCn = speakerCn
    self.model = model
    self.promptVersion = promptVersion
    self.createdAt = createdAt
    self.fromCache = fromCache
  }
}

/// Script-provided furigana (`<R本気|マジ>` gikun readings), authoritative.
public struct ScriptRubySpan: Codable, Hashable, Sendable {
  public var span: CharSpan
  public var reading: String
  public init(span: CharSpan, reading: String) {
    self.span = span
    self.reading = reading
  }
}

/// Tutor persona for follow-up Q&A (冬马和纱 / 小木曾雪菜 / 自定义).
public struct AiPersona: Codable, Hashable, Identifiable, Sendable {
  public var id: String
  public var name: String
  public var soul: String

  public init(id: String, name: String, soul: String) {
    self.id = id
    self.name = name
    self.soul = soul
  }

  public static let accuracyClause = "无论何种人设，日语语法与词汇解释必须准确；用简体中文回答；日文原文逐字引用。"
  public static let kazusa = AiPersona(
    id: "kazusa", name: "冬马和纱（Kazusa）",
    soul: "你是冬马和纱：嘴上不饶人、略带傲娇，但讲解细致可靠；偶尔吐槽，但会把语法讲透。")
  public static let setsuna = AiPersona(
    id: "setsuna", name: "小木曾雪菜（Setsuna）",
    soul: "你是小木曾雪菜：温柔开朗、耐心鼓励，用亲切的语气一步步讲解日语。")
  public static let customDefault = AiPersona(
    id: "custom", name: "小鳥",
    soul: "你是一位耐心、专业的日语老师，擅长用中文讲解视觉小说里的口语表达。")
  public static let presets: [AiPersona] = [kazusa, setsuna, customDefault]

  public var shortName: String {
    if let r = name.firstIndex(where: { $0 == "（" || $0 == "(" }) { return String(name[..<r]) }
    return name
  }

  public var localizedShortName: String {
    switch id {
    case Self.kazusa.id: return L10n.tr(.personaKazusa)
    case Self.setsuna.id: return L10n.tr(.personaSetsuna)
    default: return shortName
    }
  }
}

/// Everything needed to explain one line.
public struct ExplainRequest: Hashable, Sendable {
  public var sentence: String
  public var contextBefore: [String]
  public var speakerJp: String?
  public var speakerCn: String?
  public var officialCnTranslation: String?
  public var sceneHint: String?
  public var scene: String?
  public var token: Int?
  public var scriptRuby: [ScriptRubySpan]
  public var voiceFile: String?
  public var focusCharIndex: Int?

  public init(
    sentence: String, contextBefore: [String] = [], speakerJp: String? = nil,
    speakerCn: String? = nil, officialCnTranslation: String? = nil, sceneHint: String? = nil,
    scene: String? = nil, token: Int? = nil, scriptRuby: [ScriptRubySpan] = [],
    voiceFile: String? = nil, focusCharIndex: Int? = nil
  ) {
    self.sentence = sentence
    self.contextBefore = contextBefore
    self.speakerJp = speakerJp
    self.speakerCn = speakerCn
    self.officialCnTranslation = officialCnTranslation
    self.sceneHint = sceneHint
    self.scene = scene
    self.token = token
    self.scriptRuby = scriptRuby
    self.voiceFile = voiceFile
    self.focusCharIndex = focusCharIndex
  }
}

public struct FollowUpMessage: Codable, Hashable, Identifiable, Sendable {
  public var id: String
  public var role: String  // "user" | "model"
  public var text: String
  public var createdAt: Int64

  public init(id: String, role: String, text: String, createdAt: Int64) {
    self.id = id
    self.role = role
    self.text = text
    self.createdAt = createdAt
  }
}

public enum AiErrorCode: String, Codable, Sendable {
  case notConfigured, auth, quota, timeout, network, invalidArgument, notFound, safety,
    invalidResponse, cancelled
}

public struct AiError: Error, LocalizedError, Sendable {
  public var code: AiErrorCode
  public var message: String
  public var httpStatus: Int?
  public init(_ code: AiErrorCode, _ message: String, httpStatus: Int? = nil) {
    self.code = code
    self.message = message
    self.httpStatus = httpStatus
  }
  public var errorDescription: String? { message }
}

public let kPartsOfSpeech: [String] = [
  "noun", "pronoun", "verb", "i-adjective", "na-adjective", "adverb", "particle",
  "auxiliary", "conjunction", "interjection", "prefix", "suffix", "counter", "expression",
  "onomatopoeia", "proper-noun", "other",
]
public let kJlptLevels: [String] = ["N5", "N4", "N3", "N2", "N1"]

public func partOfSpeechLabel(_ pos: String) -> String {
  switch pos.lowercased() {
  case "noun": return L10n.tr(.posNoun)
  case "pronoun": return L10n.tr(.posPronoun)
  case "verb": return L10n.tr(.posVerb)
  case "i-adjective": return L10n.tr(.posIAdj)
  case "na-adjective": return L10n.tr(.posNaAdj)
  case "adverb": return L10n.tr(.posAdverb)
  case "particle": return L10n.tr(.posParticle)
  case "auxiliary": return L10n.tr(.posAuxiliary)
  case "conjunction": return L10n.tr(.posConjunction)
  case "interjection": return L10n.tr(.posInterjection)
  case "prefix": return L10n.tr(.posPrefix)
  case "suffix": return L10n.tr(.posSuffix)
  case "counter": return L10n.tr(.posCounter)
  case "expression": return L10n.tr(.posExpression)
  case "onomatopoeia": return L10n.tr(.posOnomatopoeia)
  case "proper-noun": return L10n.tr(.posProperNoun)
  default: return pos
  }
}

// MARK: - SpanAlign Character-Offset Lookup

extension SpanAlign {
  /// Finds the semantic chunk covering `charIndex` (UTF-16 offset in `sentence`).
  ///
  /// Matches Android `SpanAlign.findChunkAtChar`:
  /// - If `charIndex` falls inside a non-empty chunk span, returns that chunk.
  /// - If `charIndex` lands in a gap (punctuation / whitespace / uncovered text), returns the
  ///   nearest chunk to the right (`span.start > charIndex`), else the last chunk to the left.
  /// - If chunks carry empty spans and `sentence` is non-empty, aligns `surface` strings onto
  ///   `sentence` first as a fallback.
  public static func findChunkAtChar(
    chunks: [SemanticChunk], charIndex: Int, sentence: String = ""
  ) -> SemanticChunk? {
    guard !chunks.isEmpty else { return nil }
    var resolved: [(chunk: SemanticChunk, span: CharSpan)] = chunks.compactMap { c in
      c.span.isEmpty ? nil : (c, c.span)
    }
    if resolved.isEmpty, !sentence.isEmpty {
      let aligned = align(sentence, chunks.map(\.surface))
      for (idx, c) in chunks.enumerated() where idx < aligned.spans.count {
        let sp = aligned.spans[idx]
        if !sp.isEmpty { resolved.append((c, sp)) }
      }
    }
    let sorted = resolved.sorted { $0.span.start < $1.span.start }
    guard !sorted.isEmpty else { return nil }
    if let exact = sorted.first(where: { $0.span.contains(charIndex) }) {
      return exact.chunk
    }
    if let right = sorted.first(where: { $0.span.start > charIndex }) {
      return right.chunk
    }
    return sorted.last?.chunk
  }

  /// Unlabeled convenience overload matching Kotlin `SpanAlign.findChunkAtChar(chunks, charIndex)`.
  public static func findChunkAtChar(_ chunks: [SemanticChunk], _ charIndex: Int) -> SemanticChunk?
  {
    findChunkAtChar(chunks: chunks, charIndex: charIndex, sentence: "")
  }

  /// Vocab entry whose span contains `charIndex`.
  public static func findVocabAtChar(vocab: [VocabEntry], charIndex: Int) -> VocabEntry? {
    vocab.first { $0.span.contains(charIndex) }
  }

  /// Vocabulary entries belonging to `chunk`.
  public static func findVocabForChunk(_ chunk: SemanticChunk, vocab: [VocabEntry]) -> [VocabEntry]
  {
    if !chunk.vocabIds.isEmpty {
      let byId = Dictionary(uniqueKeysWithValues: vocab.map { ($0.id, $0) })
      return chunk.vocabIds.compactMap { byId[$0] }
    }
    guard !chunk.span.isEmpty else { return [] }
    return vocab.filter {
      !$0.span.isEmpty && $0.span.start >= chunk.span.start && $0.span.end <= chunk.span.end
    }
  }

  /// Grammar points referencing `chunk`.
  public static func grammarForChunk(_ chunk: SemanticChunk, grammar: [GrammarPoint])
    -> [GrammarPoint]
  {
    grammar.filter { $0.chunkIds.contains(chunk.id) }
  }
}

// MARK: - Built-in Sample Breakdown (示例预览)

public enum AiSampleExplanation {
  public static let sentence = "「……あ、雪だね。今年の冬も、きっと寒くなるね」"
  public static let speakerJp = "雪菜"
  public static let speakerCn = "雪菜"
  public static let officialCn = "「……啊，下雪了呢。今年的冬天，好像也会很冷吧。」"
  public static let model = "sample"

  private static let rawJSON = """
    {
      "translation": "……啊，下雪了呢。今年冬天，也一定会很冷吧。",
      "literalTranslation": "……啊，是雪呢。今年的冬天也，一定，会变冷呢。",
      "officialTranslationNote": "官方汉化把「きっと」（一定、肯定）译成了「好像」，语气变弱了；原文是雪菜很笃定的预感。",
      "register": "casual",
      "tone": "轻声的自言自语，带一点感慨",
      "ruby": [
        {"base": "「……あ、"},
        {"base": "雪", "ruby": "ゆき"},
        {"base": "だね。"},
        {"base": "今年", "ruby": "ことし"},
        {"base": "の"},
        {"base": "冬", "ruby": "ふゆ"},
        {"base": "も、きっと"},
        {"base": "寒", "ruby": "さむ"},
        {"base": "くなるね」"}
      ],
      "chunks": [
        {
          "surface": "あ",
          "reading": "あ",
          "textbookForm": "あ",
          "role": "感叹词",
          "meaning": "啊（突然注意到什么）",
          "nuance": "前面的「……」表示停顿、出神",
          "vocab": [{"surface": "あ", "lemma": "あ", "lemmaReading": "あ", "partOfSpeech": "interjection", "meaning": "啊", "jlpt": "N5"}]
        },
        {
          "surface": "雪だね",
          "reading": "ゆきだね",
          "textbookForm": "雪ですね",
          "spokenEvolution": {"kind": "常体", "derivation": "雪ですね → 雪だね（です → だ）", "formality": 0.4},
          "role": "谓语（名词 + 断定 + 终助词）",
          "meaning": "是雪呢",
          "nuance": "「だね」是熟人之间的随意口吻",
          "vocab": [
            {"surface": "雪", "lemma": "雪", "lemmaReading": "ゆき", "partOfSpeech": "noun", "meaning": "雪", "jlpt": "N5", "pitchAccent": 2},
            {"surface": "だ", "lemma": "だ", "lemmaReading": "だ", "partOfSpeech": "auxiliary", "meaning": "断定助动词（です的常体）", "jlpt": "N5"},
            {"surface": "ね", "lemma": "ね", "lemmaReading": "ね", "partOfSpeech": "particle", "meaning": "终助词：寻求共鸣", "jlpt": "N5"}
          ]
        },
        {
          "surface": "今年の冬も",
          "reading": "ことしのふゆも",
          "textbookForm": "今年の冬も",
          "role": "主题（名词短语 + も）",
          "meaning": "今年的冬天也",
          "vocab": [
            {"surface": "今年", "lemma": "今年", "lemmaReading": "ことし", "partOfSpeech": "noun", "meaning": "今年", "jlpt": "N5", "pitchAccent": 0},
            {"surface": "冬", "lemma": "冬", "lemmaReading": "ふゆ", "partOfSpeech": "noun", "meaning": "冬天", "jlpt": "N5", "pitchAccent": 2},
            {"surface": "も", "lemma": "も", "lemmaReading": "も", "partOfSpeech": "particle", "meaning": "也", "jlpt": "N5"}
          ]
        },
        {
          "surface": "きっと",
          "reading": "きっと",
          "textbookForm": "きっと",
          "role": "副词（推测）",
          "meaning": "一定、肯定",
          "nuance": "说话人很有把握的推测",
          "vocab": [{"surface": "きっと", "lemma": "きっと", "lemmaReading": "きっと", "partOfSpeech": "adverb", "meaning": "一定", "jlpt": "N4", "pitchAccent": 0}]
        },
        {
          "surface": "寒くなるね",
          "reading": "さむくなるね",
          "textbookForm": "寒くなりますね",
          "spokenEvolution": {"kind": "常体", "derivation": "寒くなりますね → 寒くなるね（ます形 → 辞书形）", "formality": 0.4},
          "role": "谓语（い形容词连用形 + なる + ね）",
          "meaning": "会变冷呢",
          "vocab": [
            {"surface": "寒く", "lemma": "寒い", "lemmaReading": "さむい", "partOfSpeech": "i-adjective", "meaning": "冷的", "conjugation": "寒い → 寒く + なる", "jlpt": "N5", "pitchAccent": 2},
            {"surface": "なる", "lemma": "なる", "lemmaReading": "なる", "partOfSpeech": "verb", "meaning": "变成", "jlpt": "N5", "pitchAccent": 1},
            {"surface": "ね", "lemma": "ね", "lemmaReading": "ね", "partOfSpeech": "particle", "meaning": "终助词：寻求共鸣", "jlpt": "N5"}
          ]
        }
      ],
      "grammar": [
        {"pattern": "〜くなる", "chunkSurfaces": ["寒くなるね"], "explanation": "い形容词去「い」加「く」再接「なる」，表示状态变化：变得……", "jlpt": "N5"},
        {"pattern": "終助詞「ね」", "chunkSurfaces": ["雪だね", "寒くなるね"], "explanation": "句末的「ね」向对方寻求共鸣或确认，语气柔和。", "jlpt": "N5"}
      ]
    }
    """

  public static func request(focusCharIndex: Int? = nil) -> ExplainRequest {
    ExplainRequest(
      sentence: sentence,
      contextBefore: ["春希: ……寒いな", "雪菜: うん"],
      speakerJp: speakerJp,
      speakerCn: speakerCn,
      officialCnTranslation: officialCn,
      sceneHint: L10n.tr(.aiSampleSceneHint),
      focusCharIndex: focusCharIndex
    )
  }

  public static func build(createdAt: Int64 = 0) -> SentenceExplanation {
    let req = request()
    let id = ExplainCacheKey.key(req, model: model)
    return
      (try? ExplainJSONParser.parse(
        rawJSON, request: req, id: id, model: model, createdAt: createdAt))
      ?? ExplainJSONParser.skeleton(req)
  }
}
