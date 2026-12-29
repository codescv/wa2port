// Copyright 2026 Google LLC
//
// Save / Load grid: auto + quick + 36 user slots with thumbnails, preview text,
// 🔒 lock and 🗑 delete (with confirmation). Used in-game and from the title.

import SwiftUI

public enum SaveLoadMode {
  case save
  case load
}

public struct SaveLoadView: View {
  let saves: SaveStore
  let mode: SaveLoadMode
  /// Returns true when the save succeeded.
  let onSave: (Int) -> Bool
  let onLoad: (Int) -> Void

  @ObservedObject private var l10n = L10nStore.shared
  @State private var metas: [Int: SlotMeta] = [:]
  @State private var confirmOverwrite: Int?
  @State private var confirmDelete: Int?
  @State private var loaded = false

  public init(
    saves: SaveStore, mode: SaveLoadMode, onSave: @escaping (Int) -> Bool,
    onLoad: @escaping (Int) -> Void
  ) {
    self.saves = saves
    self.mode = mode
    self.onSave = onSave
    self.onLoad = onLoad
  }

  private var slots: [Int] {
    mode == .save
      ? [SaveStore.quickSlot] + Array(1...SaveStore.slotCount) : SaveStore.continuableSlots
  }

  public var body: some View {
    ScrollView {
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 260), spacing: 12)], spacing: 12) {
        ForEach(slots, id: \.self) { slot in
          slotCard(slot)
        }
      }
      .padding(14)
    }
    .onAppear(perform: refresh)
    .onReceive(saves.didChange) { _ in refresh() }
    .confirmationDialog(
      L10n.tr(.saveConfirmOverwriteTitle),
      isPresented: Binding(
        get: { confirmOverwrite != nil }, set: { if !$0 { confirmOverwrite = nil } }),
      titleVisibility: .visible
    ) {
      Button(L10n.tr(.saveConfirmOverwriteAction), role: .destructive) {
        if let s = confirmOverwrite { doSave(s) }
        confirmOverwrite = nil
      }
      Button(L10n.tr(.cancel), role: .cancel) { confirmOverwrite = nil }
    }
    .confirmationDialog(
      L10n.tr(.saveConfirmDeleteTitle),
      isPresented: Binding(get: { confirmDelete != nil }, set: { if !$0 { confirmDelete = nil } }),
      titleVisibility: .visible
    ) {
      Button(L10n.tr(.delete), role: .destructive) {
        if let s = confirmDelete {
          saves.delete(s)
          refresh()
        }
        confirmDelete = nil
      }
      Button(L10n.tr(.cancel), role: .cancel) { confirmDelete = nil }
    }
  }

  private func refresh() {
    let store = saves
    DispatchQueue.global(qos: .userInitiated).async {
      let m = store.listMeta()
      DispatchQueue.main.async {
        metas = m
        loaded = true
      }
    }
  }

  private func doSave(_ slot: Int) {
    if onSave(slot) { refresh() }
  }

  private func tap(_ slot: Int) {
    let meta = metas[slot]
    switch mode {
    case .save:
      if meta?.locked == true || saves.isLocked(slot) { return }
      if meta != nil { confirmOverwrite = slot } else { doSave(slot) }
    case .load:
      if meta != nil { onLoad(slot) }
    }
  }

  @ViewBuilder
  private func slotCard(_ slot: Int) -> some View {
    let meta = metas[slot]
    let locked = meta?.locked ?? saves.isLocked(slot)
    let disabled = (mode == .load && meta == nil) || (mode == .save && locked)
    HStack(spacing: 10) {
      ZStack {
        if let img = meta?.thumbnail {
          Image(uiImage: img).resizable().aspectRatio(16 / 9, contentMode: .fill)
        } else {
          Rectangle().fill(Color.white.opacity(0.06))
            .overlay(
              Text(meta == nil ? L10n.tr(.saveEmptyBadge) : L10n.tr(.saveNoThumb)).font(.caption)
                .foregroundStyle(.white.opacity(0.4)))
        }
      }
      .frame(width: 112, height: 63)
      .clipShape(RoundedRectangle(cornerRadius: 6))
      VStack(alignment: .leading, spacing: 3) {
        HStack {
          Text(SaveStore.slotLabel(slot)).font(.system(size: 13, weight: .bold)).foregroundStyle(
            Theme.accent)
          Spacer()
          if let meta, slot >= 0 {
            Button {
              saves.setLocked(slot, !meta.locked)
              refresh()
            } label: {
              Text(meta.locked ? "🔒" : "🔓").font(.system(size: 15))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(meta.locked ? L10n.tr(.saveUnlock) : L10n.tr(.saveLock))
            if !meta.locked {
              Button {
                confirmDelete = slot
              } label: {
                Text("🗑").font(.system(size: 15))
              }
              .buttonStyle(.plain)
              .accessibilityLabel(L10n.tr(.delete))
            }
          }
        }
        if let meta {
          Text(Self.date(meta.timestamp)).font(.system(size: 11)).foregroundStyle(
            .white.opacity(0.55))
          Text(meta.previewCn.isEmpty ? meta.previewJp : meta.previewCn)
            .font(.system(size: 12)).foregroundStyle(.white.opacity(0.9)).lineLimit(2)
        } else {
          Text(mode == .save ? L10n.tr(.saveTapToSave) : L10n.tr(.saveEmptyRow))
            .font(.system(size: 12)).foregroundStyle(.white.opacity(0.4))
        }
      }
      Spacer(minLength: 0)
    }
    .padding(8)
    .background(
      RoundedRectangle(cornerRadius: 10).fill(Color.white.opacity(0.06))
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.white.opacity(0.12)))
    )
    .opacity(disabled ? 0.5 : 1)
    .contentShape(Rectangle())
    .onTapGesture { if !disabled { tap(slot) } }
  }

  /// One shared formatter (creating a DateFormatter per slot per render is
  /// expensive and stalls scrolling of the slot list).
  private static let dateFormatter: DateFormatter = {
    let f = DateFormatter()
    f.dateFormat = "yyyy/MM/dd HH:mm"
    return f
  }()

  private static func date(_ ms: Int64) -> String {
    dateFormatter.string(from: Date(timeIntervalSince1970: Double(ms) / 1000))
  }
}
