// Copyright 2026 Google LLC
//
// Text presentation: the landscape ADV message window (1280x720 stage units,
// two-column CN|JP in 双 / single-language) with its rim pills
// 「✨ AI解读」「🔊 重听」, the landscape NOVEL page, and the portrait Split-Stage
// Theater reading deck (stacked or two-column) / portrait NOVEL deck. Long text
// scrolls 1:1 inside the window; 「✨ 点词」 glyph taps open the AI breakdown.

import SwiftUI
import UIKit

/// Message-window geometry constants (stage px), mirroring core/layout.h.
enum MessageMetrics {
  static let stageW: CGFloat = 1280
  static let stageH: CGFloat = 720
  static let mainPx: CGFloat = 30
  static let twoColPx: CGFloat = 28
  static let namePx: CGFloat = 25
  static let novelTwoColPx: CGFloat = 26
  static let advLeft: CGFloat = 0.05
  static let advRight: CGFloat = 0.95
  static let advBottom: CGFloat = 0.975
  static let advPad: CGFloat = 22
  static let novelLeft: CGFloat = 0.08
  static let novelWidth: CGFloat = 0.84
  static let novelColGap: CGFloat = 36
  static let deckScale: CGFloat = 412.0 / 720.0
  /// Minimum touch target (points).
  static let minTouch: CGFloat = 48
}

/// Rim-pill / nameplate palette (Android AdvPills / NamePlate).
enum RimPalette {
  /// Opaque deep-navy pill / nameplate fill (#16284A).
  static let fill = Color(red: 0x16 / 255.0, green: 0x28 / 255.0, blue: 0x4A / 255.0)
  /// 🔊 重听 accent border (#8EC5FF).
  static let voice = Color(red: 0x8E / 255.0, green: 0xC5 / 255.0, blue: 1.0)
  /// ✨ AI解读 warm amber gold (#FFC870).
  static let ai = Color(red: 1.0, green: 0xC8 / 255.0, blue: 0x70 / 255.0)
}

/// Blinking click-wait marker.
struct ClickWaitMarker: View {
  let size: CGFloat
  @State private var on = false

  var body: some View {
    Image(systemName: "arrowtriangle.down.fill")
      .font(.system(size: size))
      .foregroundStyle(.white.opacity(on ? 0.95 : 0.35))
      .onAppear {
        withAnimation(.easeInOut(duration: 0.6).repeatForever(autoreverses: true)) { on = true }
      }
  }
}

/// Mask that is opaque everywhere except the [cutouts] (local coordinates).
struct CutoutMask: View {
  let cutouts: [CGRect]

  var body: some View {
    Canvas { ctx, size in
      ctx.fill(Path(CGRect(origin: .zero, size: size)), with: .color(.black))
      ctx.blendMode = .clear
      for r in cutouts {
        ctx.fill(Path(roundedRect: r, cornerRadius: min(6, r.height / 2)), with: .color(.black))
      }
    }
  }
}

/// Window background shared by ADV window / deck. The top border is cut out under the
/// nameplate tab and the rim pills ([cutouts], local coordinates) so it never strikes through them.
struct WindowBackground: View {
  let opacity: Double
  let corner: CGFloat
  var cutouts: [CGRect] = []

  var body: some View {
    RoundedRectangle(cornerRadius: corner, style: .continuous)
      .fill(
        LinearGradient(
          colors: [
            Color(red: 0.05, green: 0.07, blue: 0.13).opacity(opacity),
            Color(red: 0.02, green: 0.03, blue: 0.07).opacity(min(1, opacity + 0.08)),
          ], startPoint: .top, endPoint: .bottom)
      )
      .overlay(
        RoundedRectangle(cornerRadius: corner, style: .continuous)
          .stroke(Color.white.opacity(0.18), lineWidth: 1)
          .mask(CutoutMask(cutouts: cutouts))
      )
  }
}

/// Nameplate glyph metrics (matches `NamePlate`'s serif semibold font).
enum NameMetrics {
  static func font(size: CGFloat) -> UIFont {
    let base = UIFont.systemFont(ofSize: size, weight: .semibold)
    if let d = base.fontDescriptor.withDesign(.serif) { return UIFont(descriptor: d, size: size) }
    return base
  }

  static func width(_ s: String, size: CGFloat) -> CGFloat {
    ceil((s as NSString).size(withAttributes: [.font: font(size: size)]).width)
  }

  /// Plate height for glyph [size] scaled by [glyphScale].
  static func plateHeight(size: CGFloat, glyphScale: CGFloat) -> CGFloat {
    font(size: size * glyphScale).lineHeight + size * 0.44
  }
}

/// Nameplate tab: CN first in 双语 with the JP part dimmed; [glyphScale] shrinks the glyphs.
struct NamePlate: View {
  let parts: [String]
  let size: CGFloat
  var glyphScale: CGFloat = 1
  var partGap: CGFloat = 0
  var fill: Color = RimPalette.fill

  init(
    parts: [String], size: CGFloat, glyphScale: CGFloat = 1, partGap: CGFloat = 0,
    fill: Color = RimPalette.fill
  ) {
    self.parts = parts
    self.size = size
    self.glyphScale = glyphScale
    self.partGap = partGap
    self.fill = fill
  }

  init(name: String, size: CGFloat) {
    self.init(parts: [name], size: size)
  }

  var body: some View {
    HStack(spacing: partGap) {
      ForEach(Array(parts.enumerated()), id: \.offset) { i, p in
        Text(p)
          .font(.system(size: size * glyphScale, weight: .semibold, design: .serif))
          .foregroundStyle(i == 0 ? Color.white : Color.white.opacity(0.75))
      }
    }
    .lineLimit(1)
    .fixedSize()
    .padding(.horizontal, size * 0.7)
    .padding(.vertical, size * 0.22)
    .background(
      Capsule().fill(fill)
        .overlay(Capsule().stroke(.white.opacity(0.35), lineWidth: 1))
    )
    .shadow(color: .black.opacity(0.4), radius: 3)
  }
}

