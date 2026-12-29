// Copyright 2026 Google LLC
//
// CG Gallery (149 cards from WA2.exe's table): chapter tabs 全部 / IC / CC,
// spoiler-safe show-all toggle, 16:9 thumbnail grid with 1/N badges and a
// full-screen viewer with variation swipe and 1-4x pinch zoom.

import SwiftUI

public struct CgGalleryScreen: View {
  let assets: WA2Assets
  let system: WA2SystemData
  @ObservedObject var settingsStore: SettingsStore
  let onClose: () -> Void

  @StateObject private var cache: AssetImageCacheHolder
  @State private var cards: [WA2CgCard] = []
  @State private var tab = 0
  @State private var viewer: ViewerState?
  /// Precomputed per-card unlock state (one bridge pass on appear / toggle) so
  /// grid cells read plain Swift values while scrolling.
  @State private var cells: [CellModel] = []
  @State private var unlockedCards = 0

  struct CellModel: Identifiable {
    let id: String
    let category: Int
    let visibleVariations: [String]
    let unlockedCount: Int
    let totalCount: Int
  }

  struct ViewerState: Identifiable {
    let id = UUID()
    let variations: [String]
    let start: Int
  }

  public init(
    assets: WA2Assets, system: WA2SystemData, settingsStore: SettingsStore,
    onClose: @escaping () -> Void
  ) {
    self.assets = assets
    self.system = system
    self.settingsStore = settingsStore
    self.onClose = onClose
    _cache = StateObject(wrappedValue: AssetImageCacheHolder(assets: assets))
  }

  private var showAll: Bool { settingsStore.settings.galleryShowAll }

  private var filtered: [CellModel] {
    switch tab {
    case 1: return cells.filter { $0.category == 0 }
    case 2: return cells.filter { $0.category != 0 }
    default: return cells
    }
  }

  private func rebuildCells() {
    let all = showAll
    var unlocked = 0
    cells = cards.map { card in
      if card.isUnlocked(in: system) { unlocked += 1 }
      let vars =
        all ? card.variations : card.variations.filter { card.isVariation($0, unlockedIn: system) }
      return CellModel(
        id: card.cardId, category: card.category, visibleVariations: vars,
        unlockedCount: card.unlockedCount(in: system), totalCount: card.variations.count)
    }
    unlockedCards = unlocked
  }

  public var body: some View {
    VStack(spacing: 0) {
      GalleryHeader(
        title: L10n.tr(.cgGalleryTitle), subtitle: "\(unlockedCards) / \(cards.count)",
        onClose: onClose
      ) {
        Toggle(
          L10n.tr(.galleryShowAll),
          isOn: Binding(
            get: { showAll }, set: { v in settingsStore.update { $0.galleryShowAll = v } })
        )
        .toggleStyle(.switch).labelsHidden()
        Text(L10n.tr(.galleryShowAll)).font(.caption).foregroundStyle(.white.opacity(0.7))
      }
      Picker(L10n.tr(.galleryChapterPicker), selection: $tab) {
        Text(L10n.tr(.galleryAll)).tag(0)
        Text(L10n.tr(.galleryCatIc)).tag(1)
        Text(L10n.tr(.galleryCatCcCoda)).tag(2)
      }
      .pickerStyle(.segmented)
      .padding(.horizontal, 16)
      .padding(.bottom, 8)
      ScrollView {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 160), spacing: 10)], spacing: 10) {
          ForEach(filtered) { cell in
            cardCell(cell)
          }
        }
        .padding(14)
      }
    }
    .background(Theme.background)
    .onAppear {
      if cards.isEmpty { cards = WA2Gallery.cgCards(for: assets) }
      rebuildCells()
    }
    .onChange(of: showAll) { rebuildCells() }
    .fullScreenCover(item: $viewer) { v in
      CgViewer(cache: cache.cache, variations: v.variations, start: v.start) { viewer = nil }
    }
  }

  @ViewBuilder
  private func cardCell(_ card: CellModel) -> some View {
    let vars = card.visibleVariations
    let unlocked = !vars.isEmpty
    ZStack(alignment: .bottomTrailing) {
      if unlocked, let cover = vars.first {
        ArchiveImage(cache: cache.cache, dir: "grp", name: cover, maxWidth: 360)
      } else {
        Rectangle().fill(Color.white.opacity(0.05))
          .overlay(
            Image(systemName: "lock.fill").font(.system(size: 22)).foregroundStyle(
              .white.opacity(0.3)))
      }
      Text("\(card.unlockedCount)/\(card.totalCount)")
        .font(.system(size: 11, weight: .bold, design: .rounded))
        .foregroundStyle(.white)
        .padding(.horizontal, 6).padding(.vertical, 2)
        .background(Capsule().fill(Color.black.opacity(0.65)))
        .padding(5)
    }
    .aspectRatio(16 / 9, contentMode: .fit)
    .clipShape(RoundedRectangle(cornerRadius: 8))
    .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color.white.opacity(0.12)))
    .contentShape(Rectangle())
    .onTapGesture {
      if unlocked { viewer = ViewerState(variations: vars, start: 0) }
    }
  }
}

