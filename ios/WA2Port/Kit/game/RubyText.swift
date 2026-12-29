// Copyright 2026 Google LLC
//
// CoreText text view with furigana (CTRubyAnnotation over `WA2Line.jpSegments`)
// and a layout-stable typewriter: hidden glyphs are drawn transparent so the
// line wrapping never moves while the text reveals.

import CoreText
import SwiftUI
import UIKit

public enum TextLangKind {
  case jp
  case cn
}

/// One contiguous Japanese text run with optional furigana reading.
public struct RubyRun: Equatable, Sendable {
  public let text: String
  public let ruby: String?
  /// True when `ruby` comes from `wa2_furigana.bin` / offline AI pack (subject to `FuriganaMode`);
  /// false when `ruby` comes from author script `<R base|reading>` (always visible).
  public let isAuto: Bool
  /// UTF-16 start offset in `jpSentence` (newlines omitted) for auto-ruby spans; nil otherwise.
  public let spanStart: Int?

  public init(text: String, ruby: String? = nil, isAuto: Bool = false, spanStart: Int? = nil) {
    self.text = text
    self.ruby = ruby
    self.isAuto = isAuto
    self.spanStart = spanStart
  }
}

/// Overlays clean-room auto-furigana spans (indexed in UTF-16 over `jpSentence`, where `\n` is
/// omitted) onto `WA2Line.jpSegments` (which keep `\n` and author script `<R base|reading>`).
/// Author script ruby ALWAYS takes precedence and stays visible in `.all`, `.tap`, and `.off`.
public enum FuriganaOverlay {
  /// Builds `[RubyRun]` for display and CoreText ruby rendering.
  public static func build(
    segments: [WA2TextSegment],
    fallback: String,
    autoSpans: [WA2ScriptRuby],
    mode: FuriganaMode
  ) -> [RubyRun] {
    let rawSegs: [(text: String, ruby: String?)] =
      segments.isEmpty ? [(fallback, nil)] : segments.map { ($0.text, $0.ruby) }

    if mode == .off || autoSpans.isEmpty {
      return rawSegs.compactMap { seg -> RubyRun? in
        guard !seg.text.isEmpty else { return nil }
        let r = seg.ruby?.isEmpty == false ? seg.ruby : nil
        return RubyRun(text: seg.text, ruby: r, isAuto: false, spanStart: nil)
      }
    }

    // Sanitize & sort non-overlapping auto spans.
    struct CleanSpan {
      let start: Int
      let end: Int
      let reading: String
    }
    var spans: [CleanSpan] = []
    spans.reserveCapacity(autoSpans.count)
    for sp in autoSpans.sorted(by: { $0.start < $1.start }) {
      let reading = sp.reading.trimmingCharacters(in: .whitespacesAndNewlines)
      guard sp.start >= 0, sp.end > sp.start, !reading.isEmpty else { continue }
      if let last = spans.last, sp.start < last.end { continue }
      spans.append(CleanSpan(start: sp.start, end: sp.end, reading: reading))
    }

    var out: [RubyRun] = []
    func appendPlain(_ s: String) {
      guard !s.isEmpty else { return }
      if let last = out.last, last.ruby == nil, !last.isAuto, last.spanStart == nil {
        out[out.count - 1] = RubyRun(text: last.text + s, ruby: nil, isAuto: false, spanStart: nil)
      } else {
        out.append(RubyRun(text: s, ruby: nil, isAuto: false, spanStart: nil))
      }
    }

    var sentencePos = 0
    var spanIdx = 0

    for seg in rawSegs {
      guard !seg.text.isEmpty else { continue }
      if let scriptRuby = seg.ruby, !scriptRuby.isEmpty {
        out.append(RubyRun(text: seg.text, ruby: scriptRuby, isAuto: false, spanStart: nil))
        sentencePos += nonNewlineUtf16Count(seg.text)
        continue
      }

      // Split plain segment on `\n` so we never attach ruby across a line break and only advance
      // `sentencePos` on non-newline UTF-16 code units.
      var idx = seg.text.startIndex
      while idx < seg.text.endIndex {
        if seg.text[idx] == "\n" {
          let nlStart = idx
          while idx < seg.text.endIndex && seg.text[idx] == "\n" {
            idx = seg.text.index(after: idx)
          }
          appendPlain(String(seg.text[nlStart..<idx]))
          continue
        }
        let chunkStartIdx = idx
        while idx < seg.text.endIndex && seg.text[idx] != "\n" {
          idx = seg.text.index(after: idx)
        }
        let chunk = String(seg.text[chunkStartIdx..<idx])
        let chunkUtf16Len = chunk.utf16.count
        let chunkStart = sentencePos
        let chunkEnd = sentencePos + chunkUtf16Len
        sentencePos = chunkEnd

        while spanIdx < spans.count && spans[spanIdx].end <= chunkStart {
          spanIdx += 1
        }

        var localPos = 0
        while spanIdx < spans.count && spans[spanIdx].start < chunkEnd {
          let sp = spans[spanIdx]
          if sp.start < chunkStart + localPos || sp.end > chunkEnd {
            // Span straddles a script-ruby boundary or a newline; skip safely.
            if sp.end <= chunkEnd {
              spanIdx += 1
            } else {
              break
            }
            continue
          }
          let relStart = sp.start - chunkStart
          let relEnd = sp.end - chunkStart
          if let sIdx = validScalarIndex(in: chunk, utf16Offset: relStart),
            let eIdx = validScalarIndex(in: chunk, utf16Offset: relEnd),
            sIdx < eIdx
          {
            if relStart > localPos,
              let pIdx = validScalarIndex(in: chunk, utf16Offset: localPos),
              pIdx < sIdx
            {
              appendPlain(String(chunk[pIdx..<sIdx]))
            }
            out.append(
              RubyRun(
                text: String(chunk[sIdx..<eIdx]), ruby: sp.reading, isAuto: true,
                spanStart: sp.start))
            localPos = relEnd
          }
          spanIdx += 1
        }

        if localPos < chunkUtf16Len,
          let tailIdx = validScalarIndex(in: chunk, utf16Offset: localPos)
        {
          appendPlain(String(chunk[tailIdx...]))
        }
      }
    }
    return out
  }

