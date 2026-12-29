// Copyright 2026 Google LLC
//
// Save slots as JSON files under Application Support/saves:
// `quick.json` (slot 0), `slot_NN.json` (1...slotCount), `auto.json` (-1, autosave),
// `undo.json` (-2, state replaced by the last in-session load). Writing the quick
// slot first copies the previous file to `quick.prev.json` so it can be undone.
// User slots may be locked with `.lock` sidecars. Writes are atomic.

import Combine
import Foundation
import UIKit

/// Lightweight description of a save slot for the Save/Load grid.
public struct SlotMeta: Identifiable {
  public var id: Int { slot }
  public let slot: Int
  public let timestamp: Int64
  public let scene: String
  public let previewJp: String
  public let previewCn: String
  public let thumbnail: UIImage?
  public let locked: Bool
}

public final class SaveStore: @unchecked Sendable {
  public static let quickSlot = 0
  public static let autoSlot = -1
  public static let undoSlot = -2
  public static let slotCount = 36

  /// Slots shown in the Load grid / considered for 「继续」, in display order.
  public static var continuableSlots: [Int] { [autoSlot, quickSlot] + Array(1...slotCount) }

  private struct PendingAutoSave {
    let sequence: UInt64
    let generation: UInt64
    let writeEpoch: UInt64
    let json: String
  }

  private struct AutoSaveWriteOutcome {
    let wrote: Bool
    let shouldNotifyMutation: Bool
    let sequence: UInt64
  }

  private let dir: URL
  private let lock = NSLock()
  private let autoSaveQueue = DispatchQueue(
    label: "com.wa2port.savestore.autosave", qos: .utility)
  private let autoSaveStateLock = NSLock()
  private let onBeforeAutoSaveWrite: (@Sendable (String) -> Void)?

  // Guarded exclusively by `autoSaveStateLock` (leaf lock: never acquire `lock`, call
  // `autoSaveQueue.sync`, perform disk I/O, or invoke external callbacks while holding it).
  private var autoSaveGeneration: UInt64 = 0
  private var autoSaveWriteEpoch: UInt64 = 0
  private var autoSaveSequence: UInt64 = 0
  private var lastWrittenAutoSaveSequence: UInt64 = 0
  private var pendingAutoSave: PendingAutoSave?
  private var inFlightAutoSaveGeneration: UInt64?
  private var autoSaveDrainScheduled = false
  private var suppressedAutoSaveMutationUpToSequence: UInt64 = 0

  /// Fires on the main queue whenever local saves or locks change (user action or cloud sync).
  public let didChange = PassthroughSubject<Void, Never>()
  /// Optional hook invoked after user-initiated save/delete/lock mutations (never for undoSlot or
  /// sync writes).
  public var onUserMutation: (() -> Void)?

  public var directory: URL { dir }
  public var locksFileURL: URL { dir.appendingPathComponent("locks.json") }

  public init(
    dir: URL = AppPaths.savesDir,
    onBeforeAutoSaveWrite: (@Sendable (String) -> Void)? = nil
  ) {
    self.dir = dir
    self.onBeforeAutoSaveWrite = onBeforeAutoSaveWrite
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
  }

  public static func fileName(for slot: Int) -> String {
    switch slot {
    case autoSlot: return "auto.json"
    case undoSlot: return "undo.json"
    case quickSlot: return "quick.json"
    default:
      return String(format: "slot_%02d.json", locale: Locale(identifier: "en_US_POSIX"), slot)
    }
  }

  public static func lockFileName(for slot: Int) -> String {
    slot == quickSlot
      ? "quick.lock"
      : String(format: "slot_%02d.lock", locale: Locale(identifier: "en_US_POSIX"), slot)
  }

  public func url(_ slot: Int) -> URL { dir.appendingPathComponent(Self.fileName(for: slot)) }
  private func lockURL(_ slot: Int) -> URL {
    dir.appendingPathComponent(Self.lockFileName(for: slot))
  }
  private var quickPrevURL: URL { dir.appendingPathComponent("quick.prev.json") }