/// Pure geometry of the rim pills `[✨ AI解读] [🔊 重听]` and the nameplate fit (Android
/// `AdvPills.kt`). All values are view points; `s` = points per stage px.
enum AdvPills {
  static let pillH: CGFloat = 36
  static let voiceW: CGFloat = 92
  static let aiW: CGFloat = 108
  static let aiShortW: CGFloat = 86
  static let pillGap: CGFloat = 10
  static let nameGap: CGFloat = 10
  static let namePartGap: CGFloat = 12
  static let touchExt: CGFloat = 8
  static let nameMinScale: CGFloat = 0.75
  static var aiLabel: String { L10n.tr(.rimAiLabel) }
  static var aiShortLabel: String { L10n.tr(.rimAiShortLabel) }

  struct Layout {
    var aiPill: CGRect?
    var voicePill: CGRect?
    var aiTouch: CGRect?
    var voiceTouch: CGRect?
    var aiLabel: String
  }

  struct NameFit: Equatable {
    var shortAi: Bool
    var glyphScale: CGFloat
    var parts: Int
  }

  static func pillsWidth(showAi: Bool, showVoice: Bool, shortAi: Bool, s: CGFloat) -> CGFloat {
    let ai = showAi ? (shortAi ? aiShortW : aiW) : 0
    let voice = showVoice ? voiceW : 0
    let gap = showAi && showVoice ? pillGap : 0
    return (ai + voice + gap) * s
  }

  static func nameplateWidth(glyphWidth: CGFloat, parts: Int, pad: CGFloat, s: CGFloat) -> CGFloat {
    glyphWidth + pad * 2 + CGFloat(max(0, parts - 1)) * namePartGap * s
  }

  /// Ladder: full `AI解读` → short `解读` → glyphs down to 0.75 → (双语) primary part only.
  static func fitNameplate(
    nameLeft: CGFloat, partWidths: [CGFloat], pad: CGFloat, s: CGFloat, anchorRight: CGFloat,
    showAi: Bool, showVoice: Bool
  ) -> NameFit {
    let all = partWidths.count
    guard all > 0 else { return NameFit(shortAi: false, glyphScale: 1, parts: 0) }
    let glyphAll = partWidths.reduce(0, +)
    func limit(_ short: Bool) -> CGFloat {
      anchorRight - pillsWidth(showAi: showAi, showVoice: showVoice, shortAi: short, s: s)
        - nameGap * s - nameLeft
    }
    if nameplateWidth(glyphWidth: glyphAll, parts: all, pad: pad, s: s) <= limit(false) {
      return NameFit(shortAi: false, glyphScale: 1, parts: all)
    }
    let short = showAi
    let lim = limit(short)
    let kAll = scaleToFit(lim, glyphAll, all, pad, s)
    if kAll >= nameMinScale || all <= 1 {
      return NameFit(shortAi: short, glyphScale: kAll, parts: all)
    }
    let kFirst = scaleToFit(lim, partWidths[0], 1, pad, s)
    return kFirst >= kAll
      ? NameFit(shortAi: short, glyphScale: kFirst, parts: 1)
      : NameFit(shortAi: short, glyphScale: kAll, parts: all)
  }

  private static func scaleToFit(
    _ limit: CGFloat, _ glyphWidth: CGFloat, _ parts: Int, _ pad: CGFloat, _ s: CGFloat
  ) -> CGFloat {
    if glyphWidth <= 0 { return 1 }
    let room = limit - nameplateWidth(glyphWidth: 0, parts: parts, pad: pad, s: s)
    return min(1, max(0, room / glyphWidth))
  }

  static func pillTop(top: CGFloat, s: CGFloat) -> CGFloat { top - pillH * s * 0.55 }

  /// Pill bounds and ≥ [minPx] touch targets for a window whose rim anchor is [anchorRight].
  static func layout(
    anchorRight: CGFloat, top: CGFloat, textTop: CGFloat, s: CGFloat, showAi: Bool,
    showVoice: Bool, shortAi: Bool, minPx: CGFloat, canvasWidth: CGFloat
  ) -> Layout {
    let label = shortAi ? aiShortLabel : aiLabel
    let t = pillTop(top: top, s: s)
    let h = pillH * s
    let voicePill =
      showVoice ? CGRect(x: anchorRight - voiceW * s, y: t, width: voiceW * s, height: h) : nil
    let aiRight = voicePill.map { $0.minX - pillGap * s } ?? anchorRight
    let aw = (shortAi ? aiShortW : aiW) * s
    let aiPill = showAi ? CGRect(x: aiRight - aw, y: t, width: aw, height: h) : nil
    let touchBottom = max(t + h, textTop - 2 * s)
    let touchTop = min(t - touchExt * s, touchBottom - minPx)
    let ext = touchExt * s
    func rect(_ l: CGFloat, _ r: CGFloat) -> CGRect {
      CGRect(x: l, y: touchTop, width: r - l, height: touchBottom - touchTop)
    }
    if let a = aiPill, let v = voicePill {
      let mid = (a.maxX + v.minX) / 2
      let vRight = min(canvasWidth, max(v.maxX + ext, mid + minPx))
      let split = min(mid, vRight - minPx)
      let aLeft = max(0, min(a.minX - ext, split - minPx))
      return Layout(
        aiPill: a, voicePill: v, aiTouch: rect(aLeft, split), voiceTouch: rect(split, vRight),
        aiLabel: label)
    }
    func single(_ p: CGRect) -> CGRect {
      let tw = max(p.width + 2 * ext, minPx)
      let l = max(0, min(p.midX - tw / 2, canvasWidth - tw))
      return rect(l, l + tw)
    }
    return Layout(
      aiPill: aiPill, voicePill: voicePill, aiTouch: aiPill.map(single),
      voiceTouch: voicePill.map(single), aiLabel: label)
  }
}

/// One rim pill drawn at [pill] inside its touch target [touch] (both in the parent's space).
struct RimPill: View {
  enum Kind { case ai, voice }
  let kind: Kind
  let label: String
  let pill: CGRect
  let touch: CGRect
  var fillOpacity: Double = 0.94
  let action: () -> Void