  /// Maps a Swift `Character` index in display text (which may contain `\n`) to a UTF-16 offset in
  /// `jpSentence` (which omits `\n`). Returns `nil` if out of bounds or pointing at `\n`.
  public static func sentenceUtf16Offset(displayText: String, charIndex: Int) -> Int? {
    guard charIndex >= 0, charIndex < displayText.count else { return nil }
    let target = displayText.index(displayText.startIndex, offsetBy: charIndex)
    if displayText[target] == "\n" { return nil }
    var u16 = 0
    var i = displayText.startIndex
    while i < target {
      let ch = displayText[i]
      if ch != "\n" {
        u16 += ch.utf16.count
      }
      i = displayText.index(after: i)
    }
    return u16
  }

  /// Returns the UTF-16 `spanStart` of an active auto-ruby span covering `sentenceUtf16Offset`
  /// (excluding spans shadowed by script ruby or straddling newlines), or `nil` if none.
  public static func autoSpanStart(
    atSentenceUtf16 offset: Int,
    segments: [WA2TextSegment],
    fallback: String,
    autoSpans: [WA2ScriptRuby]
  ) -> Int? {
    guard offset >= 0, !autoSpans.isEmpty else { return nil }
    let runs = build(segments: segments, fallback: fallback, autoSpans: autoSpans, mode: .tap)
    for run in runs where run.isAuto {
      if let s = run.spanStart {
        let e = s + run.text.utf16.count
        if offset >= s && offset < e {
          return s
        }
      }
    }
    return nil
  }

  private static func nonNewlineUtf16Count(_ s: String) -> Int {
    var count = 0
    for u in s.utf16 where u != 0x000A {
      count += 1
    }
    return count
  }

