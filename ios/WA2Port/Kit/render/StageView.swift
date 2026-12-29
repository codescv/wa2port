// Copyright 2026 Google LLC
//
// SwiftUI wrapper for the Metal stage plus SwiftUI overlays drawn on the stage
// (calendar card). The renderer is owned by the GameSession so a new MTKView
// after an orientation change continues exactly where the old one was.

import MetalKit
import SwiftUI
import UIKit

public struct MetalStageView: UIViewRepresentable {
  let renderer: StageRenderer
  /// True while UI covers the stage (AI sheet, backlog, config, save/load,
  /// movie, pause): the Metal draw loop renders 0 frames per second.
  let isPaused: Bool

  public init(renderer: StageRenderer, isPaused: Bool = false) {
    self.renderer = renderer
    self.isPaused = isPaused
  }

  public func makeUIView(context: Context) -> MTKView {
    let v = MTKView(frame: .zero, device: renderer.device)
    v.colorPixelFormat = .bgra8Unorm
    v.framebufferOnly = true
    v.preferredFramesPerSecond = 60
    v.enableSetNeedsDisplay = false
    v.isPaused = false
    v.clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)
    v.backgroundColor = .black
    v.isUserInteractionEnabled = false
    v.delegate = renderer
    renderer.attach(v, uiPaused: isPaused)
    return v
  }

  public func updateUIView(_ uiView: MTKView, context: Context) {
    if uiView.delegate !== renderer { uiView.delegate = renderer }
    renderer.attach(uiView, uiPaused: isPaused)
  }

  public static func dismantleUIView(_ uiView: MTKView, coordinator: ()) {
    uiView.isPaused = true
    uiView.delegate = nil
  }
}

/// Date card shown when the script sets a calendar (e.g. `2月14日`).
public struct CalendarCard: View {
  @ObservedObject private var l10n = L10nStore.shared
  let year: Int
  let month: Int
  let day: Int
  let scale: CGFloat

  public var body: some View {
    VStack(spacing: 2 * scale) {
      Text(String(year))
        .font(.system(size: 18 * scale, weight: .medium, design: .serif))
        .foregroundStyle(.white.opacity(0.85))
      HStack(alignment: .firstTextBaseline, spacing: 4 * scale) {
        if l10n.resolved == .en {
          Text(L10n.englishMonthAbbrev(month))
            .font(.system(size: 32 * scale, weight: .medium, design: .serif))
          Text("\(day)").font(.system(size: 54 * scale, weight: .semibold, design: .serif))
        } else {
          Text("\(month)").font(.system(size: 54 * scale, weight: .semibold, design: .serif))
          Text("月").font(.system(size: 24 * scale, weight: .medium, design: .serif))
          Text("\(day)").font(.system(size: 54 * scale, weight: .semibold, design: .serif))
          Text("日").font(.system(size: 24 * scale, weight: .medium, design: .serif))
        }
      }
      .foregroundStyle(.white)
    }
    .padding(.horizontal, 28 * scale)
    .padding(.vertical, 14 * scale)
    .background(
      RoundedRectangle(cornerRadius: 10 * scale)
        .fill(Color(red: 0.08, green: 0.1, blue: 0.16).opacity(0.72))
        .overlay(
          RoundedRectangle(cornerRadius: 10 * scale).stroke(.white.opacity(0.35), lineWidth: 1))
    )
    .shadow(color: .black.opacity(0.5), radius: 8 * scale)
  }
}

/// The 16:9 stage: Metal picture + calendar overlay. Size it with an exact frame.
public struct StageLayer: View {
  @ObservedObject var session: GameSession
  let size: CGSize

  public var body: some View {
    let k = size.width / 1280
    ZStack(alignment: .topTrailing) {
      MetalStageView(renderer: session.renderer, isPaused: session.isPausedForUI)
      if session.stage.calendarYear > 0 {
        CalendarCard(
          year: session.stage.calendarYear, month: session.stage.calendarMonth,
          day: session.stage.calendarDay,
          scale: max(0.45, k)
        )
        .padding(.top, 48 * k)
        .padding(.trailing, 56 * k)
        .transition(.opacity)
        .allowsHitTesting(false)
      }
    }
    .frame(width: size.width, height: size.height)
    .clipped()
    .animation(.easeInOut(duration: 0.35), value: session.stage.calendarYear > 0)
  }
}
