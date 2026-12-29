// Copyright 2026 Google LLC
//
// Scene Replay (24 slots via 9999.bnr): `tv%06d.tga` thumbnails, JP + CN titles,
// heroine and chapter labels; launching starts `startReplaySlot:`.

import SwiftUI

public struct SceneReplayScreen: View {
  let assets: WA2Assets
  let system: WA2SystemData
  @ObservedObject var settingsStore: SettingsStore
  let onLaunch: (Int) -> Void
  let onClose: () -> Void

  @StateObject private var cache: AssetImageCacheHolder
  @State private var entries: [WA2ReplayEntry] = []
  @State private var thumbs: [Int: String] = [:]

  public init(
    assets: WA2Assets, system: WA2SystemData, settingsStore: SettingsStore,
    onLaunch: @escaping (Int) -> Void,
    onClose: @escaping () -> Void
  ) {
    self.assets = assets
    self.system = system
    self.settingsStore = settingsStore
    self.onLaunch = onLaunch
    self.onClose = onClose
    _cache = StateObject(wrappedValue: AssetImageCacheHolder(assets: assets))
  }

  private var showAll: Bool { settingsStore.settings.galleryShowAll }

  public var body: some View {
    let unlocked = entries.filter { $0.isUnlocked(in: system) }.count
    VStack(spacing: 0) {
      GalleryHeader(
        title: L10n.tr(.replayGalleryTitle), subtitle: "\(unlocked) / \(entries.count)",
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
      ScrollView {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 250), spacing: 12)], spacing: 12) {
          ForEach(entries, id: \.slot) { e in
            cell(e)
          }
        }
        .padding(14)
      }
    }
    .background(Theme.background)
    .onAppear(perform: loadEntries)
  }

  private func loadEntries() {
    guard entries.isEmpty else { return }
    let list = WA2Gallery.replayEntries()
    entries = list
    let assets = self.assets
    DispatchQueue.global(qos: .userInitiated).async {
      var map: [Int: String] = [:]
      for e in list {
        if assets.exists(inDir: "grp", name: e.thumbFile) {
          map[e.slot] = e.thumbFile
        } else if assets.exists(inDir: "grp", name: e.cgFile) {
          map[e.slot] = e.cgFile
        }
      }
      DispatchQueue.main.async { thumbs = map }
    }
  }

  @ViewBuilder
  private func cell(_ e: WA2ReplayEntry) -> some View {
    let isUnlocked = e.isUnlocked(in: system)
    let launchable = isUnlocked || showAll
    VStack(alignment: .leading, spacing: 6) {
      ZStack(alignment: .topLeading) {
        if launchable, let t = thumbs[e.slot] {
          ArchiveImage(cache: cache.cache, dir: "grp", name: t, maxWidth: 400)
        } else {
          Rectangle().fill(Color.white.opacity(0.05))
            .overlay(
              Image(systemName: launchable ? "photo" : "lock.fill").font(.system(size: 22))
                .foregroundStyle(.white.opacity(0.3)))
        }
        Text(String(format: "#%02d · %@", e.slot, L10n.replayCategoryLabel(e.category)))
          .font(.system(size: 11, weight: .bold, design: .rounded)).foregroundStyle(.white)
          .padding(.horizontal, 7).padding(.vertical, 3)
          .background(Capsule().fill(Color.black.opacity(0.6)))
          .padding(6)
      }
      .aspectRatio(272.0 / 160.0, contentMode: .fit)
      .clipShape(RoundedRectangle(cornerRadius: 8))
      if launchable {
        if L10n.currentLanguage == .zh {
          Text(e.titleCn.isEmpty ? e.titleJp : e.titleCn).font(.system(size: 14, weight: .semibold))
            .foregroundStyle(.white)
            .lineLimit(1)
          Text("\(e.titleJp)  ·  \(e.heroineCn.isEmpty ? e.heroineJp : e.heroineCn)")
            .font(.system(size: 11)).foregroundStyle(.white.opacity(0.6)).lineLimit(1)
        } else {
          Text(e.titleJp).font(.system(size: 14, weight: .semibold))
            .foregroundStyle(.white)
            .lineLimit(1)
          Text(e.heroineJp)
            .font(.system(size: 11)).foregroundStyle(.white.opacity(0.6)).lineLimit(1)
        }
      } else {
        Text("？？？").font(.system(size: 14, weight: .semibold)).foregroundStyle(.white.opacity(0.5))
        Text(L10n.tr(.replayLocked)).font(.system(size: 11)).foregroundStyle(.white.opacity(0.4))
      }
    }
    .padding(8)
    .background(
      RoundedRectangle(cornerRadius: 10).fill(Color.white.opacity(0.05))
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.white.opacity(0.1)))
    )
    .opacity(launchable ? 1 : 0.55)
    .contentShape(Rectangle())
    .onTapGesture { if launchable { onLaunch(e.slot) } }
  }
}