  private static func validScalarIndex(in s: String, utf16Offset: Int) -> String.Index? {
    guard utf16Offset >= 0, utf16Offset <= s.utf16.count else { return nil }
    let u16Idx = s.utf16.index(s.utf16.startIndex, offsetBy: utf16Offset)
    return u16Idx.samePosition(in: s.unicodeScalars)
  }
}

public enum RichTextBuilder {
  /// Completed (fully revealed) lines, so backlog / novel pages / reading decks
  /// re-render while scrolling without rebuilding attributed strings.
  /// `NSCache` is thread-safe.
  static let completedCache: NSCache<NSString, NSAttributedString> = {
    let c = NSCache<NSString, NSAttributedString>()
    c.countLimit = 256
    return c
  }()
  private static let fontCache = NSCache<NSString, UIFont>()

  static func font(_ kind: TextLangKind, size: CGFloat, bold: Bool = false) -> UIFont {
    let key = "\(kind == .jp ? "jp" : "cn")|\(size)|\(bold)" as NSString
    if let f = fontCache.object(forKey: key) { return f }
    let f: UIFont
    switch kind {
    case .jp:
      f =
        UIFont(name: bold ? "HiraMinProN-W6" : "HiraMinProN-W6", size: size)
        ?? UIFont.systemFont(ofSize: size, weight: .medium)
    case .cn:
      f =
        UIFont(name: bold ? "PingFangSC-Semibold" : "PingFangSC-Regular", size: size)
        ?? UIFont.systemFont(ofSize: size, weight: .regular)
    }
    fontCache.setObject(f, forKey: key)
    return f
  }

  static func paragraph(
    size: CGFloat, pitch: CGFloat, alignment: NSTextAlignment = .natural
  ) -> NSParagraphStyle {
    let p = NSMutableParagraphStyle()
    p.minimumLineHeight = size * pitch
    p.lineBreakMode = .byWordWrapping
    p.alignment = alignment
    return p
  }

  /// Stable cache-key fragment for a color (RGBA, or description for
  /// non-RGB-convertible colors).
  static func colorKey(_ color: UIColor) -> String {
    var r: CGFloat = 0
    var g: CGFloat = 0
    var b: CGFloat = 0
    var a: CGFloat = 0
    if color.getRed(&r, green: &g, blue: &b, alpha: &a) {
      return String(format: "%.4f,%.4f,%.4f,%.4f", r, g, b, a)
    }
    return color.description
  }

  /// Attributed JP text with ruby; first [visible] characters opaque.
  public static func japanese(
    segments: [WA2TextSegment], fallback: String, size: CGFloat, visible: Int = .max,
    color: UIColor = .white, ruby: Bool = true, pitch: CGFloat = 1.62
  ) -> NSAttributedString {
    let segs: [(String, String?)] =
      segments.isEmpty ? [(fallback, nil)] : segments.map { ($0.text, $0.ruby) }
    return japanese(
      pairs: segs, size: size, visible: visible, color: color, ruby: ruby, pitch: pitch)
  }

