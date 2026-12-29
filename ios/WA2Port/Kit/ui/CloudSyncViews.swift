// Copyright 2026 Google LLC
//
// Cloud Sync UI: settings card (`CloudSyncSettingsSection`) for ConfigScreen and
// root-mounted two-choice conflict resolution dialog (`CloudSyncConflictDialog`).

import SwiftUI
import UIKit

// MARK: - Config Screen Cloud Sync Section

public struct CloudSyncSettingsSection: View {
  @ObservedObject var syncManager: CloudSyncManager
  @ObservedObject var settingsStore: SettingsStore
  @ObservedObject private var l10n = L10nStore.shared
  @State private var showAdvanced = false
  @State private var showEditWebDav = false
  @State private var confirmSignOut = false
  @State private var confirmDisconnectWebDav = false

  public init(syncManager: CloudSyncManager, settingsStore: SettingsStore) {
    self.syncManager = syncManager
    self.settingsStore = settingsStore
  }

  private static let timeFormatter: DateFormatter = {
    let f = DateFormatter()
    f.dateFormat = "yyyy/MM/dd HH:mm:ss"
    return f
  }()

  public var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Text(L10n.tr(.syncTitle))
          .font(.system(size: 15, weight: .semibold))
          .foregroundStyle(.white)
        Spacer()
        statusBadge
      }

      providerPicker

      if syncManager.activeProvider == .googleDrive {
        if syncManager.isSignedIn {
          signedInContent
        } else {
          signedOutContent
        }
      } else {
        if syncManager.isWebDavConnected {
          webdavConnectedContent
        } else {
          webdavDisconnectedContent
        }
      }

      if let err = syncManager.lastError, !err.isEmpty {
        HStack(alignment: .top, spacing: 6) {
          Image(systemName: "exclamationmark.triangle.fill")
            .foregroundStyle(Theme.danger)
            .font(.caption)
          Text(err)
            .font(.caption)
            .foregroundStyle(Theme.danger)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
          RoundedRectangle(cornerRadius: 8)
            .fill(Theme.danger.opacity(0.12))
            .overlay(
              RoundedRectangle(cornerRadius: 8).stroke(Theme.danger.opacity(0.35), lineWidth: 1))
        )
      }

      if syncManager.activeProvider == .googleDrive {
        Divider().overlay(Color.white.opacity(0.10))
        advancedDisclosure
      }
    }
    .padding(14)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(
      RoundedRectangle(cornerRadius: 14)
        .fill(Theme.panel.opacity(0.9))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color.white.opacity(0.10), lineWidth: 1))
    )
    .confirmationDialog(
      L10n.tr(.syncSignOutConfirmTitle),
      isPresented: $confirmSignOut,
      titleVisibility: .visible
    ) {
      Button(L10n.tr(.syncSignOutAction), role: .destructive) {
        syncManager.signOut()
      }
      Button(L10n.tr(.cancel), role: .cancel) {}
    }
    .confirmationDialog(
      L10n.tr(.syncWebDavDisconnectConfirmTitle),
      isPresented: $confirmDisconnectWebDav,
      titleVisibility: .visible
    ) {
      Button(L10n.tr(.syncWebDavDisconnectAction), role: .destructive) {
        showEditWebDav = false
        syncManager.disconnectWebDav()
      }
      Button(L10n.tr(.cancel), role: .cancel) {}
    }
  }

  private var providerPicker: some View {
    Picker(
      L10n.tr(.syncProviderLabel),
      selection: Binding(
        get: { syncManager.activeProvider },
        set: { syncManager.selectProvider($0) })
    ) {
      Text("Google Drive").tag(SyncProvider.googleDrive)
      Text("WebDAV").tag(SyncProvider.webdav)
    }
    .pickerStyle(.segmented)
    .disabled(syncManager.isSyncing || syncManager.isSigningIn || syncManager.isTestingWebDav)
  }

  @ViewBuilder
  private var statusBadge: some View {
    if syncManager.isSyncing {
      HStack(spacing: 5) {
        ProgressView().scaleEffect(0.75).tint(Theme.accent)
        Text(L10n.tr(.syncBadgeSyncing))
          .font(.caption2.weight(.semibold))
          .foregroundStyle(Theme.accent)
      }
      .padding(.horizontal, 9)
      .padding(.vertical, 4)
      .background(Capsule().fill(Theme.accent.opacity(0.16)))
    } else if syncManager.isConnected {
      Text(L10n.tr(.syncBadgeConnected))
        .font(.caption2.weight(.semibold))
        .foregroundStyle(Color(red: 0.56, green: 0.83, blue: 0.66))
        .padding(.horizontal, 9)
        .padding(.vertical, 4)
        .background(Capsule().fill(Color(red: 0.56, green: 0.83, blue: 0.66).opacity(0.16)))
    } else {
      Text(L10n.tr(.syncBadgeDisconnected))
        .font(.caption2.weight(.semibold))
        .foregroundStyle(.white.opacity(0.55))
        .padding(.horizontal, 9)
        .padding(.vertical, 4)
        .background(Capsule().fill(Color.white.opacity(0.08)))
    }
  }

  @ViewBuilder
  private var webdavFormFields: some View {
    VStack(alignment: .leading, spacing: 8) {
      VStack(alignment: .leading, spacing: 4) {
        Text(L10n.tr(.syncWebDavServerUrlLabel))
          .font(.caption.weight(.medium))
          .foregroundStyle(.white.opacity(0.8))
        TextField("https://dav.example.com", text: $syncManager.webdavUrl)
          .textFieldStyle(.roundedBorder)
          .font(.caption.monospaced())
          .keyboardType(.URL)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
      }

      VStack(alignment: .leading, spacing: 4) {
        Text(L10n.tr(.syncWebDavUsernameLabel))
          .font(.caption.weight(.medium))
          .foregroundStyle(.white.opacity(0.8))
        TextField(L10n.tr(.syncWebDavUsernamePlaceholder), text: $syncManager.webdavUsername)
          .textFieldStyle(.roundedBorder)
          .font(.caption)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
      }

      VStack(alignment: .leading, spacing: 4) {
        Text(L10n.tr(.syncWebDavPasswordLabel))
          .font(.caption.weight(.medium))
          .foregroundStyle(.white.opacity(0.8))
        SecureField(
          syncManager.hasWebDavPassword
            ? L10n.tr(.syncWebDavPasswordSavedPlaceholder)
            : L10n.tr(.syncWebDavPasswordPlaceholder),
          text: $syncManager.webdavPassword
        )
        .textFieldStyle(.roundedBorder)
        .font(.caption)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
      }

      Button {
        Task {
          let ok = await syncManager.connectWebDav()
          if ok { showEditWebDav = false }
        }
      } label: {
        HStack(spacing: 8) {
          if syncManager.isTestingWebDav {
            ProgressView().tint(.black)
          } else {
            Image(systemName: "checkmark.shield")
          }
          Text(
            syncManager.isTestingWebDav
              ? L10n.tr(.syncWebDavTesting) : L10n.tr(.syncWebDavTestConnectBtn)
          )
          .font(.subheadline.weight(.semibold))
        }
        .foregroundStyle(Color.black)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 10)
        .background(Capsule().fill(Theme.accent))
      }
      .buttonStyle(.plain)
      .disabled(!syncManager.canConnectWebDav)
    }
  }

  @ViewBuilder
  private var webdavDisconnectedContent: some View {
    Text(L10n.tr(.syncWebDavDesc))
      .font(.caption)
      .foregroundStyle(.white.opacity(0.72))
      .fixedSize(horizontal: false, vertical: true)

    webdavFormFields
  }

  @ViewBuilder
  private var webdavConnectedContent: some View {
    HStack(spacing: 10) {
      Image(systemName: "server.rack")
        .font(.system(size: 22))
        .foregroundStyle(Theme.accent)
      VStack(alignment: .leading, spacing: 2) {
        Text("WebDAV")
          .font(.caption)
          .foregroundStyle(.white.opacity(0.6))
        Text(syncManager.webdavDisplayLabel)
          .font(.subheadline.weight(.medium))
          .foregroundStyle(.white)
          .lineLimit(1)
          .truncationMode(.middle)
      }
      Spacer()
      Button(L10n.tr(.syncWebDavDisconnectShort)) {
        confirmDisconnectWebDav = true
      }
      .font(.caption.weight(.semibold))
      .foregroundStyle(Theme.danger)
      .padding(.horizontal, 10)
      .padding(.vertical, 6)
      .background(
        Capsule()
          .fill(Theme.danger.opacity(0.12))
          .overlay(Capsule().stroke(Theme.danger.opacity(0.35), lineWidth: 1))
      )
      .buttonStyle(.plain)
    }

    syncControlsAndStatus

    Divider().overlay(Color.white.opacity(0.10))

    VStack(alignment: .leading, spacing: 8) {
      Button {
        withAnimation(.easeInOut(duration: 0.18)) { showEditWebDav.toggle() }
      } label: {
        HStack(spacing: 6) {
          Image(systemName: showEditWebDav ? "chevron.down" : "chevron.right")
            .font(.caption.weight(.semibold))
          Text(L10n.tr(.syncWebDavEditConfigToggle))
            .font(.caption.weight(.medium))
          Spacer()
        }
        .foregroundStyle(.white.opacity(0.7))
      }
      .buttonStyle(.plain)

      if showEditWebDav {
        webdavFormFields
          .padding(.top, 4)
      }
    }
  }

  @ViewBuilder
  private var syncControlsAndStatus: some View {
    HStack(spacing: 10) {
      Button {
        Task { _ = await syncManager.syncNow() }
      } label: {
        HStack(spacing: 6) {
          if syncManager.isSyncing {
            ProgressView().scaleEffect(0.8).tint(.black)
          } else {
            Image(systemName: "arrow.triangle.2.circlepath")
          }
          Text(syncManager.isSyncing ? L10n.tr(.syncBadgeSyncing) : L10n.tr(.syncSyncNow))
            .font(.subheadline.weight(.semibold))
        }
        .foregroundStyle(Color.black)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 9)
        .background(Capsule().fill(Theme.accent))
      }
      .buttonStyle(.plain)
      .disabled(syncManager.isSyncing || syncManager.isResolvingConflict)
    }

    VStack(alignment: .leading, spacing: 4) {
      if let syncedAt = syncManager.lastSyncedAt {
        Text(L10n.tr(.syncLastSynced, Self.timeFormatter.string(from: syncedAt)))
          .font(.caption)
          .foregroundStyle(.white.opacity(0.75))
      } else {
        Text(L10n.tr(.syncNotYetSynced))
          .font(.caption)
          .foregroundStyle(.white.opacity(0.55))
      }

      if let res = syncManager.lastResult {
        Text(L10n.tr(.syncResultPrefix, res.summaryText))
          .font(.caption)
          .foregroundStyle(Theme.accent.opacity(0.95))
      }
    }

    Toggle(
      isOn: Binding(
        get: { settingsStore.settings.cloudAutoSync },
        set: { v in settingsStore.update { $0.cloudAutoSync = v } })
    ) {
      VStack(alignment: .leading, spacing: 2) {
        Text(L10n.tr(.syncAutoSyncTitle))
          .font(.subheadline)
          .foregroundStyle(.white)
        Text(L10n.tr(.syncAutoSyncDesc))
          .font(.caption2)
          .foregroundStyle(.secondary)
      }
    }
    .tint(Theme.accent)
  }

  @ViewBuilder
  private var signedOutContent: some View {
    Text(L10n.tr(.syncSignedOutDesc))
      .font(.caption)
      .foregroundStyle(.white.opacity(0.72))
      .fixedSize(horizontal: false, vertical: true)

    Button {
      Task { await syncManager.signIn() }
    } label: {
      HStack(spacing: 8) {
        if syncManager.isSigningIn {
          ProgressView().tint(.black)
        } else {
          Image(systemName: "icloud.and.arrow.up")
        }
        Text(syncManager.isSigningIn ? L10n.tr(.syncSigningIn) : L10n.tr(.syncConnectBtn))
          .font(.subheadline.weight(.semibold))
      }
      .foregroundStyle(Color.black)
      .frame(maxWidth: .infinity)
      .padding(.vertical, 10)
      .background(Capsule().fill(Theme.accent))
    }
    .buttonStyle(.plain)
    .disabled(!syncManager.canSignIn)
  }

  @ViewBuilder
  private var signedInContent: some View {
    HStack(spacing: 10) {
      Image(systemName: "person.crop.circle.fill")
        .font(.system(size: 24))
        .foregroundStyle(Theme.accent)
      VStack(alignment: .leading, spacing: 2) {
        Text("Google Drive")
          .font(.caption)
          .foregroundStyle(.white.opacity(0.6))
        Text(syncManager.accountDisplayLabel)
          .font(.subheadline.weight(.medium))
          .foregroundStyle(.white)
          .lineLimit(1)
      }
      Spacer()
      Button(L10n.tr(.syncSignOutShort)) {
        confirmSignOut = true
      }
      .font(.caption.weight(.semibold))
      .foregroundStyle(Theme.danger)
      .padding(.horizontal, 10)
      .padding(.vertical, 6)
      .background(
        Capsule()
          .fill(Theme.danger.opacity(0.12))
          .overlay(Capsule().stroke(Theme.danger.opacity(0.35), lineWidth: 1))
      )
      .buttonStyle(.plain)
    }

    syncControlsAndStatus
  }

  @ViewBuilder
  private var advancedDisclosure: some View {
    VStack(alignment: .leading, spacing: 8) {
      Button {
        withAnimation(.easeInOut(duration: 0.18)) { showAdvanced.toggle() }
      } label: {
        HStack(spacing: 6) {
          Image(systemName: showAdvanced ? "chevron.down" : "chevron.right")
            .font(.caption.weight(.semibold))
          Text(L10n.tr(.syncAdvancedToggle))
            .font(.caption.weight(.medium))
          Spacer()
          if syncManager.isCustomClientId {
            Text(L10n.tr(.custom))
              .font(.caption2.weight(.semibold))
              .foregroundStyle(Theme.gold)
          }
        }
        .foregroundStyle(.white.opacity(0.7))
      }
      .buttonStyle(.plain)

      if showAdvanced {
        VStack(alignment: .leading, spacing: 8) {
          Text(L10n.tr(.syncClientIdHint))
            .font(.caption2)
            .foregroundStyle(.secondary)
          TextField("xxx.apps.googleusercontent.com", text: $syncManager.clientId)
            .textFieldStyle(.roundedBorder)
            .font(.caption.monospaced())
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
          HStack {
            Text(L10n.tr(.syncRedirectUri, syncManager.redirectURI))
              .font(.caption2.monospaced())
              .foregroundStyle(.secondary)
              .lineLimit(1)
              .truncationMode(.middle)
            Spacer()
            if syncManager.isCustomClientId {
              Button(L10n.tr(.syncResetDefault)) {
                syncManager.resetClientIdToDefault()
              }
              .font(.caption.weight(.semibold))
              .buttonStyle(.bordered)
            }
          }
        }
        .padding(.top, 4)
      }
    }
  }
}

