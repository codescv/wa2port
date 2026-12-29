// Copyright 2026 Google LLC

import CryptoKit
import Foundation
import UIKit

/// MD5 hashing helper for comparing local files against Google Drive's `md5Checksum`.
public enum SyncHashing {
  public static func md5Hex(_ data: Data) -> String {
    Insecure.MD5.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }
}

/// Wire schema for `WA2Port Sync/saves/locks.json` (shared 100% with Android).
public struct SyncLocksPayload: Codable, Equatable, Sendable {
  public var version: Int
  public var updatedAtMs: Int64
  public var lockedSlots: [Int]

  public init(version: Int = 1, updatedAtMs: Int64, lockedSlots: [Int]) {
    self.version = version
    self.updatedAtMs = updatedAtMs
    self.lockedSlots = Array(Set(lockedSlots.filter { $0 >= 0 && $0 <= SaveStore.slotCount }))
      .sorted()
  }

  /// Deterministic compact JSON encoding matching Android's wire format:
  /// `{"version":1,"updatedAtMs":<epochMs>,"lockedSlots":[0,1,...]}`
  public func encodeDeterministic() -> Data {
    let slots = lockedSlots.map(String.init).joined(separator: ",")
    let json = "{\"version\":\(version),\"updatedAtMs\":\(updatedAtMs),\"lockedSlots\":[\(slots)]}"
    return Data(json.utf8)
  }

  public static func decode(_ data: Data) -> SyncLocksPayload? {
    guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      return nil
    }
    let version = (obj["version"] as? NSNumber)?.intValue ?? 1
    let updatedAtMs = (obj["updatedAtMs"] as? NSNumber)?.int64Value ?? 0
    let rawSlots = obj["lockedSlots"] as? [Any] ?? []
    var slots: [Int] = []
    for item in rawSlots {
      if let num = item as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() {
        let s = num.intValue
        if s >= 0 && s <= SaveStore.slotCount {
          slots.append(s)
        }
      }
    }
    return SyncLocksPayload(version: version, updatedAtMs: updatedAtMs, lockedSlots: slots)
  }
}

/// Per-file baseline entry persisted in `Application Support/WA2Port/sync_state.json`.
public struct SyncFileBaseline: Codable, Equatable, Sendable {
  public var baseMd5: String
  public var remoteFileId: String
  public var remoteModifiedMs: Int64
  public var localSaveTsMs: Int64

  public init(
    baseMd5: String,
    remoteFileId: String,
    remoteModifiedMs: Int64 = 0,
    localSaveTsMs: Int64 = 0
  ) {
    self.baseMd5 = baseMd5.lowercased()
    self.remoteFileId = remoteFileId
    self.remoteModifiedMs = remoteModifiedMs
    self.localSaveTsMs = localSaveTsMs
  }
}

/// Root document persisted at `Application Support/WA2Port/sync_state.json` (or
/// `sync_state_webdav.json` for WebDAV).
public struct SyncBaselineState: Codable, Equatable, Sendable {
  public var schemaVersion: Int
  public var rootFolderId: String?
  public var savesFolderId: String?
  public var lastSyncedAtMs: Int64?
  public var serverUrl: String?
  public var files: [String: SyncFileBaseline]

  public init(
    schemaVersion: Int = 1,
    rootFolderId: String? = nil,
    savesFolderId: String? = nil,
    lastSyncedAtMs: Int64? = nil,
    serverUrl: String? = nil,
    files: [String: SyncFileBaseline] = [:]
  ) {
    self.schemaVersion = schemaVersion
    self.rootFolderId = rootFolderId
    self.savesFolderId = savesFolderId
    self.lastSyncedAtMs = lastSyncedAtMs
    self.serverUrl = serverUrl
    self.files = files
  }

  private enum CodingKeys: String, CodingKey {
    case schemaVersion, rootFolderId, savesFolderId, lastSyncedAtMs, serverUrl, files
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    schemaVersion = (try? c.decodeIfPresent(Int.self, forKey: .schemaVersion)) ?? 1
    rootFolderId = try? c.decodeIfPresent(String.self, forKey: .rootFolderId)
    savesFolderId = try? c.decodeIfPresent(String.self, forKey: .savesFolderId)
    lastSyncedAtMs = try? c.decodeIfPresent(Int64.self, forKey: .lastSyncedAtMs)
    serverUrl = try? c.decodeIfPresent(String.self, forKey: .serverUrl)
    files = (try? c.decodeIfPresent([String: SyncFileBaseline].self, forKey: .files)) ?? [:]
  }
}

/// Kind of synced file in `WA2Port Sync/`.
public enum SyncItemKind: String, Equatable, Sendable {
  case saveSlot
  case systemData
  case locks
}

/// Why a conflict could not be auto-resolved and requires user choice (弹窗二选一).
public enum SyncConflictReason: String, Equatable, Sendable {
  case timestampTie
  case missingTimestamp
  case lockedLocalSlot
  case modifyVsDelete
  case unparseableSystemData

  public var localizedExplanation: String {
    switch self {
    case .timestampTie:
      return L10n.tr(.syncReasonTimestampTie)
    case .missingTimestamp:
      return L10n.tr(.syncReasonMissingTimestamp)
    case .lockedLocalSlot:
      return L10n.tr(.syncReasonLockedLocal)
    case .modifyVsDelete:
      return L10n.tr(.syncReasonModifyVsDelete)
    case .unparseableSystemData:
      return L10n.tr(.syncReasonUnparseableSystem)
    }
  }
}

/// User choice in the two-choice conflict resolution dialog (弹窗二选一).
public enum SyncConflictChoice: String, Equatable, Sendable {
  case keepLocal
  case useCloud
}

/// Parsed preview snapshot of one side (local or cloud) of a conflicted file.
public struct SyncSaveSnapshot: Equatable, Sendable {
  public var timestampMs: Int64
  public var timestampReliable: Bool
  public var scene: String
  public var previewJp: String
  public var previewCn: String
  public var thumbnailBase64: String?
  public var sizeBytes: Int

  public init(
    timestampMs: Int64 = 0,
    timestampReliable: Bool = false,
    scene: String = "",
    previewJp: String = "",
    previewCn: String = "",
    thumbnailBase64: String? = nil,
    sizeBytes: Int = 0
  ) {
    self.timestampMs = timestampMs
    self.timestampReliable = timestampReliable
    self.scene = scene
    self.previewJp = previewJp
    self.previewCn = previewCn
    self.thumbnailBase64 = thumbnailBase64
    self.sizeBytes = sizeBytes
  }

  public var thumbnailImage: UIImage? {
    guard let b64 = thumbnailBase64, !b64.isEmpty else { return nil }
    return SaveStore.decodeThumbnail(b64)
  }
}

/// An unresolvable sync conflict surfaced to the user for two-choice resolution (弹窗二选一).
public struct SyncConflict: Identifiable, Equatable, Sendable {
  public var id: String { relativePath }
  public let relativePath: String
  public let kind: SyncItemKind
  /// Slot index (`-1` auto, `0` quick, `1...36` user slot), or `nil` for
  /// `system.json`/`locks.json`.
  public let slot: Int?
  public let reason: SyncConflictReason
  public let localLocked: Bool
  public let localVersion: SyncSaveSnapshot?
  public let remoteVersion: SyncSaveSnapshot?
  public let localBytes: Data?
  public let remoteBytes: Data?
  public let remoteFileId: String?
  public let remoteModifiedMs: Int64

  public init(
    relativePath: String,
    kind: SyncItemKind,
    slot: Int?,
    reason: SyncConflictReason,
    localLocked: Bool = false,
    localVersion: SyncSaveSnapshot?,
    remoteVersion: SyncSaveSnapshot?,
    localBytes: Data?,
    remoteBytes: Data?,
    remoteFileId: String?,
    remoteModifiedMs: Int64 = 0
  ) {
    self.relativePath = relativePath
    self.kind = kind
    self.slot = slot
    self.reason = reason
    self.localLocked = localLocked
    self.localVersion = localVersion
    self.remoteVersion = remoteVersion
    self.localBytes = localBytes
    self.remoteBytes = remoteBytes
    self.remoteFileId = remoteFileId
    self.remoteModifiedMs = remoteModifiedMs
  }

  /// Localized display label for the conflicted save slot or system file.
  public var displaySlotLabel: String {
    switch kind {
    case .systemData:
      return L10n.tr(.syncSlotSystemData)
    case .locks:
      return L10n.tr(.syncSlotLocks)
    case .saveSlot:
      guard let slot else { return relativePath }
      switch slot {
      case SaveStore.autoSlot: return L10n.tr(.syncSlotAuto)
      case SaveStore.quickSlot: return L10n.tr(.syncSlotQuick)
      default:
        return L10n.tr(.syncSlotNumbered, slot)
      }
    }
  }
}

/// Summary produced by a single `CloudSyncEngine.sync()` pass.
public struct CloudSyncResult: Equatable, Sendable {
  public var uploaded: Int = 0
  public var downloaded: Int = 0
  public var deletedLocal: Int = 0
  public var deletedRemote: Int = 0
  public var mergedSystem: Bool = false
  public var autoResolved: Int = 0
  public var unchanged: Int = 0
  public var systemUpdatedLocally: Bool = false
  public var savesUpdatedLocally: Bool = false
  public var conflicts: [SyncConflict] = []
  public var errors: [String] = []
  public var completedAt: Date