  /// Attributed JP text from `(base, ruby)` pairs. Each segment becomes ONE
  /// attribute run (two only for the single segment straddling the
  /// typewriter cursor), and fully revealed lines are served from
  /// `completedCache`. Hidden glyphs keep their (transparent) ruby so the line
  /// layout never moves during the reveal.
  public static func japanese(
    pairs segs: [(String, String?)], size: CGFloat, visible: Int = .max,
    color: UIColor = .white, ruby: Bool = true, pitch: CGFloat = 1.62
  ) -> NSAttributedString {
    var total = 0
    for (text, _) in segs { total += text.count }
    let complete = visible >= total
    var cacheKey: NSString? = nil
    if complete {
      var k = "jp|\(size)|\(pitch)|\(ruby)|\(colorKey(color))|"
      for (text, reading) in segs {
        k += text
        k += "\u{1}"
        k += reading ?? ""
        k += "\u{2}"
      }
      let key = k as NSString
      if let hit = completedCache.object(forKey: key) { return hit }
      cacheKey = key
    }

    let out = NSMutableAttributedString()
    let font = font(.jp, size: size)
    var visibleAttrs: [NSAttributedString.Key: Any] = [
      .font: font,
      .paragraphStyle: paragraph(size: size, pitch: pitch),
      NSAttributedString.Key(kCTLanguageAttributeName as String): "ja",
    ]
    var hiddenAttrs = visibleAttrs
    visibleAttrs[.foregroundColor] = color
    hiddenAttrs[.foregroundColor] = UIColor.clear
    let rubyKey = NSAttributedString.Key(kCTRubyAnnotationAttributeName as String)

    var shown = 0
    for (text, reading) in segs {
      let segLen = text.count
      if segLen == 0 { continue }
      let start = out.length
      if visible >= shown + segLen {
        out.append(NSAttributedString(string: text, attributes: visibleAttrs))
      } else if visible <= shown {
        out.append(NSAttributedString(string: text, attributes: hiddenAttrs))
      } else {
        let visibleCount = visible - shown
        let cut = text.index(text.startIndex, offsetBy: visibleCount)
        out.append(NSAttributedString(string: String(text[..<cut]), attributes: visibleAttrs))
        out.append(NSAttributedString(string: String(text[cut...]), attributes: hiddenAttrs))
      }
      shown += segLen
      if ruby, let reading, !reading.isEmpty, out.length > start {
        let fullyShown = shown <= visible
        let rubyAttrs: [CFString: Any] = [
          kCTRubyAnnotationSizeFactorAttributeName: 0.5,
          kCTForegroundColorAttributeName: (fullyShown ? color : UIColor.clear).cgColor,
        ]
        let ann = CTRubyAnnotationCreateWithAttributes(
          .auto, .auto, .before, reading as CFString, rubyAttrs as CFDictionary)
        out.addAttribute(
          rubyKey, value: ann, range: NSRange(location: start, length: out.length - start))
      }
    }
    if let cacheKey {
      let done = NSAttributedString(attributedString: out)
      completedCache.setObject(done, forKey: cacheKey)
      return done
    }
    return out
  }

  /// Attributed JP text with script + auto furigana overlaid according to `mode` and
  /// `revealedRubyStarts` (zero layout shift in `.tap` mode).
  public static func japanese(
    segments: [WA2TextSegment],
    fallback: String,
    autoSpans: [WA2ScriptRuby],
    size: CGFloat,
    visible: Int = .max,
    color: UIColor = .white,
    mode: FuriganaMode = .all,
    revealedRubyStarts: Set<Int> = [],
    pitch: CGFloat = 1.62,
    alignment: NSTextAlignment = .natural
  ) -> NSAttributedString {
    let runs = FuriganaOverlay.build(
      segments: segments, fallback: fallback, autoSpans: autoSpans, mode: mode)
    return japanese(
      runs: runs, size: size, visible: visible, color: color, mode: mode,
      revealedRubyStarts: revealedRubyStarts, pitch: pitch, alignment: alignment)
  }