  var body: some View {
    let accent = kind == .ai ? RimPalette.ai : RimPalette.voice
    let fs = pill.height * 0.44
    Button(action: action) {
      ZStack(alignment: .topLeading) {
        Color.clear
        HStack(spacing: pill.height * 0.14) {
          Image(systemName: kind == .ai ? "sparkles" : "speaker.wave.2.fill")
            .font(.system(size: fs, weight: .semibold))
            .foregroundStyle(accent)
          Text(label)
            .font(.system(size: fs, weight: .bold))
            .foregroundStyle(.white)
        }
        .lineLimit(1)
        .minimumScaleFactor(0.6)
        .frame(width: pill.width, height: pill.height)
        .background(
          Capsule().fill(RimPalette.fill.opacity(fillOpacity))
            .overlay(Capsule().stroke(accent, lineWidth: max(1, pill.height * 0.05)))
        )
        .shadow(color: .black.opacity(0.35), radius: 2)
        .offset(x: pill.minX - touch.minX, y: pill.minY - touch.minY)
      }
      .frame(width: touch.width, height: touch.height, alignment: .topLeading)
      .contentShape(Rectangle())
    }
    .buttonStyle(PressScaleStyle())
    .accessibilityLabel(kind == .ai ? L10n.tr(.rimAiLabel) : L10n.tr(.rimVoiceLabel))
    .offset(x: touch.minX, y: touch.minY)
  }
}

/// In-window text scroller: 1:1 vertical drag when the text overflows the window (5+ line
/// monologues at 115 %–150 %), auto-following the typewriter reveal until the user drags, a subtle
/// right-edge accent scrollbar, and tap-to-advance ([onTap]) on taps that do not drag. It only
/// takes touches when it can scroll or [interactive] (「✨ 点词」) is on; otherwise taps fall
/// through to the game gesture layer (swipes / hold-to-skip keep working).
struct WindowTextScroller<Content: View>: View {
  let viewportHeight: CGFloat
  let lineSerial: Int
  /// Typewriter progress 0…1.
  let revealFraction: CGFloat
  var interactive = false
  var alwaysHitTest = false
  var onSwipeUp: (() -> Void)? = nil
  let onTap: () -> Void
  @ViewBuilder let content: () -> Content

  @State private var contentH: CGFloat = 0
  @State private var scrollY: CGFloat = 0
  @State private var userScrolled = false
  @State private var space = UUID()

  private static var followID: String { "wa2.follow" }
  private static var topID: String { "wa2.top" }

  var body: some View {
    let overflow = contentH > viewportHeight + 1
    let sp = space
    // The follow anchor only matters when the text overflows; it moves in 2pt
    // steps so the auto-follow scroll doesn't fire for every sub-pixel reveal.
    let followY: CGFloat =
      overflow
      ? (min(
        max(0, contentH - 1), contentH * min(1, max(0, revealFraction)) + viewportHeight * 0.2)
        / 2).rounded() * 2
      : 0
    ScrollViewReader { proxy in
      ScrollView(.vertical, showsIndicators: false) {
        ZStack(alignment: .topLeading) {
          content()
          VStack(spacing: 0) {
            Color.clear.frame(height: 1).id(Self.topID)
            if overflow {
              Color.clear.frame(height: max(0, followY - 1))
              Color.clear.frame(height: 1).id(Self.followID)
            }
          }
          .allowsHitTesting(false)
        }
        .onGeometryChange(for: CGRect.self) {
          $0.frame(in: .named(sp))
        } action: { r in
          if abs(contentH - r.height) >= 0.5 { contentH = r.height }
          let y = max(0, -r.minY)
          if abs(scrollY - y) >= 0.5 { scrollY = y }
        }
        .frame(maxWidth: .infinity, minHeight: viewportHeight, alignment: .topLeading)
        .contentShape(Rectangle())
        .onTapGesture(perform: onTap)
      }
      .coordinateSpace(.named(sp))
      .scrollDisabled(!overflow)
      .scrollBounceBehavior(.basedOnSize)
      .simultaneousGesture(
        DragGesture(minimumDistance: 6)
          .onChanged { _ in if overflow { userScrolled = true } }
          .onEnded { v in
            if !overflow, let onSwipeUp,
              v.translation.height < -44,
              abs(v.translation.height) > abs(v.translation.width) * 1.2
            {
              onSwipeUp()
            }
          }
      )
      .allowsHitTesting(overflow || interactive || alwaysHitTest)
      .onChange(of: lineSerial) {
        userScrolled = false
        proxy.scrollTo(Self.topID, anchor: .top)
      }
      .onChange(of: followY) {
        if overflow && !userScrolled { proxy.scrollTo(Self.followID, anchor: .bottom) }
      }
    }
    .frame(height: viewportHeight, alignment: .top)
    .overlay(alignment: .topTrailing) {
      if overflow {
        let thumbH = max(18, viewportHeight * viewportHeight / max(1, contentH))
        let maxScroll = max(1, contentH - viewportHeight)
        let y = (viewportHeight - thumbH) * min(1, scrollY / maxScroll)
        Capsule()
          .fill(Theme.accent.opacity(0.55))
          .frame(width: 3, height: thumbH)
          .offset(y: y)
          .allowsHitTesting(false)
      }
    }
  }
}

/// Typewriter progress of [line] (0…1) for the shown languages.
@MainActor
func typewriterFraction(_ session: GameSession, _ line: WA2Line, showCn: Bool, showJp: Bool)
  -> CGFloat
{
  if session.revealDone { return 1 }
  var f: CGFloat = 0
  if showJp, line.jp.count > 0 { f = max(f, CGFloat(session.visibleJp) / CGFloat(line.jp.count)) }
  if showCn, line.cn.count > 0 { f = max(f, CGFloat(session.visibleCn) / CGFloat(line.cn.count)) }
  return min(1, f)
}

// MARK: - Landscape ADV

struct AdvMessageWindow: View {
  @ObservedObject var session: GameSession
  @ObservedObject var settingsStore: SettingsStore
  @ObservedObject private var l10n = L10nStore.shared
  let stageSize: CGSize