  public init(completedAt: Date = Date()) {
    self.completedAt = completedAt
  }

  public var summaryText: String {
    var parts: [String] = []
    if uploaded > 0 { parts.append(L10n.tr(.syncSummaryUploaded, uploaded)) }
    if downloaded > 0 { parts.append(L10n.tr(.syncSummaryDownloaded, downloaded)) }
    if autoResolved > 0 { parts.append(L10n.tr(.syncSummaryAutoResolved, autoResolved)) }
    if mergedSystem { parts.append(L10n.tr(.syncSummaryMergedSystem)) }
    if deletedLocal + deletedRemote > 0 {
      parts.append(L10n.tr(.syncSummaryDeleted, deletedLocal + deletedRemote))
    }
    if !conflicts.isEmpty { parts.append(L10n.tr(.syncSummaryConflicts, conflicts.count)) }
    if parts.isEmpty {
      return L10n.tr(.syncSummaryUpToDate)
    }
    return parts.joined(separator: " · ")
  }
}

/// Lightweight save JSON inspector extracting timestamp & preview fields without full VM parsing.
public enum SaveJsonInspector {
  public static func inspect(data: Data, fallbackTimestampMs: Int64) -> SyncSaveSnapshot {
    guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      return SyncSaveSnapshot(
        timestampMs: max(0, fallbackTimestampMs),
        timestampReliable: false,
        sizeBytes: data.count)
    }
    let jsonTs: Int64 = {
      guard let num = obj["timestamp"] as? NSNumber,
        CFGetTypeID(num) != CFBooleanGetTypeID()
      else { return 0 }
      return num.int64Value
    }()
    let reliable = jsonTs > 0
    let effectiveTs = reliable ? jsonTs : max(0, fallbackTimestampMs)
    return SyncSaveSnapshot(
      timestampMs: effectiveTs,
      timestampReliable: reliable,
      scene: obj["scene"] as? String ?? "",
      previewJp: obj["previewJp"] as? String ?? "",
      previewCn: obj["previewCn"] as? String ?? "",
      thumbnailBase64: (obj["thumbnail"] as? String).flatMap { $0.isEmpty ? nil : $0 },
      sizeBytes: data.count)
  }
}

/// Lossless union merger for `system.json` (`WA2SystemData` / Android `SystemData`).
/// - `gflags[i]`: `max(local[i], remote[i])` (preserving 0/1 flags and progress counters)
/// - `read[scene]`: bitwise OR over Base64 little-endian bitsets (or set union for integer arrays)
/// - `cgFlags`: sorted set union of strings
/// - `bgmFlags`: sorted set union of integers
/// - Unknown keys are preserved so future cross-platform fields are never dropped.
public enum SystemDataMerger {
  /// Result of an atomic, lock-guarded `system.json` remote sync write/merge operation.
  public enum SystemSyncWriteOutcome: Equatable, Sendable {
    /// On-disk state matched `expectedLocalMd5` (or was absent when `nil`) and `remoteData` was
    /// written directly without requiring an upload back to remote.
    case wroteRemote(Data)
    /// Concurrent or divergent on-disk state was union-merged with `remoteData` and atomically
    /// persisted to disk.
    case merged(Data)
    /// On-disk or remote JSON could not be parsed; disk was left untouched and the current on-disk
    /// bytes are returned so the caller can surface a conflict.
    case unparseable(localData: Data)
  }

  private static let pathLocksGuard = NSLock()
  private static var pathLocks: [String: NSLock] = [:]

  private static func lockKey(for url: URL) -> String {
    let standardized = url.standardizedFileURL
    let resolvedParent = standardized.deletingLastPathComponent().resolvingSymlinksInPath()
    return resolvedParent.appendingPathComponent(standardized.lastPathComponent).path
  }

  /// Runs `body` while holding the process-wide lock for `url`'s canonical path. Never hold this
  /// lock across `await`.
  public static func withFileLock<T>(for url: URL, _ body: () throws -> T) rethrows -> T {
    let key = lockKey(for: url)
    let fileLock: NSLock = pathLocksGuard.withLock {
      if let existing = pathLocks[key] { return existing }
      let created = NSLock()
      pathLocks[key] = created
      return created
    }
    return try fileLock.withLock(body)
  }

  /// Reads raw bytes from `url` under the shared per-path file lock.
  public static func readFile(at url: URL) -> Data? {
    withFileLock(for: url) {
      try? Data(contentsOf: url)
    }
  }