// MARK: - Root Conflict Resolution Dialog

public struct CloudSyncConflictDialog: View {
  @ObservedObject var syncManager: CloudSyncManager
  @ObservedObject private var l10n = L10nStore.shared

  public init(syncManager: CloudSyncManager) {
    self.syncManager = syncManager
  }

  private static let dateFormatter: DateFormatter = {
    let f = DateFormatter()
    f.dateFormat = "yyyy/MM/dd HH:mm:ss"
    return f
  }()

  public var body: some View {
    if let conflict = syncManager.currentConflict {
      GeometryReader { geo in
        let sideBySide = geo.size.width > geo.size.height && geo.size.width >= 540
        let remainingCount = syncManager.pendingConflicts.count

        ZStack {
          Color.black.opacity(0.72)
            .ignoresSafeArea()

          VStack(alignment: .leading, spacing: 12) {
            header(conflict: conflict)

            Text(conflict.reason.localizedExplanation)
              .font(.footnote)
              .foregroundStyle(.white.opacity(0.85))
              .fixedSize(horizontal: false, vertical: true)

            ScrollView {
              if sideBySide {
                HStack(alignment: .top, spacing: 12) {
                  sideCard(
                    title: L10n.tr(.syncLocalCardTitle),
                    accent: Theme.accent,
                    snapshot: conflict.localVersion,
                    locked: conflict.localLocked,
                    isLocal: true)
                  sideCard(
                    title: L10n.tr(.syncCloudCardTitle),
                    accent: Theme.gold,
                    snapshot: conflict.remoteVersion,
                    locked: false,
                    isLocal: false)
                }
              } else {
                VStack(spacing: 10) {
                  sideCard(
                    title: L10n.tr(.syncLocalCardTitle),
                    accent: Theme.accent,
                    snapshot: conflict.localVersion,
                    locked: conflict.localLocked,
                    isLocal: true)
                  sideCard(
                    title: L10n.tr(.syncCloudCardTitle),
                    accent: Theme.gold,
                    snapshot: conflict.remoteVersion,
                    locked: false,
                    isLocal: false)
                }
              }
            }
            .frame(
              maxHeight: sideBySide
                ? min(260, geo.size.height * 0.48) : min(380, geo.size.height * 0.50))

            if let err = syncManager.conflictError, !err.isEmpty {
              Text("✗ \(err)")
                .font(.caption)
                .foregroundStyle(Theme.danger)
                .fixedSize(horizontal: false, vertical: true)
            }

            actionButtons(conflict: conflict, remainingCount: remainingCount)
          }
          .padding(18)
          .frame(maxWidth: sideBySide ? 680 : 460)
          .background(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
              .fill(Theme.panel.opacity(0.98))
              .overlay(
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                  .stroke(Theme.accent.opacity(0.4), lineWidth: 1))
          )
          .shadow(color: .black.opacity(0.55), radius: 22)
          .padding(.horizontal, 16)
          .padding(.vertical, 12)
        }
      }
      .transition(.opacity)
    }
  }