  var body: some View {
    let s = settingsStore.settings
    let k = stageSize.width / MessageMetrics.stageW
    let ts = TextScale.factor(s.textScale)
    if let line = session.line, !session.windowHidden, session.stage.windowVisible {
      let showCn = LineText.showsCn(line, lang: s.lang)
      let showJp = LineText.showsJp(line, lang: s.lang)
      let twoCol = showCn && showJp
      let topFrac = CGFloat(WA2Layout.advTop(forScale: ts, twoColumn: twoCol))
      let top = topFrac * MessageMetrics.stageH * k
      let bottom = MessageMetrics.advBottom * MessageMetrics.stageH * k
      let left = MessageMetrics.advLeft * MessageMetrics.stageW * k
      let width = (MessageMetrics.advRight - MessageMetrics.advLeft) * MessageMetrics.stageW * k
      let pad = MessageMetrics.advPad * k
      let textTop = top + pad * 0.9
      // Rim pills + nameplate fit.
      let showVoice = line.voiceFile != nil
      let showAi = !line.jp.isEmpty
      let anchorRight = left + width - pad
      let nameSize = MessageMetrics.namePx * k * ts
      let namePad = nameSize * 0.7
      let nameLeft = left + pad * 0.6
      let parts = LineText.speakerParts(line, lang: s.lang)
      let partWidths = parts.map { NameMetrics.width($0, size: nameSize) }
      let fit = AdvPills.fitNameplate(
        nameLeft: nameLeft, partWidths: partWidths, pad: namePad, s: k, anchorRight: anchorRight,
        showAi: showAi, showVoice: showVoice)
      let shown = Array(parts.prefix(fit.parts))
      let nameW = AdvPills.nameplateWidth(
        glyphWidth: partWidths.prefix(fit.parts).reduce(0, +) * fit.glyphScale,
        parts: shown.count, pad: namePad, s: k)
      let pills = AdvPills.layout(
        anchorRight: anchorRight, top: top, textTop: textTop, s: k, showAi: showAi,
        showVoice: showVoice, shortAi: fit.shortAi, minPx: MessageMetrics.minTouch,
        canvasWidth: stageSize.width)
      let cutouts: [CGRect] =
        (shown.isEmpty ? [] : [CGRect(x: nameLeft - left - 2, y: -6, width: nameW + 4, height: 12)])
        + [pills.aiPill, pills.voicePill].compactMap { p in
          p.map { CGRect(x: $0.minX - left - 2, y: -6, width: $0.width + 4, height: 12) }
        }
      let viewportH = max(20, bottom - textTop - pad * 0.5)
      let jpTapActive = session.japaneseTapInteractive && showJp
      ZStack(alignment: .topLeading) {
        WindowBackground(
          opacity: Double(s.windowOpacity) / 100, corner: 14 * k, cutouts: cutouts
        )
        .frame(width: width, height: bottom - top)
        .offset(x: left, y: top)
        .allowsHitTesting(false)
        WindowTextScroller(
          viewportHeight: viewportH, lineSerial: session.lineSerial,
          revealFraction: typewriterFraction(session, line, showCn: showCn, showJp: showJp),
          interactive: jpTapActive,
          onSwipeUp: {
            if session.overlay == .none && !session.windowHidden { session.overlay = .backlog }
          },
          onTap: { session.onTap() }
        ) {
          advText(
            line, showCn: showCn, showJp: showJp, k: k, ts: ts, width: width, pad: pad,
            furiganaMode: s.furiganaMode, jpTapActive: jpTapActive
          )
          .padding(.bottom, pad * 0.4)
        }
        .frame(width: width - pad * 1.4, height: viewportH, alignment: .topLeading)
        .offset(x: left + pad, y: textTop)
        if !shown.isEmpty {
          NamePlate(
            parts: shown, size: nameSize, glyphScale: fit.glyphScale,
            partGap: AdvPills.namePartGap * k, fill: RimPalette.fill.opacity(0.94)
          )
          .offset(x: nameLeft, y: top - nameSize * 0.95)
          .allowsHitTesting(false)
        }
        if let p = pills.aiPill, let t = pills.aiTouch {
          RimPill(kind: .ai, label: pills.aiLabel, pill: p, touch: t) { session.openAi() }
        }
        if let p = pills.voicePill, let t = pills.voiceTouch {
          RimPill(kind: .voice, label: L10n.tr(.rimVoiceLabel), pill: p, touch: t) {
            session.replayVoice()
          }
        }
        if session.revealDone && session.waitKind == .click && session.choices.isEmpty {
          ClickWaitMarker(size: 16 * k)
            .offset(x: left + width - pad - 18 * k, y: bottom - pad - 14 * k)
            .allowsHitTesting(false)
        }
      }
      .frame(width: stageSize.width, height: stageSize.height, alignment: .topLeading)
    }
  }

  @ViewBuilder
  private func advText(
    _ line: WA2Line, showCn: Bool, showJp: Bool, k: CGFloat, ts: CGFloat, width: CGFloat,
    pad: CGFloat, furiganaMode: FuriganaMode, jpTapActive: Bool
  ) -> some View {
    let onChar: ((Int) -> Void)? =
      jpTapActive ? { i in session.handleJapaneseCharacterTap(i, of: line) } : nil
    let autoSpans = furiganaMode == .off ? [] : session.furiganaSpans(for: line)
    if showCn && showJp {
      let colW = CGFloat(WA2Layout.advColumnWidth(forScale: ts)) * k
      let gap = CGFloat(WA2Layout.advColumnGap(forScale: ts)) * k
      let px = MessageMetrics.twoColPx * k * ts
      let jp = RichTextBuilder.japanese(
        segments: line.jpSegments, fallback: line.jp, autoSpans: autoSpans, size: px,
        visible: session.visibleJp, mode: furiganaMode,
        revealedRubyStarts: session.revealedRubyStarts)
      HStack(alignment: .top, spacing: gap) {
        RichText(RichTextBuilder.plain(line.cn, kind: .cn, size: px, visible: session.visibleCn))
          .frame(width: colW, alignment: .topLeading)
        RichText(jp)
          .onTapCharacter(onChar, onMiss: { session.onTap() })
          .frame(width: colW, alignment: .topLeading)
      }
    } else {
      let w = min(CGFloat(WA2Layout.advSingleWidth()) * k, width - 2 * pad)
      let px = MessageMetrics.mainPx * k * ts
      if showJp {
        let jp = RichTextBuilder.japanese(
          segments: line.jpSegments, fallback: line.jp, autoSpans: autoSpans, size: px,
          visible: session.visibleJp, mode: furiganaMode,
          revealedRubyStarts: session.revealedRubyStarts)
        RichText(jp)
          .onTapCharacter(onChar, onMiss: { session.onTap() })
          .frame(width: w, alignment: .topLeading)
      } else {
        RichText(RichTextBuilder.plain(line.cn, kind: .cn, size: px, visible: session.visibleCn))
          .frame(width: w, alignment: .topLeading)
      }
    }
  }
}

