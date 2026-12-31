import Foundation

/// Native-only WA2 game asset root resolver on iOS (`Documents/wa2` + legacy
/// `UserDefaults["wa2port.gameFolderBookmark"]` security-scoped bookmark).
///
/// Never allows JS to specify an arbitrary directory path. All child resolutions canonicalize
/// symlinks and verify strict trailing-slash prefix containment inside the resolved allowlist root.
public final class Wa2AssetRootResolver: @unchecked Sendable {
  public static let bookmarkKey = "wa2port.gameFolderBookmark"

  public struct ResolvedRoot: Sendable {
    public let url: URL
    public let source: String  // "bookmark" | "documents"
    public let displayLabel: String
  }

  public struct ResourceListItem: Sendable {
    public let name: String
    public let lowerName: String
    public let isDirectory: Bool
    public let size: Int64
  }

  private let lock = NSLock()
  private let defaults: UserDefaults
  private var accessedBookmarkURL: URL?
  private var cachedActiveRoot: ResolvedRoot?
  private var hasCachedActiveRoot = false
  private var cachedAllowedRoots: [URL]?

  public init(defaults: UserDefaults = .standard) {
    self.defaults = defaults
    Self.ensureSandboxFolders()
  }

  deinit {
    releaseBookmarkAccess()
  }

  public static var documentsGameDir: URL {
    let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    return docs.appendingPathComponent("wa2", isDirectory: true)
  }

  /// Creates `Documents/wa2` so users can drop game files via the iOS Files app.
  public static func ensureSandboxFolders() {
    let fm = FileManager.default
    let docs = fm.urls(for: .documentDirectory, in: .userDomainMask)[0]
    try? fm.createDirectory(
      at: docs.appendingPathComponent("wa2", isDirectory: true),
      withIntermediateDirectories: true)
  }

  /// Clears cached active and allowed asset roots (called after folder import or bookmark changes).
  public func invalidateCache() {
    lock.lock()
    cachedActiveRoot = nil
    hasCachedActiveRoot = false
    cachedAllowedRoots = nil
    lock.unlock()
  }