  public func exists(_ slot: Int) -> Bool { FileManager.default.fileExists(atPath: url(slot).path) }

  public func isLocked(_ slot: Int) -> Bool {
    slot >= 0 && FileManager.default.fileExists(atPath: lockURL(slot).path)
  }

  public func setLocked(_ slot: Int, _ locked: Bool) {
    guard slot >= 0 && slot <= Self.slotCount else { return }
    lock.lock()
    if locked {
      try? Data("1".utf8).write(to: lockURL(slot), options: .atomic)
    } else {
      try? FileManager.default.removeItem(at: lockURL(slot))
    }
    writeLocksMetadataUnlocked(
      updatedAtMs: Int64((Date().timeIntervalSince1970 * 1000.0).rounded()))
    lock.unlock()
    notifyDidChange()
    onUserMutation?()
  }

  /// Sorted list of currently locked user slots (`0...slotCount`).
  public func lockedSlots() -> [Int] {
    lock.lock()
    defer { lock.unlock() }
    return lockedSlotsUnlocked()
  }

  private func lockedSlotsUnlocked() -> [Int] {
    let fm = FileManager.default
    var out: [Int] = []
    for slot in 0...Self.slotCount {
      if fm.fileExists(atPath: lockURL(slot).path) {
        out.append(slot)
      }
    }
    return out
  }

  private func writeLocksMetadataUnlocked(updatedAtMs: Int64) {
    let slots = lockedSlotsUnlocked()
    let json =
      "{\"version\":1,\"updatedAtMs\":\(updatedAtMs),\"lockedSlots\":[\(slots.map(String.init).joined(separator: ","))]}"
    try? Data(json.utf8).write(to: locksFileURL, options: .atomic)
  }

  /// Reconciles `.lock` sidecars to match `slots` (used by Cloud Sync; does not fire
  /// `onUserMutation`).
  public func applyLockedSlots(_ slots: Set<Int>) {
    lock.lock()
    let fm = FileManager.default
    for slot in 0...Self.slotCount {
      let url = lockURL(slot)
      if slots.contains(slot) {
        if !fm.fileExists(atPath: url.path) {
          try? Data("1".utf8).write(to: url, options: .atomic)
        }
      } else {
        if fm.fileExists(atPath: url.path) {
          try? fm.removeItem(at: url)
        }
      }
    }
    lock.unlock()
    notifyDidChange()
  }

  /// Atomically writes raw save bytes for Cloud Sync (bypasses `.lock` guard and
  /// `quick.prev.json`).
  public func writeRawForSync(_ slot: Int, data: Data) throws {
    try lock.withLock {
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      try data.write(to: url(slot), options: .atomic)
      if slot == Self.autoSlot {
        invalidatePendingAutoSavesForDirectMutationUnlocked()
      }
    }
    notifyDidChange()
  }

  /// Removes a save file (and its `.lock` sidecar if any) for Cloud Sync.
  public func deleteForSync(_ slot: Int) {
    lock.lock()
    let fm = FileManager.default
    try? fm.removeItem(at: url(slot))
    if slot >= 0 {
      try? fm.removeItem(at: lockURL(slot))
    }
    if slot == Self.autoSlot {
      invalidatePendingAutoSavesForDirectMutationUnlocked()
    }
    lock.unlock()
    notifyDidChange()
  }

