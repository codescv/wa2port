// Copyright 2026 Google LLC
//
// Japanese text helpers + deterministic furigana building (port of the
// Android `JapaneseText` / `RubyBuilder` subset used to re-hydrate offline
// AI-pack entries). All spans are UTF-16 offsets.

import Foundation

public enum JapaneseText {
  public static func isKanji(_ cp: UInt32) -> Bool {
    (0x4E00...0x9FFF).contains(cp) || (0x3400...0x4DBF).contains(cp)
      || (0x20000...0x2EBEF).contains(cp) || (0xF900...0xFAFF).contains(cp) || cp == 0x3005
      || cp == 0x3006 || cp == 0x30F6 || cp == 0x3007
  }
  public static func isHiragana(_ cp: UInt32) -> Bool { (0x3041...0x309F).contains(cp) }
  public static func isKatakana(_ cp: UInt32) -> Bool {
    (0x30A0...0x30FF).contains(cp) || (0x31F0...0x31FF).contains(cp)
      || (0xFF66...0xFF9F).contains(cp)
  }
  public static func isKana(_ cp: UInt32) -> Bool {
    cp != 0x30F6 && (isHiragana(cp) || isKatakana(cp))
  }
  public static func hasKanji(_ s: String) -> Bool {
    s.unicodeScalars.contains { isKanji($0.value) }
  }
  public static func isWhitespace(_ cp: UInt32) -> Bool {
    if cp == 0x3000 { return true }
    guard let sc = Unicode.Scalar(cp) else { return false }
    return sc.properties.isWhitespace
  }
  public static func isPunctuationOrSpace(_ cp: UInt32) -> Bool {
    if isWhitespace(cp) { return true }
    guard let sc = Unicode.Scalar(cp) else { return false }
    switch sc.properties.generalCategory {
    case .connectorPunctuation, .dashPunctuation, .openPunctuation, .closePunctuation,
      .initialPunctuation, .finalPunctuation, .otherPunctuation, .mathSymbol, .currencySymbol,
      .modifierSymbol, .otherSymbol:
      return true
    default:
      return false
    }
  }
  /// Full-width katakana (ァ–ヶ, ヽヾ) -> hiragana; other characters unchanged.
  public static func katakanaToHiragana(_ s: String) -> String {
    var out = String.UnicodeScalarView()
    for sc in s.unicodeScalars {
      let v = sc.value
      if (0x30A1...0x30F6).contains(v) || v == 0x30FD || v == 0x30FE,
        let h = Unicode.Scalar(v - 0x60)
      {
        out.append(h)
      } else {
        out.append(sc)
      }
    }
    return String(out)
  }
}

/// UTF-16 string slicing helpers.
extension String {
  public var utf16Count: Int { utf16.count }
  public func utf16Slice(_ start: Int, _ end: Int) -> String {
    let units = Array(utf16)
    let s = max(0, min(start, units.count))
    let e = max(s, min(end, units.count))
    return String(decoding: units[s..<e], as: UTF16.self)
  }
}

public enum RubyBuilder {
  struct Run {
    var text: String
    var start: Int
    var kanji: Bool
  }

  static func seg(_ base: String, _ start: Int, _ ruby: String? = nil) -> RubyToken {
    RubyToken(base: base, ruby: ruby, span: CharSpan(start, start + base.utf16Count))
  }

  /// Trim + katakana -> hiragana; nil when empty, equal to the base, or the
  /// base has no kanji.
  public static func cleanReading(_ ruby: String?, base: String) -> String? {
    guard let ruby, JapaneseText.hasKanji(base) else { return nil }
    let r = JapaneseText.katakanaToHiragana(ruby.trimmingCharacters(in: .whitespacesAndNewlines))
    if r.isEmpty || r == JapaneseText.katakanaToHiragana(base) { return nil }
    return r
  }

