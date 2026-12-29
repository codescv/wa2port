// Copyright 2026 Google LLC
//
// BGM Gallery jukebox (63 tracks, Page 1 IC / Page 2 CC·Coda). Plays the
// effective track id (`_A` intro once, then `_B` gapless loop, or the single
// file); locked tracks are greyed unless show-all is on.

import SwiftUI

public struct BgmGalleryScreen: View {
  let assets: WA2Assets
  let system: WA2SystemData
  @ObservedObject var audio: AudioEngine
  @ObservedObject var settingsStore: SettingsStore
  let onClose: () -> Void

  @State private var tracks: [WA2BgmTrack] = []
  @State private var page = 0
  @State private var playingSlot: Int?
  @State private var missing: Int?

  public init(
    assets: WA2Assets, system: WA2SystemData, audio: AudioEngine, settingsStore: SettingsStore,
    onClose: @escaping () -> Void
  ) {
    self.assets = assets
    self.system = system
    self.audio = audio
    self.settingsStore = settingsStore
    self.onClose = onClose
  }

  private var showAll: Bool { settingsStore.settings.galleryShowAll }

  public var body: some View {
    let unlocked = tracks.filter { $0.isUnlocked(in: system) }.count
    VStack(spacing: 0) {
      GalleryHeader(
        title: L10n.tr(.bgmGalleryTitle), subtitle: "\(unlocked) / \(tracks.count)", onClose: close
      ) {
        if playingSlot != nil {
          Button {
            audio.stopBgm(fadeMs: 600)
            playingSlot = nil
          } label: {
            Label(L10n.tr(.stop), systemImage: "stop.fill").font(
              .system(size: 14, weight: .semibold)
            )
              .foregroundStyle(.white).padding(.horizontal, 12).padding(.vertical, 7)
              .background(Capsule().fill(Color.white.opacity(0.12)))
          }
        }
      }
      Picker(L10n.tr(.bgmPagePicker), selection: $page) {
        Text(L10n.tr(.bgmPage1)).tag(0)
        Text(L10n.tr(.bgmPage2)).tag(1)
      }
      .pickerStyle(.segmented)
      .padding(.horizontal, 16)
      .padding(.bottom, 8)
      ScrollView {
        LazyVStack(spacing: 8) {
          ForEach(tracks.filter { $0.page == page }, id: \.slot) { t in
            row(t)
          }
        }
        .padding(14)
      }
    }
    .background(Theme.background)
    .onAppear {
      WA2Gallery.applyBgmAutoUnlocks(system)
      if tracks.isEmpty { tracks = WA2Gallery.bgmTracks() }
    }
    .onChange(of: audio.currentBgm) {
      if audio.currentBgm.isEmpty { playingSlot = nil }
    }
  }

  private func close() {
    audio.stopBgm(fadeMs: 500)
    onClose()
  }

  @ViewBuilder
  private func row(_ t: WA2BgmTrack) -> some View {
    let isUnlocked = t.isUnlocked(in: system)
    let playable = isUnlocked || showAll
    let playing = playingSlot == t.slot
    HStack(spacing: 12) {
      Text(String(format: "#%02d", t.slot)).font(
        .system(size: 13, weight: .bold, design: .monospaced)
      )
      .foregroundStyle(playing ? Theme.gold : .white.opacity(0.6))
      .frame(width: 40)
      VStack(alignment: .leading, spacing: 3) {
        Text(playable ? t.title : "？？？").font(.system(size: 15, weight: .semibold)).foregroundStyle(
          .white
        )
        .lineLimit(2)
        if playable && !t.credits.isEmpty {
          Text(t.credits).font(.system(size: 11)).foregroundStyle(.white.opacity(0.55)).lineLimit(2)
        }
        if missing == t.slot {
          Text(L10n.tr(.bgmMissingTrack)).font(.system(size: 11)).foregroundStyle(Theme.danger)
        }
      }
      Spacer()
      Image(
        systemName: playable ? (playing ? "speaker.wave.2.fill" : "play.circle.fill") : "lock.fill"
      )
      .font(.system(size: 22))
      .foregroundStyle(playing ? Theme.gold : .white.opacity(playable ? 0.85 : 0.3))
    }
    .padding(12)
    .background(
      RoundedRectangle(cornerRadius: 10).fill(Color.white.opacity(playing ? 0.12 : 0.05))
        .overlay(
          RoundedRectangle(cornerRadius: 10).stroke(
            playing ? Theme.gold.opacity(0.6) : Color.white.opacity(0.1)))
    )
    .opacity(playable ? 1 : 0.5)
    .contentShape(Rectangle())
    .onTapGesture { if playable { play(t) } }
  }

  private func play(_ t: WA2BgmTrack) {
    let id = t.effectiveBgmId(in: system)
    let slot = t.slot
    playingSlot = slot
    missing = nil
    let assets = self.assets
    let posix = Locale(identifier: "en_US_POSIX")
    let a = String(format: "BGM_%03d_A.OGG", locale: posix, id)
    let b = String(format: "BGM_%03d_B.OGG", locale: posix, id)
    let single = String(format: "BGM_%03d.OGG", locale: posix, id)
    DispatchQueue.global(qos: .userInitiated).async {
      var intro = ""
      var loop = ""
      if assets.audioData(inGroup: "BGM", name: b) != nil {
        loop = b
        if assets.audioData(inGroup: "BGM", name: a) != nil { intro = a }
      } else if assets.audioData(inGroup: "BGM", name: single) != nil {
        loop = single
      }
      DispatchQueue.main.async {
        guard playingSlot == slot else { return }
        if loop.isEmpty {
          missing = slot
          playingSlot = nil
          return
        }
        audio.playBgm(intro: intro, loop: loop, volume: 255, fadeMs: 300)
      }
    }
  }
}