// MARK: - Landscape NOVEL

struct NovelPage: View {
  @ObservedObject var session: GameSession
  @ObservedObject var settingsStore: SettingsStore
  let stageSize: CGSize

  var body: some View {
    let s = settingsStore.settings
    let k = stageSize.width / MessageMetrics.stageW
    let ts = TextScale.factor(s.textScale)
    let left = MessageMetrics.novelLeft * MessageMetrics.stageW * k
    let width = MessageMetrics.novelWidth * MessageMetrics.stageW * k
    if !session.windowHidden {
      let showJpCurrent =
        session.page.last.map { LineText.showsJp($0, lang: s.lang) } ?? s.lang.showJp
      let jpTapActive = session.japaneseTapInteractive && showJpCurrent
      ZStack(alignment: .topLeading) {
        Rectangle().fill(Color.black.opacity(Double(s.windowOpacity) / 100))
          .allowsHitTesting(false)
        ScrollViewReader { proxy in
          ScrollView(showsIndicators: false) {
            VStack(alignment: .leading, spacing: 14 * k * ts) {
              ForEach(Array(session.page.enumerated()), id: \.offset) { idx, l in
                let isCurrent = idx == session.page.count - 1
                novelParagraph(
                  l, current: isCurrent, k: k, ts: ts, width: width, lang: s.lang,
                  furiganaMode: s.furiganaMode, jpTapActive: jpTapActive
                )
                .id(idx)
              }
              if session.revealDone && session.waitKind == .click && session.choices.isEmpty {
                ClickWaitMarker(size: 14 * k).frame(maxWidth: .infinity, alignment: .trailing)
              }
            }
            .padding(.vertical, 40 * k)
            .frame(
              minWidth: width, maxWidth: width, minHeight: stageSize.height, alignment: .topLeading
            )
            .contentShape(Rectangle())
            .onTapGesture { session.onTap() }
          }
          .scrollDisabled(true)
          .simultaneousGesture(
            DragGesture(minimumDistance: 6).onEnded { v in
              if v.translation.height < -44,
                abs(v.translation.height) > abs(v.translation.width) * 1.2,
                session.overlay == .none && !session.windowHidden
              {
                session.overlay = .backlog
              }
            }
          )
          .onChange(of: session.lineSerial) {
            withAnimation(.easeOut(duration: 0.2)) {
              proxy.scrollTo(session.page.count - 1, anchor: .bottom)
            }
          }
        }
        .frame(width: width, height: stageSize.height, alignment: .topLeading)
        .offset(x: left)
        .allowsHitTesting(jpTapActive)
      }
      .frame(width: stageSize.width, height: stageSize.height)
      .onAppear {
        session.novelCapacity = max(
          2, WA2Layout.novelParagraphCapacity(forFrame: 720, scale: ts) / 4)
      }
      .onChange(of: s.textScale) {
        session.novelCapacity = max(
          2, WA2Layout.novelParagraphCapacity(forFrame: 720, scale: ts) / 4)
      }
    }
  }

  @ViewBuilder
  private func novelParagraph(
    _ l: WA2Line, current: Bool, k: CGFloat, ts: CGFloat, width: CGFloat, lang: DisplayLang,
    furiganaMode: FuriganaMode, jpTapActive: Bool
  )
    -> some View
  {
    let showCn = LineText.showsCn(l, lang: lang)
    let showJp = LineText.showsJp(l, lang: lang)
    let vJp = current ? session.visibleJp : Int.max
    let vCn = current ? session.visibleCn : Int.max
    let name = LineText.speaker(l, lang: lang)
    let autoSpans = furiganaMode == .off ? [] : session.furiganaSpans(for: l)
    let revealed = current ? session.revealedRubyStarts : []
    let onChar: ((Int) -> Void)? =
      (current && jpTapActive && showJp)
      ? { i in session.handleJapaneseCharacterTap(i, of: l) } : nil
    VStack(alignment: .leading, spacing: 4 * k) {
      if !name.isEmpty {
        Text(name).font(.system(size: 22 * k * ts, weight: .semibold, design: .serif))
          .foregroundStyle(Color(red: 0.75, green: 0.84, blue: 1))
      }
      if showCn && showJp {
        let px = MessageMetrics.novelTwoColPx * k * ts
        let colW = (width - MessageMetrics.novelColGap * k) / 2
        HStack(alignment: .top, spacing: MessageMetrics.novelColGap * k) {
          RichText(RichTextBuilder.plain(l.cn, kind: .cn, size: px, visible: vCn)).frame(
            width: colW)
          RichText(
            RichTextBuilder.japanese(
              segments: l.jpSegments, fallback: l.jp, autoSpans: autoSpans, size: px,
              visible: vJp, mode: furiganaMode, revealedRubyStarts: revealed)
          )
          .onTapCharacter(onChar, onMiss: { session.onTap() })
          .frame(width: colW)
        }
      } else if showJp {
        RichText(
          RichTextBuilder.japanese(
            segments: l.jpSegments, fallback: l.jp, autoSpans: autoSpans,
            size: MessageMetrics.mainPx * k * ts, visible: vJp, mode: furiganaMode,
            revealedRubyStarts: revealed)
        )
        .onTapCharacter(onChar, onMiss: { session.onTap() })
        .frame(width: width)
      } else {
        RichText(
          RichTextBuilder.plain(l.cn, kind: .cn, size: MessageMetrics.mainPx * k * ts, visible: vCn)
        )
        .frame(width: width)
      }
    }
    .opacity(current ? 1 : 0.78)
  }
}

// MARK: - Portrait reading deck

/// Portrait rim geometry: pill scale (points per stage px) and the 🔊 重听 pill layout.
enum DeckRim {
  static func scale(_ ts: CGFloat) -> CGFloat { max(0.62, MessageMetrics.deckScale * ts) }