/// Keeps the image cache alive for the screen's lifetime.
@MainActor
final class AssetImageCacheHolder: ObservableObject {
  let cache: AssetImageCache
  init(assets: WA2Assets) { cache = AssetImageCache(assets: assets) }
}

/// Common gallery header with close button and trailing controls.
struct GalleryHeader<Trailing: View>: View {
  let title: String
  let subtitle: String
  let onClose: () -> Void
  @ViewBuilder var trailing: () -> Trailing

  var body: some View {
    HStack(spacing: 10) {
      Button(action: onClose) {
        Image(systemName: "chevron.left").font(.system(size: 17, weight: .semibold))
          .foregroundStyle(.white).frame(width: 38, height: 38)
          .background(Circle().fill(Color.white.opacity(0.1)))
      }
      .accessibilityLabel(L10n.tr(.back))
      VStack(alignment: .leading, spacing: 1) {
        Text(title).font(.system(size: 19, weight: .bold, design: .serif)).foregroundStyle(.white)
        Text(subtitle).font(.caption).foregroundStyle(.white.opacity(0.6))
      }
      Spacer()
      trailing()
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 10)
  }
}

/// Pure geometry math for CG viewer zoom and pan clamping (16:9 fitted rect).
public enum WA2CgViewMath {
  public static let defaultAspect: CGFloat = 16.0 / 9.0

  /// Size of the CG as laid out by `.fit` inside `viewportSize` at scale 1.
  public static func cgFittedSize(
    viewportSize: CGSize, imageAspect: CGFloat = defaultAspect
  ) -> CGSize {
    guard viewportSize.width > 0, viewportSize.height > 0, imageAspect > 0 else {
      return .zero
    }
    if viewportSize.width / viewportSize.height > imageAspect {
      return CGSize(width: viewportSize.height * imageAspect, height: viewportSize.height)
    } else {
      return CGSize(width: viewportSize.width, height: viewportSize.width / imageAspect)
    }
  }

  /// Clamps `pan` so a zoomed-in CG cannot be dragged past its scaled fitted edges.
  public static func clampPanOffset(
    pan: CGSize, zoom: CGFloat, viewportSize: CGSize, imageAspect: CGFloat = defaultAspect
  ) -> CGSize {
    guard viewportSize.width > 0, viewportSize.height > 0, zoom > 1.0, imageAspect > 0 else {
      return .zero
    }
    let fitted = cgFittedSize(viewportSize: viewportSize, imageAspect: imageAspect)
    let maxX = max(0, (fitted.width * zoom - viewportSize.width) / 2)
    let maxY = max(0, (fitted.height * zoom - viewportSize.height) / 2)
    return CGSize(
      width: min(max(pan.width, -maxX), maxX),
      height: min(max(pan.height, -maxY), maxY)
    )
  }
}

/// Full-screen CG viewer: swipe / tap to change variation, pinch 1-4x.
struct CgViewer: View {
  let cache: AssetImageCache
  let variations: [String]
  let start: Int
  let onClose: () -> Void

  @State private var index = 0
  @State private var zoom: CGFloat = 1
  @State private var baseZoom: CGFloat = 1
  @State private var pan: CGSize = .zero
  @State private var basePan: CGSize = .zero
  @State private var viewportSize: CGSize = .zero
  @State private var chrome = true