  /// Attributed JP text from `[RubyRun]`. In `.tap` mode, unrevealed auto-ruby runs still emit a
  /// transparent `CTRubyAnnotation` so CoreText reserves identical height and width (zero layout
  /// shift on reveal). Fully revealed lines are served from `completedCache`.
  public static func japanese(
    runs: [RubyRun],
    size: CGFloat,
    visible: Int = .max,
    color: UIColor = .white,
    mode: FuriganaMode = .all,
    revealedRubyStarts: Set<Int> = [],
    pitch: CGFloat = 1.62,
    alignment: NSTextAlignment = .natural
  ) -> NSAttributedString {
    var total = 0
    for run in runs { total += run.text.count }
    let complete = visible >= total
    var cacheKey: NSString? = nil
    if complete {
      let revealedKey =
        mode == .tap ? revealedRubyStarts.sorted().map(String.init).joined(separator: ",") : ""
      var k =
        "jpr|\(size)|\(pitch)|\(alignment.rawValue)|\(mode.rawValue)|\(revealedKey)|\(colorKey(color))|"
      for run in runs {
        k += run.text
        k += "\u{1}"
        k += run.ruby ?? ""
        k += run.isAuto ? "\u{3}\(run.spanStart ?? -1)" : ""
        k += "\u{2}"
      }
      let key = k as NSString
      if let hit = completedCache.object(forKey: key) { return hit }
      cacheKey = key
    }

    let out = NSMutableAttributedString()
    let font = font(.jp, size: size)
    var visibleAttrs: [NSAttributedString.Key: Any] = [
      .font: font,
      .paragraphStyle: paragraph(size: size, pitch: pitch, alignment: alignment),
      NSAttributedString.Key(kCTLanguageAttributeName as String): "ja",
    ]
    var hiddenAttrs = visibleAttrs
    visibleAttrs[.foregroundColor] = color
    hiddenAttrs[.foregroundColor] = UIColor.clear
    let rubyKey = NSAttributedString.Key(kCTRubyAnnotationAttributeName as String)
    let rubyVisKey = NSAttributedString.Key("wa2.rubyVisible")

    var shown = 0
    for run in runs {
      let segLen = run.text.count
      if segLen == 0 { continue }
      let start = out.length
      if visible >= shown + segLen {
        out.append(NSAttributedString(string: run.text, attributes: visibleAttrs))
      } else if visible <= shown {
        out.append(NSAttributedString(string: run.text, attributes: hiddenAttrs))
      } else {
        let visibleCount = visible - shown
        let cut = run.text.index(run.text.startIndex, offsetBy: visibleCount)
        out.append(NSAttributedString(string: String(run.text[..<cut]), attributes: visibleAttrs))
        out.append(NSAttributedString(string: String(run.text[cut...]), attributes: hiddenAttrs))
      }
      shown += segLen

      guard let reading = run.ruby, !reading.isEmpty, out.length > start else { continue }
      if run.isAuto && mode == .off { continue }

      let fullyShown = shown <= visible
      let rubyVisible: Bool
      if !run.isAuto {
        rubyVisible = fullyShown
      } else {
        switch mode {
        case .all:
          rubyVisible = fullyShown
        case .tap:
          let revealed = run.spanStart.map { revealedRubyStarts.contains($0) } ?? false
          rubyVisible = fullyShown && revealed
        case .off:
          rubyVisible = false
        }
      }

      let rubyAttrs: [CFString: Any] = [
        kCTRubyAnnotationSizeFactorAttributeName: 0.5,
        kCTForegroundColorAttributeName: (rubyVisible ? color : UIColor.clear).cgColor,
      ]
      let ann = CTRubyAnnotationCreateWithAttributes(
        .auto, .auto, .before, reading as CFString, rubyAttrs as CFDictionary)
      let range = NSRange(location: start, length: out.length - start)
      out.addAttribute(rubyKey, value: ann, range: range)
      out.addAttribute(rubyVisKey, value: rubyVisible, range: range)
    }
    if let cacheKey {
      let done = NSAttributedString(attributedString: out)
      completedCache.setObject(done, forKey: cacheKey)
      return done
    }
    return out
  }

  /// Attributed plain text (CN / names) with the first [visible] characters opaque.
  public static func plain(
    _ text: String, kind: TextLangKind, size: CGFloat, visible: Int = .max, color: UIColor = .white,
    pitch: CGFloat = 1.5, bold: Bool = false
  ) -> NSAttributedString {
    let count = text.count
    let complete = visible >= count
    var cacheKey: NSString? = nil
    if complete {
      let key =
        "plain|\(kind == .jp ? "jp" : "cn")|\(size)|\(pitch)|\(bold)|\(colorKey(color))|\(text)"
        as NSString
      if let hit = completedCache.object(forKey: key) { return hit }
      cacheKey = key
    }
    let attrs: [NSAttributedString.Key: Any] = [
      .font: font(kind, size: size, bold: bold),
      .paragraphStyle: paragraph(size: size, pitch: pitch),
      NSAttributedString.Key(kCTLanguageAttributeName as String): kind == .jp ? "ja" : "zh-Hans",
      .foregroundColor: color,
    ]
    if let cacheKey {
      let done = NSAttributedString(string: text, attributes: attrs)
      completedCache.setObject(done, forKey: cacheKey)
      return done
    }
    let cut = text.index(text.startIndex, offsetBy: max(0, visible))
    let out = NSMutableAttributedString(string: String(text[..<cut]), attributes: attrs)
    var hidden = attrs
    hidden[.foregroundColor] = UIColor.clear
    out.append(NSAttributedString(string: String(text[cut...]), attributes: hidden))
    return out
  }
}