  static func voicePills(width: CGFloat, pad: CGFloat, textTop: CGFloat, s: CGFloat, voiced: Bool)
    -> AdvPills.Layout
  {
    AdvPills.layout(
      anchorRight: width - pad, top: 0, textTop: textTop, s: s, showAi: false, showVoice: voiced,
      shortAi: false, minPx: MessageMetrics.minTouch, canvasWidth: width)
  }
}

struct ReadingDeck: View {
  @ObservedObject var session: GameSession
  @ObservedObject var settingsStore: SettingsStore
  @ObservedObject private var l10n = L10nStore.shared
  let size: CGSize

  var body: some View {
    let s = settingsStore.settings
    let ts = TextScale.factor(s.deckTextScale)
    let ds = MessageMetrics.deckScale
    let pad = MessageMetrics.advPad * ds
    let textW = max(40, size.width - 2 * pad)
    let line = session.windowHidden ? nil : session.line
    let rs = DeckRim.scale(ts)
    let nameSize = MessageMetrics.namePx * ds * ts
    let namePad = nameSize * 0.7
    let nameLeft = pad * 0.6
    let parts = line.map { LineText.speakerParts($0, lang: s.lang) } ?? []
    let partWidths = parts.map { NameMetrics.width($0, size: nameSize) }
    let voiced = line?.voiceFile != nil
    let fit = AdvPills.fitNameplate(
      nameLeft: nameLeft, partWidths: partWidths, pad: namePad, s: rs,
      anchorRight: size.width - pad,
      showAi: false, showVoice: voiced)
    let shown = Array(parts.prefix(fit.parts))
    let nameW = AdvPills.nameplateWidth(
      glyphWidth: partWidths.prefix(fit.parts).reduce(0, +) * fit.glyphScale, parts: shown.count,
      pad: namePad, s: rs)
    let textTop = pad * 1.25 + (shown.isEmpty ? 0 : 6)
    let pills = DeckRim.voicePills(
      width: size.width, pad: pad, textTop: textTop, s: rs, voiced: voiced)
    let cutouts: [CGRect] =
      (shown.isEmpty ? [] : [CGRect(x: nameLeft - 2, y: -6, width: nameW + 4, height: 12)])
      + (pills.voicePill.map { [CGRect(x: $0.minX - 2, y: -6, width: $0.width + 4, height: 12)] }
        ?? [])
    ZStack(alignment: .topLeading) {
      WindowBackground(
        opacity: max(0.55, Double(s.windowOpacity) / 100), corner: 16, cutouts: cutouts
      )
      .allowsHitTesting(false)
      if let line {
        let showCn = LineText.showsCn(line, lang: s.lang)
        let showJp = LineText.showsJp(line, lang: s.lang)
        let both = showCn && showJp
        let twoCol = both && WA2Layout.deckUsesTwoColumns(forTextWidth: textW, scale: ts)
        let hasChoices = !session.choices.isEmpty
        let viewportH = max(
          30, hasChoices ? promptHeight(ts: ts, stacked: both && !twoCol) : size.height)
        let jpTapActive = session.japaneseTapInteractive && showJp
        VStack(alignment: .leading, spacing: 0) {
          WindowTextScroller(
            viewportHeight: viewportH, lineSerial: session.lineSerial,
            revealFraction: typewriterFraction(session, line, showCn: showCn, showJp: showJp),
            interactive: jpTapActive,
            onSwipeUp: {
              if session.overlay == .none && !session.windowHidden { session.overlay = .backlog }
            },
            onTap: { session.onTap() }
          ) {
            deckText(
              line, showCn: showCn, showJp: showJp, twoCol: twoCol, both: both, ts: ts,
              textW: textW, furiganaMode: s.furiganaMode, jpTapActive: jpTapActive
            )
            .padding(.horizontal, pad)
            .padding(.top, textTop)
            .padding(.bottom, pad * 0.6)
            .frame(width: size.width, alignment: .leading)
          }
          .frame(width: size.width, height: viewportH, alignment: .top)
          if hasChoices {
            DeckChoices(session: session, settingsStore: settingsStore, ts: ts)
              .padding(.horizontal, pad)
              .padding(.bottom, pad)
          }
        }
        if !shown.isEmpty {
          let plateH = NameMetrics.plateHeight(size: nameSize, glyphScale: fit.glyphScale)
          NamePlate(
            parts: shown, size: nameSize, glyphScale: fit.glyphScale,
            partGap: AdvPills.namePartGap * rs
          )
          .offset(x: nameLeft, y: -plateH * 0.62)
          .allowsHitTesting(false)
        }
        if let p = pills.voicePill, let t = pills.voiceTouch {
          RimPill(kind: .voice, label: L10n.tr(.rimVoiceLabel), pill: p, touch: t, fillOpacity: 1) {
            session.replayVoice()
          }
        }
        if session.revealDone && session.waitKind == .click && session.choices.isEmpty {
          ClickWaitMarker(size: 11)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
            .padding(10)
            .allowsHitTesting(false)
        }
      }
    }
    .frame(width: size.width, height: size.height)
  }

  private func promptHeight(ts: CGFloat, stacked: Bool) -> CGFloat {
    CGFloat(WA2Layout.promptHeight(forDeck: size.height, scale: ts, stacked: stacked))
  }