  var body: some View {
    ZStack {
      Color.black.ignoresSafeArea()
      TabView(selection: $index) {
        ForEach(Array(variations.enumerated()), id: \.offset) { i, name in
          GeometryReader { geo in
            ArchiveImage(cache: cache, dir: "grp", name: name, maxWidth: 0, contentMode: .fit)
              .frame(width: geo.size.width, height: geo.size.height)
              .scaleEffect(i == index ? zoom : 1)
              .offset(i == index ? pan : .zero)
              .onAppear {
                if i == index || viewportSize == .zero {
                  viewportSize = geo.size
                }
              }
              .onChange(of: geo.size) { _, newSize in
                if i == index {
                  viewportSize = newSize
                  if zoom > 1.01 {
                    pan = WA2CgViewMath.clampPanOffset(
                      pan: pan, zoom: zoom, viewportSize: newSize)
                    basePan = pan
                  } else {
                    pan = .zero
                    basePan = .zero
                  }
                }
              }
          }
          .tag(i)
        }
      }
      .tabViewStyle(.page(indexDisplayMode: .never))
      .ignoresSafeArea()
      .simultaneousGesture(
        MagnificationGesture()
          .onChanged { v in
            let nextZoom = min(4, max(1, baseZoom * v))
            zoom = nextZoom
            pan =
              nextZoom > 1.01
              ? WA2CgViewMath.clampPanOffset(
                pan: pan, zoom: nextZoom, viewportSize: viewportSize)
              : .zero
          }
          .onEnded { _ in
            baseZoom = zoom
            if zoom <= 1.01 {
              resetZoom()
            } else {
              pan = WA2CgViewMath.clampPanOffset(
                pan: pan, zoom: zoom, viewportSize: viewportSize)
              basePan = pan
            }
          }
      )
      .simultaneousGesture(
        DragGesture(minimumDistance: 2)
          .onChanged { v in
            guard zoom > 1.01 else { return }
            let raw = CGSize(
              width: basePan.width + v.translation.width,
              height: basePan.height + v.translation.height)
            pan = WA2CgViewMath.clampPanOffset(
              pan: raw, zoom: zoom, viewportSize: viewportSize)
          }
          .onEnded { _ in
            pan = WA2CgViewMath.clampPanOffset(
              pan: pan, zoom: zoom, viewportSize: viewportSize)
            basePan = pan
          },
        including: zoom > 1.01 ? .all : .subviews
      )
      .onTapGesture(count: 2) {
        withAnimation(.easeInOut(duration: 0.2)) {
          if zoom > 1.01 {
            resetZoom()
          } else {
            zoom = 2
            baseZoom = 2
            pan = .zero
            basePan = .zero
          }
        }
      }
      .onTapGesture {
        if zoom <= 1.01 && variations.count > 1 {
          withAnimation { index = (index + 1) % variations.count }
        } else {
          chrome.toggle()
        }
      }
      .onChange(of: index) { resetZoom() }
      .onChange(of: zoom) { _, newZoom in
        if newZoom <= 1.01 {
          pan = .zero
          basePan = .zero
        } else {
          pan = WA2CgViewMath.clampPanOffset(
            pan: pan, zoom: newZoom, viewportSize: viewportSize)
        }
      }
      if chrome {
        VStack {
          HStack {
            Text("\(index + 1) / \(variations.count)")
              .font(.system(size: 14, weight: .bold, design: .rounded)).foregroundStyle(.white)
              .padding(.horizontal, 12).padding(.vertical, 6)
              .background(Capsule().fill(Color.black.opacity(0.6)))
            Spacer()
            Button(action: onClose) {
              Image(systemName: "xmark").font(.system(size: 16, weight: .bold)).foregroundStyle(
                .white
              )
              .frame(width: 40, height: 40).background(Circle().fill(Color.black.opacity(0.6)))
            }
            .accessibilityLabel(L10n.tr(.close))
          }
          Spacer()
        }
        .padding(16)
      }
    }
    .onAppear { index = min(max(0, start), max(0, variations.count - 1)) }
    .gesture(
      DragGesture(minimumDistance: 30).onEnded { v in
        if zoom <= 1.01 && v.translation.height > 120 && abs(v.translation.width) < 80 { onClose() }
      }
    )
    .statusBarHidden(true)
  }

  private func resetZoom() {
    zoom = 1
    baseZoom = 1
    pan = .zero
    basePan = .zero
  }
}