  static func runs(_ text: String) -> [Run] {
    var out: [Run] = []
    var runStart = 0
    var pos = 0
    var runKanji: Bool? = nil
    var current = String.UnicodeScalarView()
    for sc in text.unicodeScalars {
      let k = JapaneseText.isKanji(sc.value)
      if let rk = runKanji, rk != k {
        out.append(Run(text: String(current), start: runStart, kanji: rk))
        current = String.UnicodeScalarView()
        runStart = pos
      }
      runKanji = k
      current.append(sc)
      pos += sc.utf16.count
    }
    if let rk = runKanji, !current.isEmpty {
      out.append(Run(text: String(current), start: runStart, kanji: rk))
    }
    return out
  }

  /// Alternating kanji / non-kanji runs without readings, located at `offset`.
  public static func plainRuns(_ text: String, offset: Int) -> [RubyToken] {
    runs(text).map { seg($0.text, offset + $0.start) }
  }

  /// Deterministic furigana for a word given its reading (okurigana split):
  /// `放り出す` + `ほうりだす` -> 放(ほう) り 出(だ) す.
  public static func computeWordRuby(_ surface: String, reading: String, offset: Int = 0)
    -> [RubyToken]
  {
    if surface.isEmpty { return [] }
    if !JapaneseText.hasKanji(surface) { return plainRuns(surface, offset: offset) }
    let folded = JapaneseText.katakanaToHiragana(
      reading.trimmingCharacters(in: .whitespacesAndNewlines))
    let noWs = String(folded.unicodeScalars.filter { !JapaneseText.isWhitespace($0.value) })
    if noWs.isEmpty { return plainRuns(surface, offset: offset) }
    let parts = runs(surface)
    if let readings = alignRuns(parts, noWs) {
      var out: [RubyToken] = []
      var k = 0
      for p in parts {
        if p.kanji {
          out.append(seg(p.text, offset + p.start, cleanReading(readings[k], base: p.text)))
          k += 1
        } else {
          out.append(seg(p.text, offset + p.start))
        }
      }
      return out
    }
    return prefixSuffixFallback(surface, noWs, offset)
  }

  /// Matches non-kanji runs literally and captures the kanji-run readings.
  static func alignRuns(_ parts: [Run], _ reading: String) -> [String]? {
    var pattern = "^"
    for (idx, p) in parts.enumerated() {
      if p.kanji {
        pattern += "(.+?)"
        continue
      }
      let hasNonPunct = p.text.unicodeScalars.contains {
        !JapaneseText.isPunctuationOrSpace($0.value)
      }
      let isBoundary = idx == 0 || idx == parts.count - 1
      for sc in p.text.unicodeScalars {
        let ch = String(sc)
        if JapaneseText.isWhitespace(sc.value) { continue }
        if JapaneseText.isPunctuationOrSpace(sc.value) {
          let esc = NSRegularExpression.escapedPattern(for: ch)
          pattern += (hasNonPunct || isBoundary) ? "(?:\(esc))?" : esc
        } else {
          pattern += NSRegularExpression.escapedPattern(for: JapaneseText.katakanaToHiragana(ch))
        }
      }
    }
    pattern += "$"
    guard let re = try? NSRegularExpression(pattern: pattern) else { return nil }
    let ns = reading as NSString
    guard let m = re.firstMatch(in: reading, range: NSRange(location: 0, length: ns.length))
    else { return nil }
    var groups: [String] = []
    for g in 1..<m.numberOfRanges {
      let r = m.range(at: g)
      groups.append(r.location == NSNotFound ? "" : ns.substring(with: r))
    }
    return groups
  }