/// UIView drawing an attributed string with CoreText (ruby-capable).
public final class CoreTextLabel: UIView {
  public var attributed = NSAttributedString() {
    didSet {
      if attributed === oldValue { return }
      if attributed.length == oldValue.length && attributed.string == oldValue.string
        && attributed.isEqual(to: oldValue)
      {
        return
      }
      framesetter = nil
      cachedMeasureWidth = -1
      cachedMeasureSize = .zero
      cachedTopHeadroom = Self.topHeadroom(for: attributed)
      setNeedsDisplay()
      invalidateIntrinsicContentSize()
    }
  }

  public var shadowed = true
  private var framesetter: CTFramesetter?
  private var cachedMeasureWidth: CGFloat = -1
  private var cachedMeasureSize: CGSize = .zero
  private var cachedTopHeadroom: CGFloat = 0

  /// Extra top headroom reserved when `CTRubyAnnotation` is present so line 1 furigana never clips
  /// at the top of the CoreText frame.
  public static func topHeadroom(for attributed: NSAttributedString) -> CGFloat {
    guard attributed.length > 0 else { return 0 }
    let rubyKey = NSAttributedString.Key(kCTRubyAnnotationAttributeName as String)
    var hasRuby = false
    var maxFontSize: CGFloat = 0
    attributed.enumerateAttributes(in: NSRange(location: 0, length: attributed.length)) {
      attrs, _, _ in
      if attrs[rubyKey] != nil {
        hasRuby = true
        if let f = attrs[.font] as? UIFont {
          maxFontSize = max(maxFontSize, f.pointSize)
        }
      }
    }
    guard hasRuby else { return 0 }
    return max(4, ceil((maxFontSize > 0 ? maxFontSize : 16) * 0.35))
  }

  override public init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    backgroundColor = .clear
    contentMode = .redraw
    isUserInteractionEnabled = false
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  private func setter() -> CTFramesetter {
    if let f = framesetter { return f }
    let f = CTFramesetterCreateWithAttributedString(attributed as CFAttributedString)
    framesetter = f
    return f
  }

  /// CoreText size for [width]; repeated SwiftUI layout passes at the same
  /// width (every scroll frame) return the cached size.
  public func measure(width: CGFloat) -> CGSize {
    guard attributed.length > 0 else { return CGSize(width: 0, height: 0) }
    if cachedMeasureWidth >= 0 && abs(width - cachedMeasureWidth) < 0.5 {
      return cachedMeasureSize
    }
    let raw = CTFramesetterSuggestFrameSizeWithConstraints(
      setter(), CFRange(location: 0, length: 0), nil,
      CGSize(width: max(1, width), height: .greatestFiniteMagnitude), nil)
    let s = CGSize(width: ceil(raw.width) + 2, height: ceil(raw.height) + 2 + cachedTopHeadroom)
    cachedMeasureWidth = width
    cachedMeasureSize = s
    return s
  }

