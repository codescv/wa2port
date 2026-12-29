// Copyright 2026 Google LLC
//
// Shared look: colors, panel / sheet containers (with swipe-down to close),
// pill buttons and section headers used by every screen.

import SwiftUI

public enum Theme {
  public static let bgTop = Color(red: 0.05, green: 0.07, blue: 0.13)
  public static let bgBottom = Color(red: 0.01, green: 0.02, blue: 0.05)
  public static let panel = Color(red: 0.09, green: 0.11, blue: 0.18)
  public static let accent = Color(red: 0.55, green: 0.7, blue: 1.0)
  public static let gold = Color(red: 1, green: 0.85, blue: 0.45)
  public static let danger = Color(red: 1, green: 0.42, blue: 0.42)

  public static var background: some View {
    LinearGradient(colors: [bgTop, bgBottom], startPoint: .top, endPoint: .bottom).ignoresSafeArea()
  }
}

/// Full-screen overlay panel with a title bar, ✕ button and swipe-down to close.
public struct OverlayPanel<Content: View>: View {
  let title: String
  let onClose: () -> Void
  var trailing: AnyView? = nil
  @ViewBuilder let content: () -> Content
  @State private var drag: CGFloat = 0

  public init(
    title: String, onClose: @escaping () -> Void, trailing: AnyView? = nil,
    @ViewBuilder content: @escaping () -> Content
  ) {
    self.title = title
    self.onClose = onClose
    self.trailing = trailing
    self.content = content
  }

  public var body: some View {
    ZStack {
      Color.black.opacity(0.55).ignoresSafeArea()
        .onTapGesture(perform: onClose)
      VStack(spacing: 0) {
        HStack(spacing: 12) {
          Capsule().fill(Color.white.opacity(0.35)).frame(width: 36, height: 5)
            .frame(maxWidth: .infinity)
            .overlay(alignment: .leading) {
              Text(title).font(.headline).foregroundStyle(.white)
            }
            .overlay(alignment: .trailing) {
              HStack(spacing: 10) {
                if let trailing { trailing }
                Button(action: onClose) {
                  Image(systemName: "xmark").font(.system(size: 15, weight: .bold))
                    .foregroundStyle(.white.opacity(0.85))
                    .frame(width: 34, height: 34)
                    .background(Circle().fill(Color.white.opacity(0.12)))
                }
                .accessibilityLabel(L10n.tr(.close))
              }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .contentShape(Rectangle())
        .gesture(
          DragGesture(minimumDistance: 8)
            .onChanged { v in drag = max(0, v.translation.height) }
            .onEnded { v in
              if v.translation.height > 90 || v.predictedEndTranslation.height > 220 {
                onClose()
              }
              withAnimation(.spring(response: 0.3)) { drag = 0 }
            }
        )
        Divider().overlay(Color.white.opacity(0.15))
        content()
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      }
      .background(
        RoundedRectangle(cornerRadius: 20, style: .continuous)
          .fill(Theme.panel.opacity(0.97))
          .overlay(RoundedRectangle(cornerRadius: 20).stroke(Color.white.opacity(0.12)))
          .ignoresSafeArea(edges: .bottom)
      )
      .padding(.top, 24)
      .offset(y: drag)
    }
    .transition(.move(edge: .bottom).combined(with: .opacity))
  }
}

/// Capsule-styled button used in menus.
public struct PillButton: View {
  let title: String
  var systemImage: String? = nil
  var tint: Color = .white
  var filled = false
  let action: () -> Void

  public init(
    _ title: String, systemImage: String? = nil, tint: Color = .white, filled: Bool = false,
    action: @escaping () -> Void
  ) {
    self.title = title
    self.systemImage = systemImage
    self.tint = tint
    self.filled = filled
    self.action = action
  }

  public var body: some View {
    Button(action: action) {
      HStack(spacing: 6) {
        if let systemImage { Image(systemName: systemImage) }
        Text(title).lineLimit(1).minimumScaleFactor(0.7)
      }
      .font(.system(size: 15, weight: .semibold))
      .foregroundStyle(filled ? Color.black : tint)
      .padding(.horizontal, 14)
      .padding(.vertical, 10)
      .frame(maxWidth: .infinity)
      .background(
        Capsule().fill(filled ? tint : Color.white.opacity(0.08))
          .overlay(Capsule().stroke(tint.opacity(filled ? 0 : 0.35), lineWidth: 1))
      )
    }
    .buttonStyle(PressScaleStyle())
  }
}

/// Toast / undo pill shown above the game.
struct ToastPill: View {
  let text: String
  var actionTitle: String? = nil
  var action: (() -> Void)? = nil

  var body: some View {
    HStack(spacing: 12) {
      Text(text).font(.system(size: 14, weight: .medium)).foregroundStyle(.white)
      if let actionTitle, let action {
        Button(action: action) {
          Text(actionTitle).font(.system(size: 14, weight: .bold)).foregroundStyle(Theme.gold)
        }
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 9)
    .background(
      Capsule().fill(Color.black.opacity(0.78)).overlay(Capsule().stroke(.white.opacity(0.2)))
    )
    .shadow(color: .black.opacity(0.4), radius: 6)
  }
}