  static func prefixSuffixFallback(_ surface: String, _ reading: String, _ offset: Int)
    -> [RubyToken]
  {
    let s = surface.unicodeScalars.map { $0 }
    let r = reading.unicodeScalars.map { $0 }
    var sL = 0
    var sR = s.count
    var rL = 0
    var rR = r.count
    while sL < sR, JapaneseText.isPunctuationOrSpace(s[sL].value) {
      if rL < rR, r[rL] == s[sL] { rL += 1 }
      sL += 1
    }
    while sR > sL, JapaneseText.isPunctuationOrSpace(s[sR - 1].value) {
      if rR > rL, r[rR - 1] == s[sR - 1] { rR -= 1 }
      sR -= 1
    }
    func hira(_ x: Unicode.Scalar) -> String { JapaneseText.katakanaToHiragana(String(x)) }
    while sL < sR, rL < rR, !JapaneseText.isKanji(s[sL].value), JapaneseText.isKana(s[sL].value),
      hira(s[sL]) == String(r[rL])
    {
      sL += 1
      rL += 1
    }
    while sR > sL, rR > rL, !JapaneseText.isKanji(s[sR - 1].value),
      JapaneseText.isKana(s[sR - 1].value), hira(s[sR - 1]) == String(r[rR - 1])
    {
      sR -= 1
      rR -= 1
    }
    func str(_ a: ArraySlice<Unicode.Scalar>) -> String {
      var v = String.UnicodeScalarView()
      v.append(contentsOf: a)
      return String(v)
    }
    let prefix = str(s[0..<sL])
    let middle = str(s[sL..<sR])
    let suffix = str(s[sR..<s.count])
    let midReading = str(r[rL..<rR])
    guard !middle.isEmpty, let cleaned = cleanReading(midReading, base: middle) else {
      return plainRuns(surface, offset: offset)
    }
    var out: [RubyToken] = []
    if !prefix.isEmpty { out += plainRuns(prefix, offset: offset) }
    out.append(seg(middle, offset + prefix.utf16Count, cleaned))
    if !suffix.isEmpty {
      out += plainRuns(suffix, offset: offset + prefix.utf16Count + middle.utf16Count)
    }
    return out
  }

  /// Restricts sentence ruby to `span` (straddling tokens lose their reading).
  public static func sliceRuby(_ ruby: [RubyToken], span: CharSpan) -> [RubyToken] {
    var out: [RubyToken] = []
    for r in ruby {
      let s = r.span.start
      let e = r.span.end
      if e <= span.start || s >= span.end { continue }
      let cs = max(s, span.start)
      let ce = min(e, span.end)
      if cs == s && ce == e {
        out.append(r)
      } else {
        out += plainRuns(r.base.utf16Slice(cs - s, ce - s), offset: cs)
      }
    }
    return out
  }

  /// Overlays authoritative script furigana: each valid script span becomes
  /// exactly one token with the script reading.
  public static func overlayScriptRuby(
    sentence: String, ruby: [RubyToken], script: [ScriptRubySpan]
  ) -> [RubyToken] {
    let len = sentence.utf16Count
    var spans: [ScriptRubySpan] = []
    for sr in script.sorted(by: { $0.span.start < $1.span.start }) {
      let s = sr.span.start
      let e = sr.span.end
      if s < 0 || e > len || e <= s
        || sr.reading.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      {
        continue
      }
      if let last = spans.last, s < last.span.end { continue }
      spans.append(sr)
    }
    if spans.isEmpty { return ruby }
    var out: [RubyToken] = []
    var si = 0
    for token in ruby {
      let ts = token.span.start
      let te = token.span.end
      var pos = ts
      while pos < te {
        while si < spans.count, spans[si].span.end <= pos { si += 1 }
        guard si < spans.count, spans[si].span.start < te else {
          if pos == ts {
            out.append(token)
          } else {
            out += plainRuns(sentence.utf16Slice(pos, te), offset: pos)
          }
          pos = te
          continue
        }
        let sp = spans[si]
        if sp.span.start > pos {
          out += plainRuns(sentence.utf16Slice(pos, sp.span.start), offset: pos)
          pos = sp.span.start
        } else {
          if pos == sp.span.start {
            let base = sentence.utf16Slice(sp.span.start, sp.span.end)
            let reading = sp.reading.trimmingCharacters(in: .whitespacesAndNewlines)
            let keep =
              JapaneseText.katakanaToHiragana(reading) != JapaneseText.katakanaToHiragana(base)
            out.append(RubyToken(base: base, ruby: keep ? reading : nil, span: sp.span))
          }
          pos = min(te, sp.span.end)
        }
      }
    }
    return out
  }
}