  /// Atomically verifies under `lock` that `slot` still matches `expectedMd5` (and
  /// `expectedMtimeMs` when provided) — or is still absent when `expectedMd5 == nil` — before
  /// optionally invoking `beforeWrite` and atomically writing `data`. Returns `true` when written,
  /// or `false` if the local file (or its lock state when `rejectIfLocked` is `true`) changed
  /// concurrently.
  @discardableResult
  public func writeRawIfLocalUnchanged(
    _ slot: Int,
    expectedMd5: String?,
    expectedMtimeMs: Int64? = nil,
    rejectIfLocked: Bool = false,
    data: Data,
    beforeWrite: (() -> Void)? = nil
  ) throws -> Bool {
    let wrote: Bool = try lock.withLock {
      if rejectIfLocked && slot >= 0 && isLocked(slot) {
        return false
      }
      guard
        matchesLocalUnlocked(slot, expectedMd5: expectedMd5, expectedMtimeMs: expectedMtimeMs)
      else {
        return false
      }
      beforeWrite?()
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      try data.write(to: url(slot), options: .atomic)
      if slot == Self.autoSlot {
        invalidatePendingAutoSavesForDirectMutationUnlocked()
      }
      return true
    }
    if wrote {
      notifyDidChange()
    }
    return wrote
  }

  /// Atomically verifies under `lock` that `slot` still matches `expectedMd5` (and
  /// `expectedMtimeMs` when provided) before optionally invoking `beforeDelete` and removing the
  /// save file (and its `.lock` sidecar if any). Returns `true` when deleted, or `false` if the
  /// local file (or its lock state when `rejectIfLocked` is `true`) changed concurrently.
  @discardableResult
  public func deleteIfLocalUnchanged(
    _ slot: Int,
    expectedMd5: String,
    expectedMtimeMs: Int64? = nil,
    rejectIfLocked: Bool = false,
    beforeDelete: (() -> Void)? = nil
  ) -> Bool {
    let deleted: Bool = lock.withLock {
      if rejectIfLocked && slot >= 0 && isLocked(slot) {
        return false
      }
      guard
        matchesLocalUnlocked(slot, expectedMd5: expectedMd5, expectedMtimeMs: expectedMtimeMs)
      else {
        return false
      }
      beforeDelete?()
      let fm = FileManager.default
      try? fm.removeItem(at: url(slot))
      if slot >= 0 {
        try? fm.removeItem(at: lockURL(slot))
      }
      if slot == Self.autoSlot {
        invalidatePendingAutoSavesForDirectMutationUnlocked()
      }
      return true
    }
    if deleted {
      notifyDidChange()
    }
    return deleted
  }

  private func matchesLocalUnlocked(
    _ slot: Int,
    expectedMd5: String?,
    expectedMtimeMs: Int64?
  ) -> Bool {
    let target = url(slot)
    let fm = FileManager.default
    guard fm.fileExists(atPath: target.path) else {
      return expectedMd5 == nil
    }
    guard let expectedMd5, let currentData = try? Data(contentsOf: target) else {
      return false
    }
    guard SyncHashing.md5Hex(currentData) == expectedMd5.lowercased() else {
      return false
    }
    if let expectedMtimeMs {
      guard let attrs = try? fm.attributesOfItem(atPath: target.path),
        let date = attrs[.modificationDate] as? Date
      else {
        return false
      }
      let currentMtimeMs = Int64((date.timeIntervalSince1970 * 1000.0).rounded())
      if currentMtimeMs != expectedMtimeMs {
        return false
      }
    }
    return true
  }

  // MARK: - Serialized Auto-Save Pipeline

  /// Advances the auto-save session generation, dropping any unstarted queued autosave from earlier
  /// sessions and waiting for any in-flight write to finish before returning.
  public func beginAutoSaveGeneration() -> UInt64 {
    let (generation, needsBarrier) = autoSaveStateLock.withLock { () -> (UInt64, Bool) in
      autoSaveGeneration &+= 1
      pendingAutoSave = nil
      return (autoSaveGeneration, inFlightAutoSaveGeneration != nil || autoSaveDrainScheduled)
    }
    if needsBarrier {
      autoSaveQueue.sync {}
    }
    return generation
  }

  /// Invalidates `generation` so a disposed session's queued or future autosaves cannot overwrite
  /// `auto.json`, and waits for any in-flight write belonging to `generation` to finish.
  public func invalidateAutoSaveGeneration(_ generation: UInt64) {
    let needsBarrier = autoSaveStateLock.withLock { () -> Bool in
      if autoSaveGeneration == generation {
        autoSaveGeneration &+= 1
      }
      if pendingAutoSave?.generation == generation {
        pendingAutoSave = nil
      }
      return inFlightAutoSaveGeneration == generation
    }
    if needsBarrier {
      autoSaveQueue.sync {}
    }
  }

