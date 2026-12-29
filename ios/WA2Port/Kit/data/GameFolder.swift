// Copyright 2026 Google LLC
//
// File-system locations and the game-data folder (security-scoped bookmark to a
// folder picked with `fileImporter`, or the sandbox `Documents/wa2`).

import Foundation

/// Well-known app paths. Everything private lives under Application Support.
public enum AppPaths {
  public static var appSupport: URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    let dir = base.appendingPathComponent("WA2Port", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  public static var documents: URL {
    FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
  }

  public static var settingsFile: URL { appSupport.appendingPathComponent("settings.json") }
  public static var systemFile: URL { appSupport.appendingPathComponent("system.json") }
  public static var syncStateFile: URL { appSupport.appendingPathComponent("sync_state.json") }
  public static var webdavSyncStateFile: URL {
    appSupport.appendingPathComponent("sync_state_webdav.json")
  }

  public static var savesDir: URL {
    let dir = appSupport.appendingPathComponent("saves", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  public static var savesConflictsDir: URL {
    let dir = appSupport.appendingPathComponent("saves_conflicts", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  /// Sandbox game folder (`Documents/wa2`, visible in the Files app).
  public static var sandboxGameDir: URL {
    documents.appendingPathComponent("wa2", isDirectory: true)
  }

  /// Offline AI explanation pack location.
  public static var aiPackFile: URL {
    documents.appendingPathComponent("ai_pack", isDirectory: true)
      .appendingPathComponent("wa2-ai-pack-v1.wa2ai")
  }

  /// Creates `Documents/wa2` and `Documents/ai_pack` so they show up in Files.
  public static func ensureDocumentFolders() {
    let fm = FileManager.default
    try? fm.createDirectory(at: sandboxGameDir, withIntermediateDirectories: true)
    try? fm.createDirectory(
      at: aiPackFile.deletingLastPathComponent(), withIntermediateDirectories: true)
  }
}

/// Where the active game data comes from.
public enum GameFolderSource: Equatable, Sendable {
  case picked(URL)
  case sandbox(URL)

  public var url: URL {
    switch self {
    case .picked(let u), .sandbox(let u): return u
    }
  }

  public var label: String {
    switch self {
    case .picked: return L10n.tr(.folderPickedLabel)
    case .sandbox: return L10n.tr(.folderSandboxLabel)
    }
  }
}

/// One row of the preflight checklist.
public struct PreflightRow: Identifiable, Sendable {
  public let id: String
  public let title: String
  public let detail: String
  public let required: Bool
  public let present: Bool
}

/// Persists the picked folder as a security-scoped bookmark and keeps it open.
@MainActor
public final class GameFolderManager {
  private static let bookmarkKey = "wa2port.gameFolderBookmark"
  private let defaults: UserDefaults
  private var accessed: URL?

  public init(defaults: UserDefaults = .standard) {
    self.defaults = defaults
  }

  public var hasBookmark: Bool { defaults.data(forKey: Self.bookmarkKey) != nil }

  /// Stores [url] (from `fileImporter`) as the game folder. Returns false if unreadable.
  @discardableResult
  public func remember(pickedURL url: URL) -> Bool {
    let scoped = url.startAccessingSecurityScopedResource()
    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
    guard
      let data = try? url.bookmarkData(
        options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
    else { return false }
    defaults.set(data, forKey: Self.bookmarkKey)
    return true
  }

  public func forgetBookmark() {
    releaseAccess()
    defaults.removeObject(forKey: Self.bookmarkKey)
  }

  /// Resolves the bookmark (refreshing stale ones) and starts security-scoped access.
  public func resolveBookmark() -> URL? {
    guard let data = defaults.data(forKey: Self.bookmarkKey) else { return nil }
    var stale = false
    guard
      let url = try? URL(
        resolvingBookmarkData: data, options: [], relativeTo: nil, bookmarkDataIsStale: &stale)
    else { return nil }
    if accessed != url {
      releaseAccess()
      if url.startAccessingSecurityScopedResource() { accessed = url }
    }
    if stale,
      let fresh = try? url.bookmarkData(
        options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
    {
      defaults.set(fresh, forKey: Self.bookmarkKey)
    }
    return url
  }

  private func releaseAccess() {
    accessed?.stopAccessingSecurityScopedResource()
    accessed = nil
  }

  /// Candidate sources in priority order: picked folder, then `Documents/wa2`.
  public func candidates() -> [GameFolderSource] {
    var out: [GameFolderSource] = []
    if let u = resolveBookmark() { out.append(.picked(u)) }
    out.append(.sandbox(AppPaths.sandboxGameDir))
    return out
  }

  /// First candidate holding a valid install (script.pak or ck-gal.pak), else nil.
  public func firstValid() -> (GameFolderSource, WA2Assets)? {
    for c in candidates() {
      let a = WA2Assets(rootPath: c.url.path)
      if a.isValid { return (c, a) }
    }
    return nil
  }

  /// Builds the preflight checklist from the archive scan.
  public static func preflightRows(_ assets: WA2Assets?) -> [PreflightRow] {
    let paks = assets?.preflight() ?? []
    func find(_ name: String) -> WA2PakInfo? {
      paks.first { $0.fileName.caseInsensitiveCompare(name) == .orderedSame }
    }
    func detail(_ p: WA2PakInfo?) -> String {
      guard let p else { return L10n.tr(.pakMissing) }
      let size = ByteCountFormatter.string(fromByteCount: p.bytes, countStyle: .file)
      return L10n.tr(.pakDetailFormat, p.kind, p.entries, size, p.inIC ? " · IC/" : "")
    }
    var rows: [PreflightRow] = []
    let script = find("script.pak")
    let ckgal = find("ck-gal.pak")
    rows.append(
      PreflightRow(
        id: "script", title: "script.pak (\(L10n.tr(.pakDescScriptJp)))", detail: detail(script),
        required: ckgal == nil, present: script != nil))
    rows.append(
      PreflightRow(
        id: "ck-gal", title: "ck-gal.pak (\(L10n.tr(.pakDescScriptCn)))", detail: detail(ckgal),
        required: script == nil, present: ckgal != nil))
    let required: [(String, L10nKey)] = [
      ("bak.pak", .pakDescBak), ("grp.pak", .pakDescGrp), ("char.pak", .pakDescChar),
      ("BGM.PAK", .pakDescBgm), ("SE.PAK", .pakDescSe),
    ]
    for (n, key) in required {
      let p = find(n)
      rows.append(
        PreflightRow(
          id: n, title: "\(n) (\(L10n.tr(key)))", detail: detail(p), required: true,
          present: p != nil
        ))
    }
    let fnt = find("fnt.pak")
    let fon = find("fon.pak")
    rows.append(
      PreflightRow(
        id: "font", title: "fnt.pak / fon.pak (\(L10n.tr(.pakDescFont)))",
        detail: [fnt.map { "fnt " + detail($0) }, fon.map { "fon " + detail($0) }].compactMap { $0 }
          .joined(separator: "  ").ifEmpty(L10n.tr(.pakMissing)),
        required: false, present: fnt != nil || fon != nil))
    let voice = find("VOICE.PAK")
    rows.append(
      PreflightRow(
        id: "voice", title: "VOICE.PAK (\(L10n.tr(.pakDescVoice)))", detail: detail(voice),
        required: false, present: voice != nil))
    let movies = paks.filter {
      $0.fileName.lowercased().hasPrefix("mv") && $0.fileName.lowercased().hasSuffix(".pak")
    }
    rows.append(
      PreflightRow(
        id: "mv", title: "mv*.pak (\(L10n.tr(.pakDescMovies)))",
        detail: movies.isEmpty
          ? L10n.tr(.pakOptionalMissing) : movies.map(\.fileName).joined(separator: ", "),
        required: false, present: !movies.isEmpty))
    let ic = paks.contains { $0.inIC }
    rows.append(
      PreflightRow(
        id: "ic", title: "IC/ (\(L10n.tr(.pakDescIc)))",
        detail: ic ? L10n.tr(.pakIcFound, paks.filter(\.inIC).count) : L10n.tr(.pakOptionalMissing),
        required: false, present: ic))
    return rows
  }
}

extension String {
  func ifEmpty(_ fallback: String) -> String { isEmpty ? fallback : self }
}