  override public func draw(_ rect: CGRect) {
    guard let ctx = UIGraphicsGetCurrentContext(), attributed.length > 0 else { return }
    ctx.saveGState()
    ctx.textMatrix = .identity
    ctx.translateBy(x: 0, y: bounds.height)
    ctx.scaleBy(x: 1, y: -1)
    if shadowed {
      ctx.setShadow(
        offset: CGSize(width: 0, height: -1), blur: 2.5,
        color: UIColor.black.withAlphaComponent(0.85).cgColor)
    }
    let drawH = max(1, bounds.height - cachedTopHeadroom)
    let path = CGPath(
      rect: CGRect(x: 1, y: 0, width: bounds.width - 1, height: drawH), transform: nil)
    let frame = CTFramesetterCreateFrame(setter(), CFRange(location: 0, length: 0), path, nil)
    CTFrameDraw(frame, ctx)
    ctx.restoreGState()
  }
}

/// SwiftUI wrapper; reports the CoreText height for the proposed width.
public struct RichText: UIViewRepresentable {
  let attributed: NSAttributedString
  var shadowed = true

  public init(_ attributed: NSAttributedString, shadowed: Bool = true) {
    self.attributed = attributed
    self.shadowed = shadowed
  }

  public func makeUIView(context: Context) -> CoreTextLabel {
    let v = CoreTextLabel()
    v.setContentHuggingPriority(.required, for: .vertical)
    return v
  }

  public func updateUIView(_ uiView: CoreTextLabel, context: Context) {
    uiView.shadowed = shadowed
    uiView.attributed = attributed
  }

  public func sizeThatFits(_ proposal: ProposedViewSize, uiView: CoreTextLabel, context: Context)
    -> CGSize?
  {
    let w = proposal.width ?? 320
    let s = uiView.measure(width: w)
    return CGSize(width: w.isFinite ? w : s.width, height: s.height)
  }
}

/// CoreText glyph hit-testing for 「✨ 点词」 (tap a Japanese character to open the AI breakdown
/// focused on it). Lays the string out exactly like `CoreTextLabel.draw` (path inset 1 px).
public enum CoreTextHitTest {
  /// Minimum touch tolerance (points) around each base text line.
  public static let toleranceFloor: CGFloat = 12

  /// UTF-16 index of the glyph under [point] (view coordinates, y down) for [attributed] laid out
  /// in [size], or nil when the tap lands in an empty margin.
  public static func glyphIndexAt(
    _ point: CGPoint, in attributed: NSAttributedString, size: CGSize,
    tolerance: CGFloat = toleranceFloor
  ) -> Int? {
    guard attributed.length > 0, size.width > 2, size.height > 0 else { return nil }
    let tol = max(toleranceFloor, tolerance)
    let fs = CTFramesetterCreateWithAttributedString(attributed as CFAttributedString)
    let headroom = CoreTextLabel.topHeadroom(for: attributed)
    let drawH = max(1, size.height - headroom)
    let path = CGPath(
      rect: CGRect(x: 1, y: 0, width: size.width - 1, height: drawH), transform: nil)
    let frame = CTFramesetterCreateFrame(fs, CFRange(location: 0, length: 0), path, nil)
    guard let lines = CTFrameGetLines(frame) as? [CTLine], !lines.isEmpty else { return nil }
    var origins = [CGPoint](repeating: .zero, count: lines.count)
    CTFrameGetLineOrigins(frame, CFRange(location: 0, length: 0), &origins)
    let y = size.height - point.y  // CoreText space (y up), path origin y = 0.
    var best: (line: CTLine, origin: CGPoint, width: CGFloat, dist: CGFloat)?
    for (i, line) in lines.enumerated() {
      var asc: CGFloat = 0
      var desc: CGFloat = 0
      var lead: CGFloat = 0
      let w = CGFloat(CTLineGetTypographicBounds(line, &asc, &desc, &lead))
      let o = CGPoint(x: origins[i].x + 1, y: origins[i].y)
      let lx = point.x - o.x
      guard lx >= -tol, lx <= w + tol else { continue }
      let lo = o.y - desc
      let hi = o.y + asc
      let d = y < lo ? lo - y : (y > hi ? y - hi : 0)
      guard d <= tol else { continue }
      if best == nil || d < best!.dist { best = (line, o, w, d) }
    }
    guard let hit = best else { return nil }
    let range = CTLineGetStringRange(hit.line)
    guard range.length > 0 else { return nil }
    let lx = min(max(0, point.x - hit.origin.x), hit.width)
    var idx = CTLineGetStringIndexForPosition(hit.line, CGPoint(x: lx, y: 0))
    if idx == kCFNotFound { return nil }
    if idx > range.location {
      let off = CTLineGetOffsetForStringIndex(hit.line, idx, nil)
      if off > lx { idx -= 1 }
    }
    idx = min(max(idx, range.location), range.location + range.length - 1)
    let ns = attributed.string as NSString
    let ch = ns.substring(with: ns.rangeOfComposedCharacterSequence(at: idx))
    if ch.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return nil }
    return idx
  }

  /// Plain character index (Swift `Character` count, i.e. `WA2Line.jp` index) of the glyph under
  /// [point], or nil on a miss.
  public static func characterIndexAt(
    _ point: CGPoint, in attributed: NSAttributedString, size: CGSize
  ) -> Int? {
    guard let u16 = glyphIndexAt(point, in: attributed, size: size) else { return nil }
    let ns = attributed.string as NSString
    let start = ns.rangeOfComposedCharacterSequence(at: u16).location
    return ns.substring(to: start).count
  }
}