  /// Enqueues an asynchronous, serialized, latest-snapshot-coalescing write to `auto.json`. Returns
  /// `false` if `generation` is stale (session disposed or superseded).
  @discardableResult
  public func enqueueAutoSave(_ json: String, generation: UInt64? = nil) -> Bool {
    let (accepted, shouldSchedule) = autoSaveStateLock.withLock { () -> (Bool, Bool) in
      let effectiveGen: UInt64
      if let generation {
        guard generation == autoSaveGeneration else { return (false, false) }
        effectiveGen = generation
      } else {
        effectiveGen = autoSaveGeneration
      }
      autoSaveSequence &+= 1
      pendingAutoSave = PendingAutoSave(
        sequence: autoSaveSequence,
        generation: effectiveGen,
        writeEpoch: autoSaveWriteEpoch,
        json: json)
      if !autoSaveDrainScheduled {
        autoSaveDrainScheduled = true
        return (true, true)
      }
      return (true, false)
    }
    if shouldSchedule {
      autoSaveQueue.async {
        self.drainAutoSaveQueue()
      }
    }
    return accepted
  }

  /// Synchronously writes `json` to `auto.json` via the serial auto-save queue, coalescing past any
  /// older unstarted snapshot and waiting for any in-flight write to finish first. Returns `false`
  /// if `generation` is stale or the disk write fails.
  @discardableResult
  public func writeAutoSaveSync(
    _ json: String,
    generation: UInt64? = nil,
    suppressMutationNotification: Bool = false
  ) -> Bool {
    let targetSequence: UInt64? = autoSaveStateLock.withLock {
      let effectiveGen: UInt64
      if let generation {
        guard generation == autoSaveGeneration else { return nil }
        effectiveGen = generation
      } else {
        effectiveGen = autoSaveGeneration
      }
      autoSaveSequence &+= 1
      let seq = autoSaveSequence
      if suppressMutationNotification {
        suppressedAutoSaveMutationUpToSequence = max(suppressedAutoSaveMutationUpToSequence, seq)
      }
      pendingAutoSave = PendingAutoSave(
        sequence: seq,
        generation: effectiveGen,
        writeEpoch: autoSaveWriteEpoch,
        json: json)
      return seq
    }
    guard let targetSequence else { return false }

    let outcome = drainPendingAutoSaveSynchronously()
    if outcome.wrote {
      notifyDidChange()
      if outcome.shouldNotifyMutation {
        onUserMutation?()
      }
      return true
    }
    return autoSaveStateLock.withLock { lastWrittenAutoSaveSequence >= targetSequence }
  }

  /// Synchronously drains any already-queued or in-flight auto-save writes onto disk without
  /// capturing a fresh snapshot. Pass `suppressMutationNotification: true` before Cloud Sync reads
  /// disk so pre-sync flushes do not trigger a redundant `onUserMutation` / follow-up sync cycle.
  public func flushPendingAutoSave(suppressMutationNotification: Bool = false) {
    let needsDrain = autoSaveStateLock.withLock { () -> Bool in
      if suppressMutationNotification {
        suppressedAutoSaveMutationUpToSequence = max(
          suppressedAutoSaveMutationUpToSequence, autoSaveSequence)
      }
      return pendingAutoSave != nil || inFlightAutoSaveGeneration != nil || autoSaveDrainScheduled
    }
    guard needsDrain else { return }

    let outcome = drainPendingAutoSaveSynchronously()
    if outcome.wrote {
      notifyDidChange()
      if outcome.shouldNotifyMutation {
        onUserMutation?()
      }
    }
  }