  @ViewBuilder
  private func deckText(
    _ l: WA2Line, showCn: Bool, showJp: Bool, twoCol: Bool, both: Bool, ts: CGFloat, textW: CGFloat,
    furiganaMode: FuriganaMode, jpTapActive: Bool
  )
    -> some View
  {
    let onChar: ((Int) -> Void)? =
      jpTapActive ? { i in session.handleJapaneseCharacterTap(i, of: l) } : nil
    let autoSpans = furiganaMode == .off ? [] : session.furiganaSpans(for: l)
    if both && twoCol {
      let em = CGFloat(WA2Layout.deckEm(forStagePx: MessageMetrics.twoColPx, scale: ts))
      let gap = CGFloat(WA2Layout.advColumnGap(forScale: ts)) * MessageMetrics.deckScale
      let colW = (textW - gap) / 2
      HStack(alignment: .top, spacing: gap) {
        RichText(RichTextBuilder.plain(l.cn, kind: .cn, size: em, visible: session.visibleCn))
          .frame(width: colW)
        RichText(
          RichTextBuilder.japanese(
            segments: l.jpSegments, fallback: l.jp, autoSpans: autoSpans, size: em,
            visible: session.visibleJp, mode: furiganaMode,
            revealedRubyStarts: session.revealedRubyStarts)
        )
        .onTapCharacter(onChar, onMiss: { session.onTap() })
        .frame(width: colW)
      }
    } else if both {
      let em = CGFloat(WA2Layout.deckEm(forStagePx: MessageMetrics.twoColPx, scale: ts))
      VStack(alignment: .leading, spacing: 0) {
        RichText(RichTextBuilder.plain(l.cn, kind: .cn, size: em, visible: session.visibleCn))
          .frame(width: textW)
        Rectangle().fill(Color.white.opacity(0.22)).frame(width: textW, height: 1)
          .padding(.vertical, 18 * 0.5)
        RichText(
          RichTextBuilder.japanese(
            segments: l.jpSegments, fallback: l.jp, autoSpans: autoSpans, size: em,
            visible: session.visibleJp, mode: furiganaMode,
            revealedRubyStarts: session.revealedRubyStarts)
        )
        .onTapCharacter(onChar, onMiss: { session.onTap() })
        .frame(width: textW)
      }
    } else {
      let em = CGFloat(WA2Layout.deckEm(forStagePx: MessageMetrics.mainPx, scale: ts))
      if showJp {
        RichText(
          RichTextBuilder.japanese(
            segments: l.jpSegments, fallback: l.jp, autoSpans: autoSpans, size: em,
            visible: session.visibleJp, mode: furiganaMode,
            revealedRubyStarts: session.revealedRubyStarts)
        )
        .onTapCharacter(onChar, onMiss: { session.onTap() })
        .frame(width: textW)
      } else {
        RichText(RichTextBuilder.plain(l.cn, kind: .cn, size: em, visible: session.visibleCn))
          .frame(width: textW)
      }
    }
  }
}

// MARK: - Portrait NOVEL deck

/// Portrait `WindowMode.novel`: a framed deck under the 16:9 stage accumulating the NOVEL page
/// (bilingual stacked CN over JP, or single language), the newest line typing in, older lines
/// dimmed, a 🔊 重听 rim pill for the newest voiced line, page trimming via
/// `session.novelCapacity`, free vertical scrolling and tap-to-advance.
struct PortraitNovelDeck: View {
  @ObservedObject var session: GameSession
  @ObservedObject var settingsStore: SettingsStore
  @ObservedObject private var l10n = L10nStore.shared
  let size: CGSize

  private static var endID: String { "wa2.novel.end" }

  var body: some View {
    let s = settingsStore.settings
    let ts = TextScale.factor(s.deckTextScale)
    let ds = MessageMetrics.deckScale
    let pad = MessageMetrics.advPad * ds
    let textW = max(40, size.width - 2 * pad)
    let rs = DeckRim.scale(ts)
    let voiced = !session.windowHidden && session.line?.voiceFile != nil
    let textTop = pad * 1.25
    let pills = DeckRim.voicePills(
      width: size.width, pad: pad, textTop: textTop, s: rs, voiced: voiced)
    let cutouts =
      pills.voicePill.map {
        [CGRect(x: $0.minX - 2, y: -6, width: $0.width + 4, height: 12)]
      } ?? []
    let hasChoices = !session.choices.isEmpty
    let viewportH = max(
      30,
      hasChoices
        ? CGFloat(WA2Layout.promptHeight(forDeck: size.height, scale: ts, stacked: true))
        : size.height)
    ZStack(alignment: .topLeading) {
      WindowBackground(
        opacity: max(0.6, Double(s.windowOpacity) / 100), corner: 16, cutouts: cutouts
      )
      .allowsHitTesting(false)
      if !session.windowHidden {
        VStack(spacing: 0) {
          ScrollViewReader { proxy in
            ScrollView(.vertical, showsIndicators: true) {
              VStack(alignment: .leading, spacing: 14 * ts) {
                ForEach(Array(session.page.enumerated()), id: \.offset) { idx, l in
                  paragraph(
                    l, current: idx == session.page.count - 1, ts: ts, textW: textW, lang: s.lang,
                    furiganaMode: s.furiganaMode, jpTapActive: session.japaneseTapInteractive)
                }
                Color.clear.frame(height: 1).id(Self.endID)
              }
              .padding(.horizontal, pad)
              .padding(.top, textTop)
              .padding(.bottom, pad)
              .frame(
                minWidth: size.width, maxWidth: size.width, minHeight: viewportH,
                alignment: .topLeading
              )
              .contentShape(Rectangle())
              .onTapGesture { session.onTap() }
            }
            .scrollBounceBehavior(.basedOnSize)
            .onAppear { proxy.scrollTo(Self.endID, anchor: .bottom) }
            .onChange(of: session.lineSerial) {
              withAnimation(.easeOut(duration: 0.2)) {
                proxy.scrollTo(Self.endID, anchor: .bottom)
              }
            }
          }
          .frame(width: size.width, height: viewportH, alignment: .top)
          if hasChoices {
            DeckChoices(session: session, settingsStore: settingsStore, ts: ts)
              .padding(.horizontal, pad)
              .padding(.bottom, pad)
          }
        }
        if let p = pills.voicePill, let t = pills.voiceTouch {
          RimPill(kind: .voice, label: L10n.tr(.rimVoiceLabel), pill: p, touch: t, fillOpacity: 1) {
            session.replayVoice()
          }
        }
        if session.revealDone && session.waitKind == .click && !hasChoices {
          ClickWaitMarker(size: 11)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
            .padding(10)
            .allowsHitTesting(false)
        }
      }
    }
    .frame(width: size.width, height: size.height)
    .onAppear { session.novelCapacity = capacity(ts: ts, lang: s.lang) }
    .onChange(of: s.deckTextScale) { session.novelCapacity = capacity(ts: ts, lang: s.lang) }
    .onChange(of: s.lang) { session.novelCapacity = capacity(ts: ts, lang: s.lang) }
    .onChange(of: size) { session.novelCapacity = capacity(ts: ts, lang: s.lang) }
  }