  private func header(conflict: SyncConflict) -> some View {
    HStack(spacing: 8) {
      Image(systemName: "exclamationmark.icloud.fill")
        .font(.system(size: 20))
        .foregroundStyle(Theme.gold)
      Text(L10n.tr(.syncConflictTitle))
        .font(.system(size: 18, weight: .bold))
        .foregroundStyle(.white)
      Text(conflict.displaySlotLabel)
        .font(.caption.weight(.bold))
        .foregroundStyle(.black)
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(Capsule().fill(Theme.accent))
      Spacer()
      Text(syncManager.conflictProgressText)
        .font(.caption.monospacedDigit().weight(.semibold))
        .foregroundStyle(.white.opacity(0.8))
        .padding(.horizontal, 9)
        .padding(.vertical, 4)
        .background(Capsule().fill(Color.white.opacity(0.12)))
    }
  }

  @ViewBuilder
  private func sideCard(
    title: String,
    accent: Color,
    snapshot: SyncSaveSnapshot?,
    locked: Bool,
    isLocal: Bool
  ) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 6) {
        Text(title)
          .font(.subheadline.weight(.bold))
          .foregroundStyle(accent)
        if locked {
          Text(L10n.tr(.syncLockedBadge))
            .font(.caption2.weight(.semibold))
            .foregroundStyle(Theme.gold)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(Capsule().fill(Theme.gold.opacity(0.16)))
        }
        Spacer()
      }

      if let snap = snapshot {
        HStack(alignment: .top, spacing: 10) {
          if let thumb = snap.thumbnailImage {
            Image(uiImage: thumb)
              .resizable()
              .aspectRatio(16 / 9, contentMode: .fill)
              .frame(width: 96, height: 54)
              .clipShape(RoundedRectangle(cornerRadius: 6))
          }
          VStack(alignment: .leading, spacing: 3) {
            Text(formatTimestamp(snap, isLocal: isLocal))
              .font(.caption.monospacedDigit())
              .foregroundStyle(.white.opacity(0.8))
            if !snap.scene.isEmpty {
              Text(L10n.tr(.syncSceneLabel, snap.scene))
                .font(.caption2.weight(.semibold))
                .foregroundStyle(accent.opacity(0.9))
            }
            if snap.sizeBytes > 0 {
              Text(
                ByteCountFormatter.string(fromByteCount: Int64(snap.sizeBytes), countStyle: .file)
              )
              .font(.caption2)
              .foregroundStyle(.white.opacity(0.5))
            }
          }
          Spacer(minLength: 0)
        }

        if !snap.previewCn.isEmpty {
          Text(snap.previewCn)
            .font(.caption)
            .foregroundStyle(.white.opacity(0.95))
            .lineLimit(2)
        }
        if !snap.previewJp.isEmpty {
          Text(snap.previewJp)
            .font(.caption2)
            .foregroundStyle(.white.opacity(0.7))
            .lineLimit(2)
        }
      } else {
        HStack(spacing: 8) {
          Image(systemName: "trash.fill")
            .foregroundStyle(Theme.danger)
          Text(isLocal ? L10n.tr(.syncLocalDeleted) : L10n.tr(.syncCloudDeleted))
            .font(.subheadline.weight(.medium))
            .foregroundStyle(Theme.danger)
        }
        .padding(.vertical, 10)
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(
      RoundedRectangle(cornerRadius: 12)
        .fill(Color.white.opacity(0.06))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(accent.opacity(0.32), lineWidth: 1))
    )
  }

  private func actionButtons(conflict: SyncConflict, remainingCount: Int) -> some View {
    VStack(spacing: 8) {
      HStack(spacing: 10) {
        PillButton(
          syncManager.isResolvingConflict ? L10n.tr(.processing) : L10n.tr(.syncKeepLocal),
          systemImage: "iphone",
          tint: Theme.accent,
          filled: true
        ) {
          Task { _ = await syncManager.resolveConflict(conflict, choice: .keepLocal) }
        }
        .disabled(syncManager.isResolvingConflict)

        PillButton(
          syncManager.isResolvingConflict ? L10n.tr(.processing) : L10n.tr(.syncUseCloud),
          systemImage: "icloud.and.arrow.down",
          tint: Theme.gold,
          filled: true
        ) {
          Task { _ = await syncManager.resolveConflict(conflict, choice: .useCloud) }
        }
        .disabled(syncManager.isResolvingConflict)
      }

      HStack(spacing: 8) {
        if remainingCount > 1 {
          Button(L10n.tr(.syncKeepAllLocal)) {
            Task { await syncManager.resolveAllConflicts(choice: .keepLocal) }
          }
          .font(.caption.weight(.semibold))
          .buttonStyle(.bordered)
          .tint(Theme.accent)
          .disabled(syncManager.isResolvingConflict)

          Button(L10n.tr(.syncUseAllCloud)) {
            Task { await syncManager.resolveAllConflicts(choice: .useCloud) }
          }
          .font(.caption.weight(.semibold))
          .buttonStyle(.bordered)
          .tint(Theme.gold)
          .disabled(syncManager.isResolvingConflict)
        }

        Spacer()

        Button(L10n.tr(.syncHandleLater)) {
          syncManager.skipAllConflicts()
        }
        .font(.caption.weight(.medium))
        .foregroundStyle(.white.opacity(0.72))
        .disabled(syncManager.isResolvingConflict)
      }
    }
  }

  private func formatTimestamp(_ snap: SyncSaveSnapshot, isLocal: Bool) -> String {
    guard snap.timestampMs > 0 else { return L10n.tr(.syncTimeUnknown) }
    let formatted = Self.dateFormatter.string(
      from: Date(timeIntervalSince1970: Double(snap.timestampMs) / 1000.0))
    if !snap.timestampReliable {
      return "\(formatted) (\(isLocal ? L10n.tr(.syncFileTime) : L10n.tr(.syncCloudTime)))"
    }
    return formatted
  }
}