  /// Invalidates any older queued auto-save snapshot when `auto.json` is mutated directly
  /// (`write`/`delete` or Cloud Sync download/delete). Caller must hold `lock`.
  private func invalidatePendingAutoSavesForDirectMutationUnlocked() {
    autoSaveStateLock.withLock {
      autoSaveWriteEpoch &+= 1
      pendingAutoSave = nil
    }
  }

  private func drainAutoSaveQueue() {
    while true {
      let nextItem: PendingAutoSave? = autoSaveStateLock.withLock {
        guard let item = pendingAutoSave else {
          inFlightAutoSaveGeneration = nil
          autoSaveDrainScheduled = false
          return nil
        }
        pendingAutoSave = nil
        inFlightAutoSaveGeneration = item.generation
        return item
      }
      guard let item = nextItem else { return }

      let outcome = performAutoSaveWriteOnQueue(item)
      autoSaveStateLock.withLock {
        inFlightAutoSaveGeneration = nil
      }
      if outcome.wrote {
        notifyDidChange()
        if outcome.shouldNotifyMutation {
          scheduleAutoSaveUserMutationNotification(sequence: outcome.sequence)
        }
      }
    }
  }

  private func drainPendingAutoSaveSynchronously() -> AutoSaveWriteOutcome {
    autoSaveQueue.sync {
      var lastOutcome = AutoSaveWriteOutcome(wrote: false, shouldNotifyMutation: false, sequence: 0)
      while true {
        let nextItem: PendingAutoSave? = autoSaveStateLock.withLock {
          guard let item = pendingAutoSave else {
            inFlightAutoSaveGeneration = nil
            return nil
          }
          pendingAutoSave = nil
          inFlightAutoSaveGeneration = item.generation
          return item
        }
        guard let item = nextItem else { return lastOutcome }

        let outcome = performAutoSaveWriteOnQueue(item)
        autoSaveStateLock.withLock {
          inFlightAutoSaveGeneration = nil
        }
        if outcome.wrote {
          lastOutcome = outcome
        }
      }
    }
  }

  /// Runs exclusively on `autoSaveQueue` (never sync-hops to `@MainActor` or invokes user
  /// callbacks). Writes `item` to `auto.json` unless its session generation or direct-write epoch
  /// has been superseded.
  private func performAutoSaveWriteOnQueue(_ item: PendingAutoSave) -> AutoSaveWriteOutcome {
    let stillCurrentBeforeHook = autoSaveStateLock.withLock {
      item.generation == autoSaveGeneration && item.writeEpoch == autoSaveWriteEpoch
    }
    guard stillCurrentBeforeHook else {
      return AutoSaveWriteOutcome(
        wrote: false, shouldNotifyMutation: false, sequence: item.sequence)
    }

    onBeforeAutoSaveWrite?(item.json)

    let target = url(Self.autoSlot)
    let wrote: Bool = lock.withLock {
      let stillCurrent = autoSaveStateLock.withLock {
        item.generation == autoSaveGeneration && item.writeEpoch == autoSaveWriteEpoch
      }
      guard stillCurrent else { return false }
      do {
        try Data(item.json.utf8).write(to: target, options: .atomic)
        return true
      } catch {
        return false
      }
    }
    guard wrote else {
      return AutoSaveWriteOutcome(
        wrote: false, shouldNotifyMutation: false, sequence: item.sequence)
    }
    let shouldNotifyMutation = autoSaveStateLock.withLock { () -> Bool in
      lastWrittenAutoSaveSequence = max(lastWrittenAutoSaveSequence, item.sequence)
      return item.sequence > suppressedAutoSaveMutationUpToSequence
    }
    return AutoSaveWriteOutcome(
      wrote: true, shouldNotifyMutation: shouldNotifyMutation, sequence: item.sequence)
  }