  /// Paragraphs per page so one page roughly fills the deck (older pages are trimmed).
  private func capacity(ts: CGFloat, lang: DisplayLang) -> Int {
    let em = CGFloat(WA2Layout.deckEm(forStagePx: MessageMetrics.twoColPx, scale: ts))
    let perLine = em * 1.62
    let linesPerParagraph: CGFloat = lang == .both ? 4.2 : 2.2
    let h = perLine * linesPerParagraph + 14 * ts
    return max(2, Int(size.height / max(1, h)))
  }

  @ViewBuilder
  private func paragraph(
    _ l: WA2Line, current: Bool, ts: CGFloat, textW: CGFloat, lang: DisplayLang,
    furiganaMode: FuriganaMode, jpTapActive: Bool
  ) -> some View {
    let showCn = LineText.showsCn(l, lang: lang)
    let showJp = LineText.showsJp(l, lang: lang)
    let vJp = current ? session.visibleJp : Int.max
    let vCn = current ? session.visibleCn : Int.max
    let name = LineText.speaker(l, lang: lang)
    let both = showCn && showJp
    let em = CGFloat(
      WA2Layout.deckEm(
        forStagePx: both ? MessageMetrics.twoColPx : MessageMetrics.mainPx, scale: ts))
    let autoSpans = furiganaMode == .off ? [] : session.furiganaSpans(for: l)
    let revealed = current ? session.revealedRubyStarts : []
    let onChar: ((Int) -> Void)? =
      (current && jpTapActive && showJp)
      ? { i in session.handleJapaneseCharacterTap(i, of: l) } : nil
    VStack(alignment: .leading, spacing: 3) {
      if !name.isEmpty {
        Text(name)
          .font(.system(size: em * 0.82, weight: .semibold, design: .serif))
          .foregroundStyle(Color(red: 0.75, green: 0.84, blue: 1))
      }
      if showCn {
        RichText(RichTextBuilder.plain(l.cn, kind: .cn, size: em, visible: vCn))
          .frame(width: textW)
      }
      if showJp {
        RichText(
          RichTextBuilder.japanese(
            segments: l.jpSegments, fallback: l.jp, autoSpans: autoSpans,
            size: both ? em * 0.92 : em, visible: vJp,
            color: both ? UIColor(white: 0.88, alpha: 1) : .white,
            mode: furiganaMode, revealedRubyStarts: revealed)
        )
        .onTapCharacter(onChar, onMiss: { session.onTap() })
        .frame(width: textW)
      }
    }
    .opacity(current ? 1 : 0.72)
  }
}

/// Choice cards inside the portrait deck.
struct DeckChoices: View {
  @ObservedObject var session: GameSession
  @ObservedObject var settingsStore: SettingsStore
  let ts: CGFloat

  var body: some View {
    let s = settingsStore.settings
    ScrollView(showsIndicators: false) {
      VStack(spacing: 8) {
        ForEach(session.choices, id: \.index) { c in
          let spans = s.furiganaMode == .all ? session.furiganaSpans(for: c.jp) : []
          ChoiceCard(
            choice: c, lang: s.lang, size: 16 * ts, furiganaMode: s.furiganaMode, autoSpans: spans
          ) {
            session.choose(c)
          }
        }
      }
    }
  }
}

/// One choice button (both layouts).
struct ChoiceCard: View {
  let choice: WA2Choice
  let lang: DisplayLang
  let size: CGFloat
  var furiganaMode: FuriganaMode = .off
  var autoSpans: [WA2ScriptRuby] = []
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      VStack(spacing: 3) {
        if lang.showCn && !choice.cn.isEmpty {
          Text(choice.cn).font(.system(size: size, weight: .semibold))
        }
        if lang.showJp || choice.cn.isEmpty {
          let jpSize = lang == .both ? size * 0.88 : size
          if furiganaMode == .all && !autoSpans.isEmpty {
            RichText(
              RichTextBuilder.japanese(
                segments: [], fallback: choice.jp, autoSpans: autoSpans, size: jpSize,
                color: UIColor.white.withAlphaComponent(lang == .both ? 0.85 : 1),
                mode: .all, pitch: 1.5, alignment: .center),
              shadowed: false
            )
            .frame(maxWidth: .infinity)
          } else {
            Text(choice.jp)
              .font(.custom("HiraMinProN-W6", size: jpSize))
              .opacity(lang == .both ? 0.85 : 1)
          }
        }
      }
      .foregroundStyle(.white)
      .multilineTextAlignment(.center)
      .frame(maxWidth: .infinity)
      .padding(.vertical, size * 0.7)
      .padding(.horizontal, size)
      .background(
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .fill(Color(red: 0.13, green: 0.18, blue: 0.3).opacity(0.92))
          .overlay(
            RoundedRectangle(cornerRadius: 12).stroke(Color.white.opacity(0.35), lineWidth: 1))
      )
    }
    .buttonStyle(PressScaleStyle())
  }
}

struct PressScaleStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .scaleEffect(configuration.isPressed ? 0.97 : 1)
      .brightness(configuration.isPressed ? 0.08 : 0)
      .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
  }
}

/// Landscape choices: centered column over the stage.
struct StageChoices: View {
  @ObservedObject var session: GameSession
  @ObservedObject var settingsStore: SettingsStore
  let stageSize: CGSize

  var body: some View {
    let s = settingsStore.settings
    let k = stageSize.width / MessageMetrics.stageW
    let ts = TextScale.factor(s.textScale)
    VStack(spacing: 14 * k) {
      ForEach(session.choices, id: \.index) { c in
        let spans = s.furiganaMode == .all ? session.furiganaSpans(for: c.jp) : []
        ChoiceCard(
          choice: c, lang: s.lang, size: 26 * k * ts, furiganaMode: s.furiganaMode,
          autoSpans: spans
        ) {
          session.choose(c)
        }
      }
    }
    .frame(width: 720 * k)
    .padding(.bottom, 200 * k)
    .frame(width: stageSize.width, height: stageSize.height)
  }
}