/// Adds a tap layer over a `RichText`: a glyph hit calls [onTapCharacter] with the plain
/// character index, a miss (or nil callback) calls [onMiss] (normal line advance).
struct CharacterTapModifier: ViewModifier {
  let attributed: NSAttributedString
  let onTapCharacter: ((Int) -> Void)?
  let onMiss: () -> Void

  func body(content: Content) -> some View {
    if let onTapCharacter {
      content.overlay {
        GeometryReader { g in
          Color.clear
            .contentShape(Rectangle())
            .gesture(
              SpatialTapGesture().onEnded { v in
                if let i = CoreTextHitTest.characterIndexAt(
                  v.location, in: attributed, size: g.size)
                {
                  onTapCharacter(i)
                } else {
                  onMiss()
                }
              })
        }
      }
    } else {
      content
    }
  }
}

extension RichText {
  /// 「✨ 点词」: enables character taps when [onTapCharacter] is non-nil (misses call [onMiss]).
  func onTapCharacter(_ onTapCharacter: ((Int) -> Void)?, onMiss: @escaping () -> Void)
    -> some View
  {
    modifier(
      CharacterTapModifier(attributed: attributed, onTapCharacter: onTapCharacter, onMiss: onMiss))
  }
}

/// Line text helpers (speaker deduplication, display strings).
public enum LineText {
  /// Nameplate: one name when JP and CN are identical (e.g. 武也).
  public static func speaker(_ l: WA2Line, lang: DisplayLang) -> String {
    let jp = l.speakerJp.trimmingCharacters(in: .whitespaces)
    let cn = l.speakerCn.trimmingCharacters(in: .whitespaces)
    switch lang {
    case .jp: return jp.isEmpty ? cn : jp
    case .cn: return cn.isEmpty ? jp : cn
    case .both:
      if cn.isEmpty || cn == jp { return jp }
      if jp.isEmpty { return cn }
      return "\(cn) / \(jp)"
    }
  }

  /// Nameplate parts (CN first in 双语; the JP part is the droppable secondary part).
  public static func speakerParts(_ l: WA2Line, lang: DisplayLang) -> [String] {
    let jp = l.speakerJp.trimmingCharacters(in: .whitespaces)
    let cn = l.speakerCn.trimmingCharacters(in: .whitespaces)
    if lang == .both, !cn.isEmpty, !jp.isEmpty, cn != jp { return [cn, jp] }
    let one = speaker(l, lang: lang)
    return one.isEmpty ? [] : [one]
  }

  public static func showsCn(_ l: WA2Line, lang: DisplayLang) -> Bool {
    lang.showCn && l.hasCn && !l.cn.isEmpty
  }
  public static func showsJp(_ l: WA2Line, lang: DisplayLang) -> Bool {
    lang.showJp || !l.hasCn || l.cn.isEmpty
  }
}