  private func scheduleAutoSaveUserMutationNotification(sequence: UInt64) {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      let suppressed = self.autoSaveStateLock.withLock {
        sequence <= self.suppressedAutoSaveMutationUpToSequence
      }
      guard !suppressed else { return }
      self.onUserMutation?()
    }
  }

  private func notifyDidChange() {
    if Thread.isMainThread {
      didChange.send()
    } else {
      DispatchQueue.main.async { [weak self] in
        self?.didChange.send()
      }
    }
  }

  /// Writes [json] to [slot]; false when locked or the write failed.
  @discardableResult
  public func write(_ slot: Int, json: String) -> Bool {
    lock.lock()
    if slot >= 0 && isLocked(slot) {
      lock.unlock()
      return false
    }
    let fm = FileManager.default
    let target = url(slot)
    if slot == Self.quickSlot {
      try? fm.removeItem(at: quickPrevURL)
      if fm.fileExists(atPath: target.path) { try? fm.copyItem(at: target, to: quickPrevURL) }
    }
    do {
      try Data(json.utf8).write(to: target, options: .atomic)
      if slot == Self.autoSlot {
        invalidatePendingAutoSavesForDirectMutationUnlocked()
      }
      lock.unlock()
      notifyDidChange()
      if slot >= Self.autoSlot {
        onUserMutation?()
      }
      return true
    } catch {
      lock.unlock()
      return false
    }
  }

  public func read(_ slot: Int) -> String? {
    guard let d = try? Data(contentsOf: url(slot)) else { return nil }
    return String(data: d, encoding: .utf8)
  }

  @discardableResult
  public func delete(_ slot: Int) -> Bool {
    lock.lock()
    if slot >= 0 && isLocked(slot) {
      lock.unlock()
      return false
    }
    let ok = (try? FileManager.default.removeItem(at: url(slot))) != nil
    if ok && slot == Self.autoSlot {
      invalidatePendingAutoSavesForDirectMutationUnlocked()
    }
    lock.unlock()
    if ok {
      notifyDidChange()
      if slot >= Self.autoSlot {
        onUserMutation?()
      }
    }
    return ok
  }

  /// Undoes the last quick save (restores `quick.prev.json`, or deletes `quick.json`).
  public func restoreQuickPrev() {
    lock.lock()
    let fm = FileManager.default
    let quick = url(Self.quickSlot)
    try? fm.removeItem(at: quick)
    if fm.fileExists(atPath: quickPrevURL.path) {
      try? fm.moveItem(at: quickPrevURL, to: quick)
    }
    lock.unlock()
    notifyDidChange()
    onUserMutation?()
  }

  public func meta(_ slot: Int) -> SlotMeta? {
    guard let json = read(slot), let p = WA2Engine.savePreview(json) else { return nil }
    let ts = (p["timestamp"] as? NSNumber)?.int64Value ?? 0
    let thumb = (p["thumbnail"] as? String).flatMap(Self.decodeThumbnail)
    return SlotMeta(
      slot: slot, timestamp: ts, scene: p["scene"] as? String ?? "",
      previewJp: p["previewJp"] as? String ?? "", previewCn: p["previewCn"] as? String ?? "",
      thumbnail: thumb, locked: isLocked(slot))
  }

  /// Metadata of every existing continuable slot keyed by slot number.
  public func listMeta() -> [Int: SlotMeta] {
    var out: [Int: SlotMeta] = [:]
    for s in Self.continuableSlots {
      if let m = meta(s) { out[s] = m }
    }
    return out
  }

  /// Newest save among auto / quick / user slots — the title 「继续」 target.
  public func latestContinuable() -> SlotMeta? {
    listMeta().values.max { $0.timestamp < $1.timestamp }
  }

  public static func decodeThumbnail(_ b64: String) -> UIImage? {
    guard !b64.isEmpty, let d = Data(base64Encoded: b64, options: .ignoreUnknownCharacters) else {
      return nil
    }
    return UIImage(data: d)
  }

  public static func slotLabel(_ slot: Int) -> String {
    switch slot {
    case autoSlot: return L10n.tr(.slotAuto)
    case quickSlot: return L10n.tr(.slotQuick)
    default: return String(format: "No.%02d", slot)
    }
  }
}