  @discardableResult
  public func rememberBookmark(for url: URL) -> Bool {
    let scoped = url.startAccessingSecurityScopedResource()
    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
    guard
      let data = try? url.bookmarkData(
        options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
    else { return false }
    defaults.set(data, forKey: Self.bookmarkKey)
    invalidateCache()
    return true
  }

  public func resolveBookmarkURL() -> URL? {
    lock.lock()
    defer { lock.unlock() }
    guard let data = defaults.data(forKey: Self.bookmarkKey) else { return nil }
    var stale = false
    guard
      let url = try? URL(
        resolvingBookmarkData: data, options: [], relativeTo: nil, bookmarkDataIsStale: &stale)
    else { return nil }
    if accessedBookmarkURL != url {
      accessedBookmarkURL?.stopAccessingSecurityScopedResource()
      accessedBookmarkURL = nil
      if url.startAccessingSecurityScopedResource() {
        accessedBookmarkURL = url
      }
    }
    if stale,
      let fresh = try? url.bookmarkData(
        options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
    {
      defaults.set(fresh, forKey: Self.bookmarkKey)
    }
    return url
  }

  public func releaseBookmarkAccess() {
    lock.lock()
    accessedBookmarkURL?.stopAccessingSecurityScopedResource()
    accessedBookmarkURL = nil
    cachedActiveRoot = nil
    hasCachedActiveRoot = false
    cachedAllowedRoots = nil
    lock.unlock()
  }

  /// Allowlist of roots permitted for `/_wa2_asset_/` Range serving: `Documents/wa2` plus any active
  /// security-scoped bookmark URL. Cached in memory until `invalidateCache()`.
  public func allowedAssetRoots(refresh: Bool = false) -> [URL] {
    if !refresh {
      lock.lock()
      let cached = cachedAllowedRoots
      lock.unlock()
      if let cached { return cached }
    }
    var roots: [URL] = []
    if let bookmarked = resolveBookmarkURL() {
      roots.append(bookmarked.resolvingSymlinksInPath())
    }
    roots.append(Self.documentsGameDir.resolvingSymlinksInPath())
    lock.lock()
    cachedAllowedRoots = roots
    lock.unlock()
    return roots
  }

  /// Resolves active root in priority order: bookmarked folder -> `Documents/wa2`.
  /// Prefers a full WA2 install (`script.pak` / `ck-gal.pak`); falls back to a non-empty folder
  /// so M0 spike probes (e.g. `spike_sparse.bin`) work before full game data import.
  /// Cached in memory to avoid disk enumeration / UserDefaults work on hot Range requests.
  public func resolveActiveRoot(refresh: Bool = false) -> ResolvedRoot? {
    if !refresh {
      lock.lock()
      let hit = hasCachedActiveRoot
      let cached = cachedActiveRoot
      lock.unlock()
      if hit { return cached }
    }

    let bookmarked = resolveBookmarkURL()
    let docs = Self.documentsGameDir
    let resolved: ResolvedRoot?

    if let bookmarked, isValidWa2Dir(bookmarked) {
      resolved = ResolvedRoot(
        url: bookmarked, source: "bookmark", displayLabel: bookmarked.lastPathComponent)
    } else if isValidWa2Dir(docs) {
      resolved = ResolvedRoot(url: docs, source: "documents", displayLabel: "Documents/wa2")
    } else if let bookmarked, hasAnyFile(bookmarked) {
      resolved = ResolvedRoot(
        url: bookmarked, source: "bookmark", displayLabel: bookmarked.lastPathComponent)
    } else if hasAnyFile(docs) {
      resolved = ResolvedRoot(url: docs, source: "documents", displayLabel: "Documents/wa2")
    } else {
      resolved = nil
    }

    var roots: [URL] = []
    if let bookmarked { roots.append(bookmarked.resolvingSymlinksInPath()) }
    roots.append(docs.resolvingSymlinksInPath())

    lock.lock()
    cachedActiveRoot = resolved
    hasCachedActiveRoot = (resolved != nil)
    cachedAllowedRoots = roots
    lock.unlock()
    return resolved
  }

  /// Resolves a relative `/_wa2_asset_/<relPath>` file inside the active root, enforcing symlink
  /// resolution (`resolvingSymlinksInPath()` + POSIX `realpath`) and a strict trailing-slash
  /// prefix check against the allowlist (`Documents/wa2` + active bookmark).
  public func resolveAllowedAssetFile(relativePath: String, dataRoot: URL?) -> String? {
    guard !relativePath.isEmpty,
      !CapacitorFilesystem.hasUnsafePathSyntax(relativePath)
    else { return nil }
    guard let active = resolveActiveRoot() else { return nil }

    var clean = relativePath
    while clean.hasPrefix("/") { clean.removeFirst() }
    guard !clean.isEmpty else { return nil }

    let candidate = active.url.appendingPathComponent(clean)
    return CapacitorFilesystem.isAllowedServedPath(
      candidate.path,
      dataRoot: dataRoot,
      allowedRoots: allowedAssetRoots()
    )
  }

  public func listResources(subdir: String?, dataRoot: URL?) throws -> [ResourceListItem] {
    guard let active = resolveActiveRoot() else { return [] }
    let trimmed = (subdir ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if !trimmed.isEmpty {
      try CapacitorFilesystem.validatePathSyntax(trimmed, original: trimmed)
    }
    let rootCanon = CapacitorFilesystem.canonicalPath(of: active.url.resolvingSymlinksInPath())
    guard let rootCanon else {
      throw CapacitorPluginError("Resource root unavailable", code: "OS-PLUG-FILE-0005")
    }

    let dirURL: URL
    if trimmed.isEmpty {
      dirURL = active.url
    } else {
      var rel = trimmed
      while rel.hasPrefix("/") { rel.removeFirst() }
      let candidate = active.url.appendingPathComponent(rel)
      guard
        let canon = CapacitorFilesystem.canonicalPath(of: candidate.resolvingSymlinksInPath()),
        CapacitorFilesystem.isContained(canon, within: rootCanon, strict: true),
        !CapacitorFilesystem.isInsideVibeOTA(canon, dataRoot: dataRoot),
        !CapacitorFilesystem.isInsideLibraryPreferences(canon)
      else {
        throw CapacitorPluginError("Subdirectory outside resource root", code: "OS-PLUG-FILE-0005")
      }
      dirURL = URL(fileURLWithPath: canon)
    }

    let fm = FileManager.default
    let names = try fm.contentsOfDirectory(atPath: dirURL.path).sorted()
    var out: [ResourceListItem] = []
    for name in names {
      let child = dirURL.appendingPathComponent(name)
      guard let canon = CapacitorFilesystem.canonicalPath(of: child.resolvingSymlinksInPath()),
        CapacitorFilesystem.isContained(canon, within: rootCanon, strict: true),
        !CapacitorFilesystem.isInsideVibeOTA(canon, dataRoot: dataRoot),
        !CapacitorFilesystem.isInsideLibraryPreferences(canon)
      else { continue }
      guard let attrs = try? fm.attributesOfItem(atPath: canon) else { continue }
      let isDir = (attrs[.type] as? FileAttributeType) == .typeDirectory
      let size = (attrs[.size] as? NSNumber)?.int64Value ?? 0
      out.append(
        ResourceListItem(
          name: name, lowerName: name.lowercased(), isDirectory: isDir, size: isDir ? 0 : size))
    }
    return out
  }

  private func isValidWa2Dir(_ url: URL) -> Bool {
    guard let names = try? FileManager.default.contentsOfDirectory(atPath: url.path) else {
      return false
    }
    return names.contains { name in
      let l = name.lowercased()
      return l == "script.pak" || l == "ck-gal.pak"
    }
  }

  private func hasAnyFile(_ url: URL) -> Bool {
    let fm = FileManager.default
    guard let names = try? fm.contentsOfDirectory(atPath: url.path) else { return false }
    for name in names where !name.hasPrefix(".") {
      var isDir: ObjCBool = false
      let full = url.appendingPathComponent(name).path
      if fm.fileExists(atPath: full, isDirectory: &isDir), !isDir.boolValue {
        return true
      }
    }
    return false
  }
}