  /// Atomically union-merges `inMemoryData` with the current on-disk `system.json` (when present
  /// and valid JSON) under the shared per-path file lock and writes the union back atomically when
  /// disk is absent or differs from the union. Returns the bytes now on disk.
  @discardableResult
  public static func mergeAndWrite(inMemoryData: Data, to url: URL) throws -> Data {
    guard !inMemoryData.isEmpty else { return inMemoryData }
    return try withFileLock(for: url) {
      let diskData = try? Data(contentsOf: url)
      let merged: Data
      if let diskData {
        merged = merge(localData: inMemoryData, remoteData: diskData) ?? inMemoryData
      } else {
        merged = inMemoryData
      }
      if diskData == nil || merged != diskData {
        try FileManager.default.createDirectory(
          at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try merged.write(to: url, options: .atomic)
      }
      return merged
    }
  }

  /// Reads on-disk `system.json` at `url` (if present), union-merges `inMemoryData` with it, and
  /// atomically writes the union back to `url` whenever in-memory progress added unlocks not yet
  /// present on disk — all under a single per-path file lock. Returns the bytes to load into
  /// in-memory `WA2SystemData`, or `nil` when `url` is absent/unreadable.
  public static func mergeDiskAndPersistIfChanged(inMemoryData: Data, at url: URL) -> Data? {
    withFileLock(for: url) {
      guard let diskData = try? Data(contentsOf: url) else { return nil }
      guard let merged = merge(localData: inMemoryData, remoteData: diskData) else {
        return diskData
      }
      if merged != diskData {
        try? FileManager.default.createDirectory(
          at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? merged.write(to: url, options: .atomic)
      }
      return merged
    }
  }

  /// Atomically applies downloaded `remoteData` to `url` under the shared per-path file lock. When
  /// `forceMerge` is `false` and the on-disk file still matches `expectedLocalMd5` (and
  /// `remoteData` is valid JSON when replacing an existing file), writes `remoteData` directly;
  /// otherwise union-merges the latest on-disk file (or `fallbackLocalData`) with `remoteData`.
  public static func applyRemoteSync(
    remoteData: Data,
    expectedLocalMd5: String?,
    forceMerge: Bool,
    fallbackLocalData: Data? = nil,
    to url: URL
  ) throws -> SystemSyncWriteOutcome {
    try withFileLock(for: url) {
      let currentDisk = try? Data(contentsOf: url)
      let currentMd5 = currentDisk.map(SyncHashing.md5Hex)

      if !forceMerge && currentMd5 == expectedLocalMd5 {
        if let currentDisk,
          (try? JSONSerialization.jsonObject(with: remoteData) as? [String: Any]) == nil
        {
          return .unparseable(localData: currentDisk)
        }
        try FileManager.default.createDirectory(
          at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try remoteData.write(to: url, options: .atomic)
        return .wroteRemote(remoteData)
      }

      guard let localBytes = currentDisk ?? fallbackLocalData else {
        try FileManager.default.createDirectory(
          at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try remoteData.write(to: url, options: .atomic)
        return .wroteRemote(remoteData)
      }

      guard let merged = merge(localData: localBytes, remoteData: remoteData) else {
        return .unparseable(localData: localBytes)
      }

      if currentDisk == nil || merged != currentDisk {
        try FileManager.default.createDirectory(
          at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try merged.write(to: url, options: .atomic)
      }
      return .merged(merged)
    }
  }

  public static func merge(localData: Data, remoteData: Data) -> Data? {
    guard
      let localObj = try? JSONSerialization.jsonObject(with: localData) as? [String: Any],
      let remoteObj = try? JSONSerialization.jsonObject(with: remoteData) as? [String: Any]
    else {
      return nil
    }

    var merged: [String: Any] = remoteObj
    for (k, v) in localObj where k != "gflags" && k != "read" && k != "cgFlags" && k != "bgmFlags" {
      merged[k] = v
    }

    // 1. gflags: element-wise max (handles 0/1 flags and integer counters cleanly).
    let localGflags = intArray(from: localObj["gflags"])
    let remoteGflags = intArray(from: remoteObj["gflags"])
    if !localGflags.isEmpty || !remoteGflags.isEmpty {
      let count = max(localGflags.count, remoteGflags.count)
      var out = [Int](repeating: 0, count: count)
      for i in 0..<count {
        let a = i < localGflags.count ? localGflags[i] : 0
        let b = i < remoteGflags.count ? remoteGflags[i] : 0
        if a == 0 {
          out[i] = b
        } else if b == 0 {
          out[i] = a
        } else {
          out[i] = max(a, b)
        }
      }
      merged["gflags"] = out
    }

    // 2. read: union of per-scene read-line bitsets (Base64) or integer line arrays.
    let localRead = (localObj["read"] as? [String: Any]) ?? [:]
    let remoteRead = (remoteObj["read"] as? [String: Any]) ?? [:]
    if !localRead.isEmpty || !remoteRead.isEmpty || localObj["read"] != nil
      || remoteObj["read"] != nil
    {
      var normalizedLocal: [String: Any] = [:]
      for (k, v) in localRead { normalizedLocal[k.lowercased()] = v }
      var normalizedRemote: [String: Any] = [:]
      for (k, v) in remoteRead { normalizedRemote[k.lowercased()] = v }

      let allScenes = Set(normalizedLocal.keys).union(normalizedRemote.keys)
      var outRead: [String: Any] = [:]
      for scene in allScenes {
        let lv = normalizedLocal[scene]
        let rv = normalizedRemote[scene]
        if let ls = lv as? String, let rs = rv as? String {
          outRead[scene] = orBase64Bitsets(ls, rs)
        } else if let ls = lv as? String, rv == nil {
          outRead[scene] = ls
        } else if lv == nil, let rs = rv as? String {
          outRead[scene] = rs
        } else if let la = lv as? [Any], let ra = rv as? [Any] {
          let unionInts = Set(intArray(from: la)).union(intArray(from: ra)).sorted()
          outRead[scene] = unionInts
        } else {
          outRead[scene] = lv ?? rv
        }
      }
      merged["read"] = outRead
    }

    // 3. cgFlags: sorted union of string flags.
    let localCg = stringArray(from: localObj["cgFlags"])
    let remoteCg = stringArray(from: remoteObj["cgFlags"])
    if localObj["cgFlags"] != nil || remoteObj["cgFlags"] != nil {
      merged["cgFlags"] = Array(Set(localCg).union(remoteCg)).sorted()
    }

    // 4. bgmFlags: sorted union of int track IDs.
    let localBgm = intArray(from: localObj["bgmFlags"])
    let remoteBgm = intArray(from: remoteObj["bgmFlags"])
    if localObj["bgmFlags"] != nil || remoteObj["bgmFlags"] != nil {
      merged["bgmFlags"] = Array(Set(localBgm).union(remoteBgm)).sorted()
    }

    return try? JSONSerialization.data(withJSONObject: merged, options: [.sortedKeys])
  }

  private static func orBase64Bitsets(_ aB64: String, _ bB64: String) -> String {
    let a = Data(base64Encoded: aB64, options: .ignoreUnknownCharacters) ?? Data()
    let b = Data(base64Encoded: bB64, options: .ignoreUnknownCharacters) ?? Data()
    let len = max(a.count, b.count)
    guard len > 0 else { return "" }
    var out = Data(count: len)
    for i in 0..<len {
      let ab = i < a.count ? a[i] : 0
      let bb = i < b.count ? b[i] : 0
      out[i] = ab | bb
    }
    return out.base64EncodedString()
  }

  private static func intArray(from raw: Any?) -> [Int] {
    guard let arr = raw as? [Any] else { return [] }
    var out: [Int] = []
    out.reserveCapacity(arr.count)
    for item in arr {
      if let num = item as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() {
        out.append(num.intValue)
      }
    }
    return out
  }

  private static func stringArray(from raw: Any?) -> [String] {
    guard let arr = raw as? [Any] else { return [] }
    return arr.compactMap { $0 as? String }
  }
}

/// Result of resolving a single `SyncConflict`.
public struct ConflictResolutionOutcome: Equatable, Sendable {
  public var systemUpdatedLocally: Bool
  public var savesUpdatedLocally: Bool

  public init(systemUpdatedLocally: Bool = false, savesUpdatedLocally: Bool = false) {
    self.systemUpdatedLocally = systemUpdatedLocally
    self.savesUpdatedLocally = savesUpdatedLocally
  }
}

/// Thread-safe monotonic session generation fence preventing stale in-flight syncs from persisting
/// baselines or mutating local files after sign-out.
public final class SyncSessionFence: @unchecked Sendable {
  private let lock = NSLock()
  private var generation: UInt64 = 0

  public init() {}

  public var current: UInt64 {
    lock.withLock { generation }
  }

  @discardableResult
  public func advance() -> UInt64 {
    lock.withLock {
      generation &+= 1
      return generation
    }
  }
}

/// Core 3-way Google Drive sync engine for WA2Port iOS (schema-compatible 100% with Android).
public actor CloudSyncEngine {
  public static let rootFolderName = "WA2Port Sync"
  public static let savesFolderName = "saves"
  public static let timestampSkewGuardMs: Int64 = 5_000
  public static let jsonMimeType = "application/json"

  /// Canonical ordered list of synced save slots (`auto`, `quick`, `slot_01`..`slot_36`). Never
  /// includes `undo.json` (`-2`) or `quick.prev.json`.
  public static var syncedSaveSlots: [Int] { SaveStore.continuableSlots }

  public static func relativePath(forSlot slot: Int) -> String {
    "\(savesFolderName)/\(SaveStore.fileName(for: slot))"
  }

  public static let locksRelativePath = "\(savesFolderName)/locks.json"
  public static let systemRelativePath = "system.json"

  public let sessionFence: SyncSessionFence

  private let client: any CloudDriveClient
  private let saveStore: SaveStore
  private let systemFileURL: URL
  private let stateFileURL: URL
  private let conflictsBackupDir: URL
  private let serverIdentifier: String?
  private let now: @Sendable () -> Date
  private var activeSyncTask: Task<CloudSyncResult, Error>?
  private var operationBusy = false
  private var operationWaiters: [CheckedContinuation<Void, Never>] = []

  public init(
    client: any CloudDriveClient,
    saveStore: SaveStore,
    systemFileURL: URL,
    stateFileURL: URL,
    conflictsBackupDir: URL,
    sessionFence: SyncSessionFence = SyncSessionFence(),
    serverIdentifier: String? = nil,
    now: @escaping @Sendable () -> Date = { Date() }
  ) {
    self.client = client
    self.saveStore = saveStore
    self.systemFileURL = systemFileURL
    self.stateFileURL = stateFileURL
    self.conflictsBackupDir = conflictsBackupDir
    self.sessionFence = sessionFence
    self.serverIdentifier = serverIdentifier
    self.now = now
  }

  private func acquireOperationLock() async {
    if !operationBusy {
      operationBusy = true
      return
    }
    await withCheckedContinuation { cont in
      operationWaiters.append(cont)
    }
  }

  private func releaseOperationLock() {
    if !operationWaiters.isEmpty {
      let next = operationWaiters.removeFirst()
      next.resume()
    } else {
      operationBusy = false
    }
  }

  public func cancelActiveSync() {
    activeSyncTask?.cancel()
    activeSyncTask = nil
  }

  public func clearBaselineState() {
    try? FileManager.default.removeItem(at: stateFileURL)
  }

  public func loadBaselineState() -> SyncBaselineState {
    guard let data = try? Data(contentsOf: stateFileURL),
      let decoded = try? JSONDecoder().decode(SyncBaselineState.self, from: data)
    else {
      return SyncBaselineState(serverUrl: serverIdentifier)
    }
    if let serverIdentifier, decoded.serverUrl != serverIdentifier {
      return SyncBaselineState(serverUrl: serverIdentifier)
    }
    return decoded
  }

  private func ensureSessionValid(_ expectedGeneration: UInt64) throws {
    try Task.checkCancellation()
    guard sessionFence.current == expectedGeneration else {
      throw CancellationError()
    }
  }

  private func saveBaselineState(_ state: SyncBaselineState, expectedGeneration: UInt64) {
    guard sessionFence.current == expectedGeneration, !Task.isCancelled else { return }
    let fm = FileManager.default
    try? fm.createDirectory(
      at: stateFileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    if let data = try? encoder.encode(state) {
      guard sessionFence.current == expectedGeneration, !Task.isCancelled else { return }
      try? data.write(to: stateFileURL, options: .atomic)
    }
  }

  private nonisolated func nowMs() -> Int64 {
    Int64((now().timeIntervalSince1970 * 1000.0).rounded())
  }

  /// Runs one full 3-way sync pass over `saves/` (`auto`, `quick`, `slot_01`..`slot_36`,
  /// `locks.json`) and `system.json`. Concurrent calls coalesce into the active task and serialize
  /// with `resolveConflict`.
  public func sync() async throws -> CloudSyncResult {
    let task: Task<CloudSyncResult, Error>
    if let existing = activeSyncTask {
      task = existing
    } else {
      let startGen = sessionFence.current
      let newTask = Task<CloudSyncResult, Error> {
        try await self.performSyncSerialized(expectedGeneration: startGen)
      }
      activeSyncTask = newTask
      task = newTask
    }
    defer {
      if activeSyncTask == task {
        activeSyncTask = nil
      }
    }
    return try await withTaskCancellationHandler {
      try await task.value
    } onCancel: {
      task.cancel()
    }
  }

  private func performSyncSerialized(expectedGeneration: UInt64) async throws -> CloudSyncResult {
    await acquireOperationLock()
    defer { releaseOperationLock() }
    return try await performSync(expectedGeneration: expectedGeneration)
  }

  /// Resolves a single `SyncConflict` according to `choice` (`keepLocal` or `useCloud`),
  /// immediately executing the upload/download/delete and persisting `sync_state.json`. Serialized
  /// mutually exclusively with `sync()`.
  public func resolveConflict(_ conflict: SyncConflict, choice: SyncConflictChoice) async throws
    -> ConflictResolutionOutcome
  {
    let startGen = sessionFence.current
    await acquireOperationLock()
    defer { releaseOperationLock() }
    try ensureSessionValid(startGen)

    var state = loadBaselineState()
    let (rootId, savesId) = try await ensureFolders(state: &state)
    try ensureSessionValid(startGen)
    var outcome = ConflictResolutionOutcome()

    switch choice {
    case .keepLocal:
      if let localBytes = conflict.localBytes {
        let parentId = conflict.kind == .systemData ? rootId : savesId
        let fileName = (conflict.relativePath as NSString).lastPathComponent
        let tsMs: Int64? =
          conflict.localVersion.flatMap { $0.timestampMs > 0 ? $0.timestampMs : nil }
        let uploaded = try await uploadWithStaleIdFallback(
          name: fileName,
          parentId: parentId,
          existingFileId: conflict.remoteFileId,
          data: localBytes,
          modifiedTimeMs: tsMs)
        try ensureSessionValid(startGen)
        state.files[conflict.relativePath] = SyncFileBaseline(
          baseMd5: SyncHashing.md5Hex(localBytes),
          remoteFileId: uploaded.id,
          remoteModifiedMs: uploaded.modifiedTimeMs,
          localSaveTsMs: conflict.localVersion?.timestampMs ?? 0)
      } else {
        // Local was deleted, user chose Keep Local -> trash remote file.
        if let remoteId = conflict.remoteFileId, !remoteId.isEmpty {
          try await trashIgnoringNotFound(fileId: remoteId)
        }
        try ensureSessionValid(startGen)
        state.files.removeValue(forKey: conflict.relativePath)
      }

    case .useCloud:
      if let remoteBytes = conflict.remoteBytes {
        switch conflict.kind {
        case .saveSlot:
          guard let slot = conflict.slot else { break }
          if let existingLocal = try? Data(contentsOf: saveStore.url(slot)) {
            writeConflictBackup(relativePath: conflict.relativePath, data: existingLocal)
          }
          try saveStore.writeRawForSync(slot, data: remoteBytes)
          outcome.savesUpdatedLocally = true

        case .systemData:
          try SystemDataMerger.withFileLock(for: systemFileURL) {
            if let existingLocal = try? Data(contentsOf: systemFileURL) {
              writeConflictBackup(relativePath: conflict.relativePath, data: existingLocal)
            }
            try FileManager.default.createDirectory(
              at: systemFileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try remoteBytes.write(to: systemFileURL, options: .atomic)
          }
          outcome.systemUpdatedLocally = true

        case .locks:
          if let payload = SyncLocksPayload.decode(remoteBytes) {
            saveStore.applyLockedSlots(Set(payload.lockedSlots))
          }
          try remoteBytes.write(to: saveStore.locksFileURL, options: .atomic)
          outcome.savesUpdatedLocally = true
        }
        state.files[conflict.relativePath] = SyncFileBaseline(
          baseMd5: SyncHashing.md5Hex(remoteBytes),
          remoteFileId: conflict.remoteFileId ?? "",
          remoteModifiedMs: conflict.remoteModifiedMs,
          localSaveTsMs: conflict.remoteVersion?.timestampMs ?? 0)
      } else {
        // Remote was deleted, user chose Use Cloud -> back up & delete local file.
        switch conflict.kind {
        case .saveSlot:
          if let slot = conflict.slot {
            if let existingLocal = try? Data(contentsOf: saveStore.url(slot)) {
              writeConflictBackup(relativePath: conflict.relativePath, data: existingLocal)
            }
            saveStore.deleteForSync(slot)
            outcome.savesUpdatedLocally = true
          }
        case .systemData:
          SystemDataMerger.withFileLock(for: systemFileURL) {
            if let existingLocal = try? Data(contentsOf: systemFileURL) {
              writeConflictBackup(relativePath: conflict.relativePath, data: existingLocal)
            }
            try? FileManager.default.removeItem(at: systemFileURL)
          }
          outcome.systemUpdatedLocally = true
        case .locks:
          saveStore.applyLockedSlots([])
          try? FileManager.default.removeItem(at: saveStore.locksFileURL)
          outcome.savesUpdatedLocally = true
        }
        state.files.removeValue(forKey: conflict.relativePath)
      }
    }

    state.lastSyncedAtMs = nowMs()
    saveBaselineState(state, expectedGeneration: startGen)
    return outcome
  }

  // MARK: - Core Sync Pass

  private func performSync(expectedGeneration: UInt64) async throws -> CloudSyncResult {
    try ensureSessionValid(expectedGeneration)
    var state = loadBaselineState()
    var result = CloudSyncResult(completedAt: now())

    let (rootId, savesId) = try await ensureFolders(state: &state)
    try ensureSessionValid(expectedGeneration)
    saveBaselineState(state, expectedGeneration: expectedGeneration)

    // Snapshot locally locked slots BEFORE syncing locks.json so locally locked user slots
    // cannot be silently overwritten by remote in the same sync pass.
    let locallyLockedSlots = Set(saveStore.lockedSlots())

    // List remote children in both root (`system.json`) and `saves/` (`auto.json`, `quick.json`,
    // `slot_NN.json`, `locks.json`).
    let rootChildren = try await client.listChildren(parentId: rootId)
    let savesChildren = try await client.listChildren(parentId: savesId)
    try ensureSessionValid(expectedGeneration)

    let remoteRootByName = latestByName(rootChildren)
    let remoteSavesByName = latestByName(savesChildren)

    // Guard against a wiped/empty remote folder on path-based providers (e.g. WebDAV) where
    // folder IDs do not change when the remote directory is cleared or recreated. If the baseline
    // tracks files yet the remote has no `system.json` and `saves/` is completely empty, treat
    // the remote as freshly initialized so local saves re-upload instead of being deleted.
    if serverIdentifier != nil && !state.files.isEmpty
      && remoteRootByName[Self.systemRelativePath] == nil && remoteSavesByName.isEmpty
    {
      state.files.removeAll()
    }

    // 1. Sync save slots (`auto.json`, `quick.json`, `slot_01.json`..`slot_36.json`).
    // Never sync `undo.json` or `quick.prev.json`.
    for slot in Self.syncedSaveSlots {
      try ensureSessionValid(expectedGeneration)
      let fileName = SaveStore.fileName(for: slot)
      let relPath = Self.relativePath(forSlot: slot)
      let remoteFile = remoteSavesByName[fileName]
      let isLocked = slot >= 0 && locallyLockedSlots.contains(slot)
      do {
        try await syncSaveSlot(
          slot: slot,
          fileName: fileName,
          relativePath: relPath,
          savesFolderId: savesId,
          remoteFile: remoteFile,
          isLocked: isLocked,
          expectedGeneration: expectedGeneration,
          state: &state,
          result: &result)
      } catch is CancellationError {
        throw CancellationError()
      } catch let err where Self.isAuthError(err) {
        throw err
      } catch {
        result.errors.append("\(relPath): \(error.localizedDescription)")
      }
    }

    // 2. Sync `saves/locks.json`.
    try ensureSessionValid(expectedGeneration)
    do {
      try await syncLocksFile(
        savesFolderId: savesId,
        remoteFile: remoteSavesByName["locks.json"],
        expectedGeneration: expectedGeneration,
        state: &state,
        result: &result)
    } catch is CancellationError {
      throw CancellationError()
    } catch let err where Self.isAuthError(err) {
      throw err
    } catch {
      result.errors.append("\(Self.locksRelativePath): \(error.localizedDescription)")
    }

    // 3. Sync `system.json`.
    try ensureSessionValid(expectedGeneration)
    do {
      try await syncSystemFile(
        rootFolderId: rootId,
        remoteFile: remoteRootByName["system.json"],
        expectedGeneration: expectedGeneration,
        state: &state,
        result: &result)
    } catch is CancellationError {
      throw CancellationError()
    } catch let err where Self.isAuthError(err) {
      throw err
    } catch {
      result.errors.append("\(Self.systemRelativePath): \(error.localizedDescription)")
    }

    try ensureSessionValid(expectedGeneration)
    let completed = now()
    result.completedAt = completed
    state.lastSyncedAtMs = Int64((completed.timeIntervalSince1970 * 1000.0).rounded())
    saveBaselineState(state, expectedGeneration: expectedGeneration)
    return result
  }

  // MARK: - Save Slot Sync

  private func syncSaveSlot(
    slot: Int,
    fileName: String,
    relativePath: String,
    savesFolderId: String,
    remoteFile: DriveRemoteFile?,
    isLocked: Bool,
    expectedGeneration: UInt64,
    state: inout SyncBaselineState,
    result: inout CloudSyncResult
  ) async throws {
    let localURL = saveStore.url(slot)
    let localInfo = readLocalFile(at: localURL)
    let base = state.files[relativePath]

    // Case A: neither exists.
    if localInfo == nil && remoteFile == nil {
      state.files.removeValue(forKey: relativePath)
      return
    }

    // Case B: local exists, remote absent.
    if let local = localInfo, remoteFile == nil {
      let localSnap = SaveJsonInspector.inspect(
        data: local.data, fallbackTimestampMs: local.mtimeMs)
      guard let base else {
        // Brand-new local file -> fast-forward upload.
        let uploaded = try await client.uploadFile(
          name: fileName,
          parentId: savesFolderId,
          existingFileId: nil,
          mimeType: Self.jsonMimeType,
          data: local.data,
          modifiedTimeMs: localSnap.timestampMs > 0 ? localSnap.timestampMs : nil)
        try ensureSessionValid(expectedGeneration)
        state.files[relativePath] = SyncFileBaseline(
          baseMd5: local.md5,
          remoteFileId: uploaded.id,
          remoteModifiedMs: uploaded.modifiedTimeMs,
          localSaveTsMs: localSnap.timestampMs)
        result.uploaded += 1
        return
      }

      let localChanged = local.md5 != base.baseMd5
      if !localChanged {
        if isLocked {
          // Locked local slot would be deleted by remote -> emit conflict!
          result.conflicts.append(
            SyncConflict(
              relativePath: relativePath,
              kind: .saveSlot,
              slot: slot,
              reason: .lockedLocalSlot,
              localLocked: true,
              localVersion: localSnap,
              remoteVersion: nil,
              localBytes: local.data,
              remoteBytes: nil,
              remoteFileId: nil,
              remoteModifiedMs: 0))
          return
        }
        // Atomic TOCTOU guard: re-verify local file (and lock state) under SaveStore's lock before
        // backing up and deleting so a concurrent local save or lock is never lost.
        try ensureSessionValid(expectedGeneration)
        let deleted = saveStore.deleteIfLocalUnchanged(
          slot,
          expectedMd5: local.md5,
          expectedMtimeMs: local.mtimeMs > 0 ? local.mtimeMs : nil,
          rejectIfLocked: true
        ) {
          self.writeConflictBackup(relativePath: relativePath, data: local.data)
        }
        guard deleted else { return }
        state.files.removeValue(forKey: relativePath)
        result.deletedLocal += 1
        result.savesUpdatedLocally = true
      } else {
        // Local modified & remote deleted -> modify-vs-delete conflict!
        result.conflicts.append(
          SyncConflict(
            relativePath: relativePath,
            kind: .saveSlot,
            slot: slot,
            reason: isLocked ? .lockedLocalSlot : .modifyVsDelete,
            localLocked: isLocked,
            localVersion: localSnap,
            remoteVersion: nil,
            localBytes: local.data,
            remoteBytes: nil,
            remoteFileId: nil,
            remoteModifiedMs: 0))
      }
      return
    }

    // Case C: local absent, remote exists.
    if localInfo == nil, let remote = remoteFile {
      guard let base else {
        // Brand-new remote file -> fast-forward download.
        let bytes = try await client.downloadFile(fileId: remote.id)
        try ensureSessionValid(expectedGeneration)
        let remoteSnap = SaveJsonInspector.inspect(
          data: bytes, fallbackTimestampMs: remote.modifiedTimeMs)
        // Atomic TOCTOU guard: verify slot is still absent under SaveStore's lock before writing.
        let wrote = try saveStore.writeRawIfLocalUnchanged(
          slot,
          expectedMd5: nil,
          data: bytes)
        guard wrote else { return }
        state.files[relativePath] = SyncFileBaseline(
          baseMd5: SyncHashing.md5Hex(bytes),
          remoteFileId: remote.id,
          remoteModifiedMs: remote.modifiedTimeMs,
          localSaveTsMs: remoteSnap.timestampMs)
        result.downloaded += 1
        result.savesUpdatedLocally = true
        return
      }

      var downloadedRemoteBytes: Data?
      let effectiveRemoteMd5: String
      if let md5 = remote.md5Checksum, !md5.isEmpty {
        effectiveRemoteMd5 = md5
      } else {
        let bytes = try await client.downloadFile(fileId: remote.id)
        downloadedRemoteBytes = bytes
        effectiveRemoteMd5 = SyncHashing.md5Hex(bytes)
      }

      let remoteChanged = effectiveRemoteMd5 != base.baseMd5
      if !remoteChanged {
        // Fast-forward remote delete (local deleted, remote unchanged).
        try ensureSessionValid(expectedGeneration)
        guard localFileStillMatches(url: localURL, expectedMd5: nil) else { return }
        try await trashIgnoringNotFound(fileId: remote.id)
        try ensureSessionValid(expectedGeneration)
        state.files.removeValue(forKey: relativePath)
        result.deletedRemote += 1
      } else {
        // Remote modified & local deleted -> modify-vs-delete conflict!
        let bytes: Data
        if let cached = downloadedRemoteBytes {
          bytes = cached
        } else {
          bytes = try await client.downloadFile(fileId: remote.id)
        }
        let remoteSnap = SaveJsonInspector.inspect(
          data: bytes, fallbackTimestampMs: remote.modifiedTimeMs)
        result.conflicts.append(
          SyncConflict(
            relativePath: relativePath,
            kind: .saveSlot,
            slot: slot,
            reason: .modifyVsDelete,
            localLocked: false,
            localVersion: nil,
            remoteVersion: remoteSnap,
            localBytes: nil,
            remoteBytes: bytes,
            remoteFileId: remote.id,
            remoteModifiedMs: remote.modifiedTimeMs))
      }
      return
    }

    // Case D: both local and remote exist.
    guard let local = localInfo, let remote = remoteFile else { return }
    let localSnap = SaveJsonInspector.inspect(data: local.data, fallbackTimestampMs: local.mtimeMs)

    var downloadedRemoteBytes: Data?
    let effectiveRemoteMd5: String
    if let md5 = remote.md5Checksum, !md5.isEmpty {
      effectiveRemoteMd5 = md5
    } else {
      let bytes = try await client.downloadFile(fileId: remote.id)
      downloadedRemoteBytes = bytes
      effectiveRemoteMd5 = SyncHashing.md5Hex(bytes)
    }

    // 1. Identical MD5 -> no-op, update baseline.
    if local.md5 == effectiveRemoteMd5 {
      state.files[relativePath] = SyncFileBaseline(
        baseMd5: local.md5,
        remoteFileId: remote.id,
        remoteModifiedMs: remote.modifiedTimeMs,
        localSaveTsMs: localSnap.timestampMs)
      result.unchanged += 1
      return
    }

    let localChanged = (base == nil) || (local.md5 != base!.baseMd5)
    let remoteChanged = (base == nil) || (effectiveRemoteMd5 != base!.baseMd5)

    // 2a. Fast-forward upload (only local changed).
    if localChanged && !remoteChanged {
      let uploaded = try await uploadWithStaleIdFallback(
        name: fileName,
        parentId: savesFolderId,
        existingFileId: remote.id,
        data: local.data,
        modifiedTimeMs: localSnap.timestampMs > 0 ? localSnap.timestampMs : nil)
      try ensureSessionValid(expectedGeneration)
      state.files[relativePath] = SyncFileBaseline(
        baseMd5: local.md5,
        remoteFileId: uploaded.id,
        remoteModifiedMs: uploaded.modifiedTimeMs,
        localSaveTsMs: localSnap.timestampMs)
      result.uploaded += 1
      return
    }

    // 2b. Fast-forward download (only remote changed).
    if !localChanged && remoteChanged {
      let bytes: Data
      if let cached = downloadedRemoteBytes {
        bytes = cached
      } else {
        bytes = try await client.downloadFile(fileId: remote.id)
      }
      try ensureSessionValid(expectedGeneration)
      let remoteSnap = SaveJsonInspector.inspect(
        data: bytes, fallbackTimestampMs: remote.modifiedTimeMs)
      if isLocked {
        // Locked local slot would be overwritten by remote -> emit conflict!
        result.conflicts.append(
          SyncConflict(
            relativePath: relativePath,
            kind: .saveSlot,
            slot: slot,
            reason: .lockedLocalSlot,
            localLocked: true,
            localVersion: localSnap,
            remoteVersion: remoteSnap,
            localBytes: local.data,
            remoteBytes: bytes,
            remoteFileId: remote.id,
            remoteModifiedMs: remote.modifiedTimeMs))
        return
      }
      // Atomic TOCTOU guard: verify local file (and lock state) under SaveStore's lock before
      // overwriting so a concurrent local save or lock is never clobbered.
      let wrote = try saveStore.writeRawIfLocalUnchanged(
        slot,
        expectedMd5: local.md5,
        expectedMtimeMs: local.mtimeMs > 0 ? local.mtimeMs : nil,
        rejectIfLocked: true,
        data: bytes)
      guard wrote else { return }
      state.files[relativePath] = SyncFileBaseline(
        baseMd5: SyncHashing.md5Hex(bytes),
        remoteFileId: remote.id,
        remoteModifiedMs: remote.modifiedTimeMs,
        localSaveTsMs: remoteSnap.timestampMs)
      result.downloaded += 1
      result.savesUpdatedLocally = true
      return
    }

    // 5. Conflict (both sides changed since baseline, or first sync with differing files).
    let remoteBytes: Data
    if let cached = downloadedRemoteBytes {
      remoteBytes = cached
    } else {
      remoteBytes = try await client.downloadFile(fileId: remote.id)
    }
    try ensureSessionValid(expectedGeneration)
    let remoteActualMd5 = SyncHashing.md5Hex(remoteBytes)
    if local.md5 == remoteActualMd5 {
      state.files[relativePath] = SyncFileBaseline(
        baseMd5: local.md5,
        remoteFileId: remote.id,
        remoteModifiedMs: remote.modifiedTimeMs,
        localSaveTsMs: localSnap.timestampMs)
      result.unchanged += 1
      return
    }

    let remoteSnap = SaveJsonInspector.inspect(
      data: remoteBytes, fallbackTimestampMs: remote.modifiedTimeMs)

    let bothReliable =
      localSnap.timestampReliable && remoteSnap.timestampReliable
      && localSnap.timestampMs > 0 && remoteSnap.timestampMs > 0
    let deltaMs = abs(localSnap.timestampMs - remoteSnap.timestampMs)
    let clearWinnerByTime = bothReliable && deltaMs >= Self.timestampSkewGuardMs

    if clearWinnerByTime {
      if localSnap.timestampMs > remoteSnap.timestampMs {
        // Local is strictly newer by >= 5s -> auto-upload local!
        let uploaded = try await uploadWithStaleIdFallback(
          name: fileName,
          parentId: savesFolderId,
          existingFileId: remote.id,
          data: local.data,
          modifiedTimeMs: localSnap.timestampMs)
        try ensureSessionValid(expectedGeneration)
        state.files[relativePath] = SyncFileBaseline(
          baseMd5: local.md5,
          remoteFileId: uploaded.id,
          remoteModifiedMs: uploaded.modifiedTimeMs,
          localSaveTsMs: localSnap.timestampMs)
        result.uploaded += 1
        result.autoResolved += 1
        return
      } else if !isLocked {
        // Remote is strictly newer by >= 5s AND local is NOT locked -> atomically verify, back up
        // local, and write remote under SaveStore's lock!
        try ensureSessionValid(expectedGeneration)
        let wrote = try saveStore.writeRawIfLocalUnchanged(
          slot,
          expectedMd5: local.md5,
          expectedMtimeMs: local.mtimeMs > 0 ? local.mtimeMs : nil,
          rejectIfLocked: true,
          data: remoteBytes
        ) {
          self.writeConflictBackup(relativePath: relativePath, data: local.data)
        }
        guard wrote else { return }
        state.files[relativePath] = SyncFileBaseline(
          baseMd5: remoteActualMd5,
          remoteFileId: remote.id,
          remoteModifiedMs: remote.modifiedTimeMs,
          localSaveTsMs: remoteSnap.timestampMs)
        result.downloaded += 1
        result.autoResolved += 1
        result.savesUpdatedLocally = true
        return
      }
      // Else: remote is newer, but local slot IS locked -> emit lockedLocalSlot conflict!
    }

    let reason: SyncConflictReason
    if isLocked && (!clearWinnerByTime || remoteSnap.timestampMs > localSnap.timestampMs) {
      reason = .lockedLocalSlot
    } else if !bothReliable {
      reason = .missingTimestamp
    } else {
      reason = .timestampTie
    }

    result.conflicts.append(
      SyncConflict(
        relativePath: relativePath,
        kind: .saveSlot,
        slot: slot,
        reason: reason,
        localLocked: isLocked,
        localVersion: localSnap,
        remoteVersion: remoteSnap,
        localBytes: local.data,
        remoteBytes: remoteBytes,
        remoteFileId: remote.id,
        remoteModifiedMs: remote.modifiedTimeMs))
  }

  // MARK: - locks.json Sync

  private func syncLocksFile(
    savesFolderId: String,
    remoteFile: DriveRemoteFile?,
    expectedGeneration: UInt64,
    state: inout SyncBaselineState,
    result: inout CloudSyncResult
  ) async throws {
    let relPath = Self.locksRelativePath
    let base = state.files[relPath]
    let localBytes = reconcileLocalLocksFile(hasBaseline: base != nil)

    if localBytes == nil && remoteFile == nil {
      state.files.removeValue(forKey: relPath)
      return
    }

    // Local only -> upload.
    if let localData = localBytes, remoteFile == nil {
      let payload = SyncLocksPayload.decode(localData)
      let uploaded = try await client.uploadFile(
        name: "locks.json",
        parentId: savesFolderId,
        existingFileId: nil,
        mimeType: Self.jsonMimeType,
        data: localData,
        modifiedTimeMs: payload?.updatedAtMs)
      try ensureSessionValid(expectedGeneration)
      state.files[relPath] = SyncFileBaseline(
        baseMd5: SyncHashing.md5Hex(localData),
        remoteFileId: uploaded.id,
        remoteModifiedMs: uploaded.modifiedTimeMs,
        localSaveTsMs: payload?.updatedAtMs ?? 0)
      result.uploaded += 1
      return
    }

    // Remote only -> download and apply locks.
    if localBytes == nil, let remote = remoteFile {
      let bytes = try await client.downloadFile(fileId: remote.id)
      try ensureSessionValid(expectedGeneration)
      if let payload = SyncLocksPayload.decode(bytes) {
        saveStore.applyLockedSlots(Set(payload.lockedSlots))
        try bytes.write(to: saveStore.locksFileURL, options: .atomic)
        state.files[relPath] = SyncFileBaseline(
          baseMd5: SyncHashing.md5Hex(bytes),
          remoteFileId: remote.id,
          remoteModifiedMs: remote.modifiedTimeMs,
          localSaveTsMs: payload.updatedAtMs)
        result.downloaded += 1
        result.savesUpdatedLocally = true
      }
      return
    }

    // Both exist.
    guard let localData = localBytes, let remote = remoteFile else { return }
    let localMd5 = SyncHashing.md5Hex(localData)
    let localPayload = SyncLocksPayload.decode(localData)

    var downloadedRemoteBytes: Data?
    let effectiveRemoteMd5: String
    if let md5 = remote.md5Checksum, !md5.isEmpty {
      effectiveRemoteMd5 = md5
    } else {
      let bytes = try await client.downloadFile(fileId: remote.id)
      downloadedRemoteBytes = bytes
      effectiveRemoteMd5 = SyncHashing.md5Hex(bytes)
    }

    if localMd5 == effectiveRemoteMd5 {
      state.files[relPath] = SyncFileBaseline(
        baseMd5: localMd5,
        remoteFileId: remote.id,
        remoteModifiedMs: remote.modifiedTimeMs,
        localSaveTsMs: localPayload?.updatedAtMs ?? 0)
      result.unchanged += 1
      return
    }

    let localChanged = (base == nil) || (localMd5 != base!.baseMd5)
    let remoteChanged = (base == nil) || (effectiveRemoteMd5 != base!.baseMd5)

    if localChanged && !remoteChanged {
      let uploaded = try await uploadWithStaleIdFallback(
        name: "locks.json",
        parentId: savesFolderId,
        existingFileId: remote.id,
        data: localData,
        modifiedTimeMs: localPayload?.updatedAtMs)
      try ensureSessionValid(expectedGeneration)
      state.files[relPath] = SyncFileBaseline(
        baseMd5: localMd5,
        remoteFileId: uploaded.id,
        remoteModifiedMs: uploaded.modifiedTimeMs,
        localSaveTsMs: localPayload?.updatedAtMs ?? 0)
      result.uploaded += 1
      return
    }

    if !localChanged && remoteChanged {
      let bytes: Data
      if let cached = downloadedRemoteBytes {
        bytes = cached
      } else {
        bytes = try await client.downloadFile(fileId: remote.id)
      }
      try ensureSessionValid(expectedGeneration)
      if let remotePayload = SyncLocksPayload.decode(bytes) {
        saveStore.applyLockedSlots(Set(remotePayload.lockedSlots))
        try bytes.write(to: saveStore.locksFileURL, options: .atomic)
        state.files[relPath] = SyncFileBaseline(
          baseMd5: SyncHashing.md5Hex(bytes),
          remoteFileId: remote.id,
          remoteModifiedMs: remote.modifiedTimeMs,
          localSaveTsMs: remotePayload.updatedAtMs)
        result.downloaded += 1
        result.savesUpdatedLocally = true
      }
      return
    }

    // Both changed: resolve by updatedAtMs if |local - remote| >= 5000ms, else union of
    // lockedSlots.
    let remoteBytes: Data
    if let cached = downloadedRemoteBytes {
      remoteBytes = cached
    } else {
      remoteBytes = try await client.downloadFile(fileId: remote.id)
    }
    try ensureSessionValid(expectedGeneration)
    let remoteMd5 = SyncHashing.md5Hex(remoteBytes)
    if localMd5 == remoteMd5 {
      state.files[relPath] = SyncFileBaseline(
        baseMd5: localMd5,
        remoteFileId: remote.id,
        remoteModifiedMs: remote.modifiedTimeMs,
        localSaveTsMs: localPayload?.updatedAtMs ?? 0)
      result.unchanged += 1
      return
    }

    let remotePayload = SyncLocksPayload.decode(remoteBytes)
    guard let lp = localPayload, let rp = remotePayload else {
      if let rp = remotePayload {
        saveStore.applyLockedSlots(Set(rp.lockedSlots))
        try remoteBytes.write(to: saveStore.locksFileURL, options: .atomic)
        state.files[relPath] = SyncFileBaseline(
          baseMd5: remoteMd5,
          remoteFileId: remote.id,
          remoteModifiedMs: remote.modifiedTimeMs,
          localSaveTsMs: rp.updatedAtMs)
        result.downloaded += 1
        result.savesUpdatedLocally = true
      } else if let lp = localPayload {
        let uploaded = try await uploadWithStaleIdFallback(
          name: "locks.json",
          parentId: savesFolderId,
          existingFileId: remote.id,
          data: localData,
          modifiedTimeMs: lp.updatedAtMs)
        try ensureSessionValid(expectedGeneration)
        state.files[relPath] = SyncFileBaseline(
          baseMd5: localMd5,
          remoteFileId: uploaded.id,
          remoteModifiedMs: uploaded.modifiedTimeMs,
          localSaveTsMs: lp.updatedAtMs)
        result.uploaded += 1
      }
      return
    }

    let delta = abs(lp.updatedAtMs - rp.updatedAtMs)
    if lp.updatedAtMs > 0 && rp.updatedAtMs > 0 && delta >= Self.timestampSkewGuardMs {
      if lp.updatedAtMs > rp.updatedAtMs {
        let uploaded = try await uploadWithStaleIdFallback(
          name: "locks.json",
          parentId: savesFolderId,
          existingFileId: remote.id,
          data: localData,
          modifiedTimeMs: lp.updatedAtMs)
        try ensureSessionValid(expectedGeneration)
        state.files[relPath] = SyncFileBaseline(
          baseMd5: localMd5,
          remoteFileId: uploaded.id,
          remoteModifiedMs: uploaded.modifiedTimeMs,
          localSaveTsMs: lp.updatedAtMs)
        result.uploaded += 1
        result.autoResolved += 1
      } else {
        saveStore.applyLockedSlots(Set(rp.lockedSlots))
        try remoteBytes.write(to: saveStore.locksFileURL, options: .atomic)
        state.files[relPath] = SyncFileBaseline(
          baseMd5: remoteMd5,
          remoteFileId: remote.id,
          remoteModifiedMs: remote.modifiedTimeMs,
          localSaveTsMs: rp.updatedAtMs)
        result.downloaded += 1
        result.autoResolved += 1
        result.savesUpdatedLocally = true
      }
    } else {
      // Union of lockedSlots.
      let unionSlots = Array(Set(lp.lockedSlots).union(rp.lockedSlots)).sorted()
      let mergedTs = max(lp.updatedAtMs, rp.updatedAtMs, nowMs())
      let merged = SyncLocksPayload(version: 1, updatedAtMs: mergedTs, lockedSlots: unionSlots)
      let mergedData = merged.encodeDeterministic()
      let mergedMd5 = SyncHashing.md5Hex(mergedData)
      saveStore.applyLockedSlots(Set(unionSlots))
      try mergedData.write(to: saveStore.locksFileURL, options: .atomic)
      let uploaded = try await uploadWithStaleIdFallback(
        name: "locks.json",
        parentId: savesFolderId,
        existingFileId: remote.id,
        data: mergedData,
        modifiedTimeMs: mergedTs)
      try ensureSessionValid(expectedGeneration)
      state.files[relPath] = SyncFileBaseline(
        baseMd5: mergedMd5,
        remoteFileId: uploaded.id,
        remoteModifiedMs: uploaded.modifiedTimeMs,
        localSaveTsMs: mergedTs)
      result.uploaded += 1
      result.autoResolved += 1
      result.savesUpdatedLocally = true
    }
  }

  /// Ensures local `saves/locks.json` matches `.lock` sidecars without bumping `updatedAtMs` when
  /// the locked slot set is unchanged.
  private func reconcileLocalLocksFile(hasBaseline: Bool) -> Data? {
    let actualLocked = saveStore.lockedSlots()
    let locksURL = saveStore.locksFileURL
    if let existingData = try? Data(contentsOf: locksURL),
      let existingPayload = SyncLocksPayload.decode(existingData),
      existingPayload.lockedSlots == actualLocked
    {
      return existingData
    }
    if actualLocked.isEmpty && !hasBaseline
      && !FileManager.default.fileExists(atPath: locksURL.path)
    {
      return nil
    }
    let payload = SyncLocksPayload(version: 1, updatedAtMs: nowMs(), lockedSlots: actualLocked)
    let data = payload.encodeDeterministic()
    try? data.write(to: locksURL, options: .atomic)
    return data
  }

  // MARK: - system.json Sync

  private func syncSystemFile(
    rootFolderId: String,
    remoteFile: DriveRemoteFile?,
    expectedGeneration: UInt64,
    state: inout SyncBaselineState,
    result: inout CloudSyncResult
  ) async throws {
    let relPath = Self.systemRelativePath
    let localInfo = SystemDataMerger.withFileLock(for: systemFileURL) {
      readLocalFile(at: systemFileURL)
    }
    let base = state.files[relPath]

    if localInfo == nil && remoteFile == nil {
      state.files.removeValue(forKey: relPath)
      return
    }

    // Local exists, remote absent -> upload local `system.json` (never auto-delete system
    // progress).
    if let local = localInfo, remoteFile == nil {
      let uploaded = try await client.uploadFile(
        name: "system.json",
        parentId: rootFolderId,
        existingFileId: nil,
        mimeType: Self.jsonMimeType,
        data: local.data,
        modifiedTimeMs: local.mtimeMs > 0 ? local.mtimeMs : nil)
      try ensureSessionValid(expectedGeneration)
      state.files[relPath] = SyncFileBaseline(
        baseMd5: local.md5,
        remoteFileId: uploaded.id,
        remoteModifiedMs: uploaded.modifiedTimeMs,
        localSaveTsMs: local.mtimeMs)
      result.uploaded += 1
      return
    }

    // Remote exists, local absent -> download `system.json` (union-merging under the shared
    // `system.json` lock if local progress appeared concurrently).
    if localInfo == nil, let remote = remoteFile {
      let bytes = try await client.downloadFile(fileId: remote.id)
      try ensureSessionValid(expectedGeneration)
      let outcome = try SystemDataMerger.applyRemoteSync(
        remoteData: bytes,
        expectedLocalMd5: nil,
        forceMerge: false,
        to: systemFileURL)
      try await finalizeSystemSyncWrite(
        outcome: outcome,
        remote: remote,
        remoteBytes: bytes,
        localMtimeMs: 0,
        rootFolderId: rootFolderId,
        expectedGeneration: expectedGeneration,
        state: &state,
        result: &result)
      return
    }

    // Both exist.
    guard let local = localInfo, let remote = remoteFile else { return }
    var downloadedRemoteBytes: Data?
    let effectiveRemoteMd5: String
    if let md5 = remote.md5Checksum, !md5.isEmpty {
      effectiveRemoteMd5 = md5
    } else {
      let bytes = try await client.downloadFile(fileId: remote.id)
      downloadedRemoteBytes = bytes
      effectiveRemoteMd5 = SyncHashing.md5Hex(bytes)
    }

    if local.md5 == effectiveRemoteMd5 {
      state.files[relPath] = SyncFileBaseline(
        baseMd5: local.md5,
        remoteFileId: remote.id,
        remoteModifiedMs: remote.modifiedTimeMs,
        localSaveTsMs: local.mtimeMs)
      result.unchanged += 1
      return
    }

    let localChanged = (base == nil) || (local.md5 != base!.baseMd5)
    let remoteChanged = (base == nil) || (effectiveRemoteMd5 != base!.baseMd5)

    if localChanged && !remoteChanged {
      let uploaded = try await uploadWithStaleIdFallback(
        name: "system.json",
        parentId: rootFolderId,
        existingFileId: remote.id,
        data: local.data,
        modifiedTimeMs: local.mtimeMs > 0 ? local.mtimeMs : nil)
      try ensureSessionValid(expectedGeneration)
      state.files[relPath] = SyncFileBaseline(
        baseMd5: local.md5,
        remoteFileId: uploaded.id,
        remoteModifiedMs: uploaded.modifiedTimeMs,
        localSaveTsMs: local.mtimeMs)
      result.uploaded += 1
      return
    }

    if !localChanged && remoteChanged {
      let bytes: Data
      if let cached = downloadedRemoteBytes {
        bytes = cached
      } else {
        bytes = try await client.downloadFile(fileId: remote.id)
      }
      try ensureSessionValid(expectedGeneration)
      let outcome = try SystemDataMerger.applyRemoteSync(
        remoteData: bytes,
        expectedLocalMd5: local.md5,
        forceMerge: false,
        to: systemFileURL)
      try await finalizeSystemSyncWrite(
        outcome: outcome,
        remote: remote,
        remoteBytes: bytes,
        localMtimeMs: local.mtimeMs,
        rootFolderId: rootFolderId,
        expectedGeneration: expectedGeneration,
        state: &state,
        result: &result)
      return
    }

    // Conflict: perform locked lossless union merge. If either JSON is unparseable, emit
    // SyncConflict!
    let remoteBytes: Data
    if let cached = downloadedRemoteBytes {
      remoteBytes = cached
    } else {
      remoteBytes = try await client.downloadFile(fileId: remote.id)
    }
    try ensureSessionValid(expectedGeneration)
    let remoteMd5 = SyncHashing.md5Hex(remoteBytes)
    if local.md5 == remoteMd5 {
      state.files[relPath] = SyncFileBaseline(
        baseMd5: local.md5,
        remoteFileId: remote.id,
        remoteModifiedMs: remote.modifiedTimeMs,
        localSaveTsMs: local.mtimeMs)
      result.unchanged += 1
      return
    }

    let outcome = try SystemDataMerger.applyRemoteSync(
      remoteData: remoteBytes,
      expectedLocalMd5: local.md5,
      forceMerge: true,
      fallbackLocalData: local.data,
      to: systemFileURL)
    try await finalizeSystemSyncWrite(
      outcome: outcome,
      remote: remote,
      remoteBytes: remoteBytes,
      localMtimeMs: local.mtimeMs,
      rootFolderId: rootFolderId,
      expectedGeneration: expectedGeneration,
      state: &state,
      result: &result)
  }

  private func finalizeSystemSyncWrite(
    outcome: SystemDataMerger.SystemSyncWriteOutcome,
    remote: DriveRemoteFile,
    remoteBytes: Data,
    localMtimeMs: Int64,
    rootFolderId: String,
    expectedGeneration: UInt64,
    state: inout SyncBaselineState,
    result: inout CloudSyncResult
  ) async throws {
    let relPath = Self.systemRelativePath
    switch outcome {
    case .wroteRemote(let written):
      state.files[relPath] = SyncFileBaseline(
        baseMd5: SyncHashing.md5Hex(written),
        remoteFileId: remote.id,
        remoteModifiedMs: remote.modifiedTimeMs,
        localSaveTsMs: remote.modifiedTimeMs)
      result.downloaded += 1
      result.systemUpdatedLocally = true

    case .merged(let mergedData):
      let mergedMd5 = SyncHashing.md5Hex(mergedData)
      let remoteMd5 = SyncHashing.md5Hex(remoteBytes)
      result.systemUpdatedLocally = true
      result.mergedSystem = true
      if mergedMd5 != remoteMd5 {
        let uploaded = try await uploadWithStaleIdFallback(
          name: "system.json",
          parentId: rootFolderId,
          existingFileId: remote.id,
          data: mergedData,
          modifiedTimeMs: nowMs())
        try ensureSessionValid(expectedGeneration)
        state.files[relPath] = SyncFileBaseline(
          baseMd5: mergedMd5,
          remoteFileId: uploaded.id,
          remoteModifiedMs: uploaded.modifiedTimeMs,
          localSaveTsMs: nowMs())
        result.uploaded += 1
      } else {
        state.files[relPath] = SyncFileBaseline(
          baseMd5: mergedMd5,
          remoteFileId: remote.id,
          remoteModifiedMs: remote.modifiedTimeMs,
          localSaveTsMs: remote.modifiedTimeMs)
        result.downloaded += 1
      }

    case .unparseable(let localData):
      result.conflicts.append(
        SyncConflict(
          relativePath: relPath,
          kind: .systemData,
          slot: nil,
          reason: .unparseableSystemData,
          localLocked: false,
          localVersion: SyncSaveSnapshot(
            timestampMs: localMtimeMs, timestampReliable: false,
            previewCn: L10n.tr(.syncLocalSystemPreview, localData.count),
            sizeBytes: localData.count),
          remoteVersion: SyncSaveSnapshot(
            timestampMs: remote.modifiedTimeMs, timestampReliable: false,
            previewCn: L10n.tr(.syncCloudSystemPreview, remoteBytes.count),
            sizeBytes: remoteBytes.count),
          localBytes: localData,
          remoteBytes: remoteBytes,
          remoteFileId: remote.id,
          remoteModifiedMs: remote.modifiedTimeMs))
    }
  }

  // MARK: - Helpers

  private struct LocalFileInfo {
    let data: Data
    let md5: String
    let mtimeMs: Int64
  }

  private func readLocalFile(at url: URL) -> LocalFileInfo? {
    guard let data = try? Data(contentsOf: url) else { return nil }
    let mtimeMs: Int64 = {
      guard let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
        let date = attrs[.modificationDate] as? Date
      else { return 0 }
      return Int64((date.timeIntervalSince1970 * 1000.0).rounded())
    }()
    return LocalFileInfo(data: data, md5: SyncHashing.md5Hex(data), mtimeMs: mtimeMs)
  }

  private func localFileStillMatches(url: URL, expectedMd5: String?) -> Bool {
    readLocalFile(at: url)?.md5 == expectedMd5
  }

  private nonisolated func writeConflictBackup(relativePath: String, data: Data) {
    let fm = FileManager.default
    try? fm.createDirectory(at: conflictsBackupDir, withIntermediateDirectories: true)
    let baseName = ((relativePath as NSString).lastPathComponent as NSString).deletingPathExtension
    let backupName = "\(baseName).conflict-\(nowMs()).bak"
    let backupURL = conflictsBackupDir.appendingPathComponent(backupName)
    try? data.write(to: backupURL, options: .atomic)
  }

  /// Always re-resolves `WA2Port Sync` and `WA2Port Sync/saves` by name (with `trashed = false`) so
  /// a trashed/recreated folder is never mistaken for an empty folder that deletes local saves.
  /// When either folder ID changes, drops the affected baseline entries so local saves re-upload.
  private func ensureFolders(state: inout SyncBaselineState) async throws -> (
    rootId: String, savesId: String
  ) {
    let rootFolder = try await client.findOrCreateFolder(
      name: Self.rootFolderName, parentId: "root")
    let savesFolder = try await client.findOrCreateFolder(
      name: Self.savesFolderName, parentId: rootFolder.id)

    if let previousRootId = state.rootFolderId, !previousRootId.isEmpty,
      previousRootId != rootFolder.id
    {
      state.files.removeAll()
    } else if let previousSavesId = state.savesFolderId, !previousSavesId.isEmpty,
      previousSavesId != savesFolder.id
    {
      let prefix = "\(Self.savesFolderName)/"
      state.files = state.files.filter { !$0.key.hasPrefix(prefix) }
    }

    state.rootFolderId = rootFolder.id
    state.savesFolderId = savesFolder.id
    if let serverIdentifier {
      state.serverUrl = serverIdentifier
    }
    return (rootFolder.id, savesFolder.id)
  }

  private static func isAuthError(_ error: Error) -> Bool {
    if let err = error as? GoogleDriveSyncError, err == .unauthorized {
      return true
    }
    if let err = error as? WebDavError, case .unauthorized = err {
      return true
    }
    return false
  }

  private static func isNotFoundError(_ error: Error) -> Bool {
    if let err = error as? GoogleDriveSyncError, case .http(let status, _, _) = err, status == 404 {
      return true
    }
    if let err = error as? WebDavError {
      switch err {
      case .notFound: return true
      case .http(let status, _): return status == 404
      default: return false
      }
    }
    return false
  }

  private func uploadWithStaleIdFallback(
    name: String,
    parentId: String,
    existingFileId: String?,
    data: Data,
    modifiedTimeMs: Int64?
  ) async throws -> DriveRemoteFile {
    do {
      return try await client.uploadFile(
        name: name,
        parentId: parentId,
        existingFileId: existingFileId,
        mimeType: Self.jsonMimeType,
        data: data,
        modifiedTimeMs: modifiedTimeMs)
    } catch {
      if existingFileId != nil, Self.isNotFoundError(error) {
        return try await client.uploadFile(
          name: name,
          parentId: parentId,
          existingFileId: nil,
          mimeType: Self.jsonMimeType,
          data: data,
          modifiedTimeMs: modifiedTimeMs)
      }
      throw error
    }
  }

  private func trashIgnoringNotFound(fileId: String) async throws {
    do {
      try await client.trashFile(fileId: fileId)
    } catch {
      if Self.isNotFoundError(error) {
        return
      }
      throw error
    }
  }

  private func latestByName(_ files: [DriveRemoteFile]) -> [String: DriveRemoteFile] {
    var out: [String: DriveRemoteFile] = [:]
    for f in files where !f.isFolder && !f.trashed {
      if let existing = out[f.name] {
        if f.modifiedTimeMs > existing.modifiedTimeMs {
          out[f.name] = f
        }
      } else {
        out[f.name] = f
      }
    }
    return out
  }
}
