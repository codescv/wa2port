// Copyright 2026 Google LLC

import Foundation

/// Signed-in Google Drive user profile from `drive/v3/about`.
public struct DriveUserInfo: Equatable, Sendable {
  public var displayName: String?
  public var emailAddress: String?

  public init(displayName: String?, emailAddress: String?) {
    self.displayName = displayName
    self.emailAddress = emailAddress
  }
}

/// Metadata for a file or folder returned by Google Drive REST v3.
public struct DriveRemoteFile: Equatable, Sendable {
  public var id: String
  public var name: String
  public var mimeType: String
  public var size: Int64
  public var md5Checksum: String?
  public var modifiedTimeMs: Int64
  public var parents: [String]
  public var trashed: Bool

  public var isFolder: Bool { mimeType == GoogleDriveAPI.folderMimeType }

  public init(
    id: String,
    name: String,
    mimeType: String,
    size: Int64 = 0,
    md5Checksum: String? = nil,
    modifiedTimeMs: Int64 = 0,
    parents: [String] = [],
    trashed: Bool = false
  ) {
    self.id = id
    self.name = name
    self.mimeType = mimeType
    self.size = size
    self.md5Checksum = md5Checksum?.lowercased()
    self.modifiedTimeMs = modifiedTimeMs
    self.parents = parents
    self.trashed = trashed
  }

  public init?(json: [String: Any]) {
    guard let id = json["id"] as? String, !id.isEmpty else { return nil }
    self.id = id
    self.name = json["name"] as? String ?? ""
    self.mimeType = json["mimeType"] as? String ?? "application/octet-stream"
    if let s = json["size"] as? String {
      self.size = Int64(s) ?? 0
    } else if let n = json["size"] as? NSNumber {
      self.size = n.int64Value
    } else {
      self.size = 0
    }
    self.md5Checksum = (json["md5Checksum"] as? String).flatMap {
      $0.isEmpty ? nil : $0.lowercased()
    }
    if let modified = GoogleDriveAPI.parseRFC3339(json["modifiedTime"] as? String) {
      self.modifiedTimeMs = Int64((modified.timeIntervalSince1970 * 1000.0).rounded())
    } else {
      self.modifiedTimeMs = 0
    }
    self.parents = json["parents"] as? [String] ?? []
    self.trashed = json["trashed"] as? Bool ?? false
  }
}

/// Google Drive REST v3 URL & wire-format helpers.
public enum GoogleDriveAPI {
  public static let apiBase = URL(string: "https://www.googleapis.com/drive/v3")!
  public static let uploadBase = URL(string: "https://www.googleapis.com/upload/drive/v3")!
  public static let folderMimeType = "application/vnd.google-apps.folder"
  public static let fileFields = "id,name,mimeType,size,md5Checksum,modifiedTime,parents,trashed"
  public static let listFields = "nextPageToken,files(\(fileFields))"

  public static func escapeQueryLiteral(_ value: String) -> String {
    value
      .replacingOccurrences(of: "\\", with: "\\\\")
      .replacingOccurrences(of: "'", with: "\\'")
  }

  private static func buildURL(base: URL, segments: [String], query: [(String, String)]) -> URL {
    var raw = base.absoluteString
    for segment in segments {
      raw += "/" + GoogleDriveOAuthPKCE.percentEncode(segment)
    }
    if !query.isEmpty {
      raw +=
        "?"
        + query.map {
          "\(GoogleDriveOAuthPKCE.percentEncode($0.0))=\(GoogleDriveOAuthPKCE.percentEncode($0.1))"
        }.joined(separator: "&")
    }
    return URL(string: raw)!
  }

  public static func aboutURL() -> URL {
    buildURL(
      base: apiBase, segments: ["about"], query: [("fields", "user(displayName,emailAddress)")])
  }

  public static func findFolderURL(name: String, parentId: String) -> URL {
    let q =
      "'\(escapeQueryLiteral(parentId))' in parents and name = '\(escapeQueryLiteral(name))' and mimeType = '\(folderMimeType)' and trashed = false"
    return buildURL(
      base: apiBase,
      segments: ["files"],
      query: [
        ("q", q), ("fields", listFields), ("orderBy", "createdTime"), ("pageSize", "10"),
        ("spaces", "drive"),
      ])
  }

  public static func listChildrenURL(parentId: String, pageToken: String?, pageSize: Int = 1000)
    -> URL
  {
    var query: [(String, String)] = [
      ("q", "'\(escapeQueryLiteral(parentId))' in parents and trashed = false"),
      ("fields", listFields),
      ("pageSize", String(pageSize)),
      ("spaces", "drive"),
    ]
    if let pageToken, !pageToken.isEmpty {
      query.append(("pageToken", pageToken))
    }
    return buildURL(base: apiBase, segments: ["files"], query: query)
  }

  public static func createFileMetadataURL() -> URL {
    buildURL(base: apiBase, segments: ["files"], query: [("fields", fileFields)])
  }

  public static func downloadMediaURL(fileId: String) -> URL {
    buildURL(base: apiBase, segments: ["files", fileId], query: [("alt", "media")])
  }

  public static func updateMetadataURL(fileId: String) -> URL {
    buildURL(base: apiBase, segments: ["files", fileId], query: [("fields", fileFields)])
  }

  public static func resumableUploadURL(existingFileId: String?) -> URL {
    var segments = ["files"]
    if let existingFileId, !existingFileId.isEmpty {
      segments.append(existingFileId)
    }
    return buildURL(
      base: uploadBase,
      segments: segments,
      query: [("uploadType", "resumable"), ("fields", fileFields)])
  }

  public static func parseRFC3339(_ raw: String?) -> Date? {
    guard let raw, !raw.isEmpty else { return nil }
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = fractional.date(from: raw) { return date }
    let plain = ISO8601DateFormatter()
    plain.formatOptions = [.withInternetDateTime]
    return plain.date(from: raw)
  }

  public static func formatRFC3339(milliseconds: Int64) -> String {
    let date = Date(timeIntervalSince1970: Double(milliseconds) / 1000.0)
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: date)
  }
}

/// Common cloud storage operations shared by `GoogleDriveClient` and `WebDavClient`.
public protocol CloudDriveClient: Sendable {
  func findOrCreateFolder(name: String, parentId: String) async throws -> DriveRemoteFile
  func listChildren(parentId: String) async throws -> [DriveRemoteFile]
  func downloadFile(fileId: String) async throws -> Data
  func uploadFile(
    name: String,
    parentId: String,
    existingFileId: String?,
    mimeType: String,
    data: Data,
    modifiedTimeMs: Int64?
  ) async throws -> DriveRemoteFile
  func trashFile(fileId: String) async throws
}

extension CloudDriveClient {
  public func uploadFile(
    name: String,
    parentId: String,
    existingFileId: String?,
    mimeType: String,
    data: Data
  ) async throws -> DriveRemoteFile {
    try await uploadFile(
      name: name,
      parentId: parentId,
      existingFileId: existingFileId,
      mimeType: mimeType,
      data: data,
      modifiedTimeMs: nil)
  }
}

/// Authorized Google Drive REST v3 client with automatic 401 refresh-and-retry.
public final class GoogleDriveClient: CloudDriveClient, Sendable {
  public let tokenProvider: DriveTokenProvider
  public let transport: DriveHTTPTransport

  public init(
    tokenProvider: DriveTokenProvider,
    transport: DriveHTTPTransport = URLSessionDriveTransport()
  ) {
    self.tokenProvider = tokenProvider
    self.transport = transport
  }

  private func authorize(_ request: URLRequest, forceRefresh: Bool) async throws -> URLRequest {
    var authorized = request
    let token = try await tokenProvider.accessToken(forceRefresh: forceRefresh)
    authorized.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    return authorized
  }

  private func sendAuthorized(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    var (data, response) = try await transport.send(
      try await authorize(request, forceRefresh: false))
    if response.statusCode == 401 {
      (data, response) = try await transport.send(
        try await authorize(request, forceRefresh: true))
    }
    guard (200..<300).contains(response.statusCode) else {
      throw GoogleDriveSyncError.from(status: response.statusCode, body: data)
    }
    return (data, response)
  }

  /// Fetches the signed-in user's display name and email from Drive `about`.
  public func fetchAbout() async throws -> DriveUserInfo {
    let (data, _) = try await sendAuthorized(URLRequest(url: GoogleDriveAPI.aboutURL()))
    guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      throw GoogleDriveSyncError.badResponse("Invalid about response")
    }
    let user = obj["user"] as? [String: Any]
    let displayName = (user?["displayName"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    let email = (user?["emailAddress"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    return DriveUserInfo(displayName: displayName, emailAddress: email)
  }

  /// Finds a non-trashed folder named `name` directly under `parentId`.
  public func findFolder(name: String, parentId: String) async throws -> DriveRemoteFile? {
    let (data, _) = try await sendAuthorized(
      URLRequest(url: GoogleDriveAPI.findFolderURL(name: name, parentId: parentId)))
    guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      throw GoogleDriveSyncError.badResponse("Invalid folder query response")
    }
    let files = (obj["files"] as? [[String: Any]] ?? [])
      .compactMap(DriveRemoteFile.init(json:))
      .filter { !$0.trashed && $0.isFolder }
    return files.first
  }

  /// Creates a Drive folder under `parentId`.
  public func createFolder(name: String, parentId: String) async throws -> DriveRemoteFile {
    var request = URLRequest(url: GoogleDriveAPI.createFileMetadataURL())
    request.httpMethod = "POST"
    request.setValue("application/json; charset=UTF-8", forHTTPHeaderField: "Content-Type")
    let body: [String: Any] = [
      "name": name,
      "mimeType": GoogleDriveAPI.folderMimeType,
      "parents": [parentId],
    ]
    request.httpBody = try JSONSerialization.data(withJSONObject: body)
    let (data, _) = try await sendAuthorized(request)
    guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
      let file = DriveRemoteFile(json: obj)
    else {
      throw GoogleDriveSyncError.badResponse("Invalid createFolder response")
    }
    return file
  }

  /// Returns an existing folder `(name, parentId)` or creates it if absent.
  public func findOrCreateFolder(name: String, parentId: String) async throws -> DriveRemoteFile {
    if let existing = try await findFolder(name: name, parentId: parentId) {
      return existing
    }
    return try await createFolder(name: name, parentId: parentId)
  }

  /// Lists all non-trashed children of `parentId`, following `nextPageToken`.
  public func listChildren(parentId: String) async throws -> [DriveRemoteFile] {
    var results: [DriveRemoteFile] = []
    var pageToken: String?
    repeat {
      try Task.checkCancellation()
      let url = GoogleDriveAPI.listChildrenURL(parentId: parentId, pageToken: pageToken)
      let (data, _) = try await sendAuthorized(URLRequest(url: url))
      guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
        throw GoogleDriveSyncError.badResponse("Invalid listChildren response")
      }
      let batch = (obj["files"] as? [[String: Any]] ?? [])
        .compactMap(DriveRemoteFile.init(json:))
        .filter { !$0.trashed }
      results.append(contentsOf: batch)
      pageToken = (obj["nextPageToken"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    } while pageToken != nil
    return results
  }

  /// Downloads raw file bytes (`alt=media`).
  public func downloadFile(fileId: String) async throws -> Data {
    let (data, _) = try await sendAuthorized(
      URLRequest(url: GoogleDriveAPI.downloadMediaURL(fileId: fileId)))
    return data
  }

  /// Moves a Drive file to the trash (`PATCH /files/<id> { "trashed": true }`).
  public func trashFile(fileId: String) async throws {
    var request = URLRequest(url: GoogleDriveAPI.updateMetadataURL(fileId: fileId))
    request.httpMethod = "PATCH"
    request.setValue("application/json; charset=UTF-8", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONSerialization.data(withJSONObject: ["trashed": true])
    _ = try await sendAuthorized(request)
  }

  /// Uploads a file via Drive REST v3 resumable upload (creates new file when `existingFileId` is
  /// `nil`, or updates content in-place when `existingFileId` is provided).
  public func uploadFile(
    name: String,
    parentId: String,
    existingFileId: String?,
    mimeType: String,
    data: Data,
    modifiedTimeMs: Int64? = nil
  ) async throws -> DriveRemoteFile {
    var start = URLRequest(url: GoogleDriveAPI.resumableUploadURL(existingFileId: existingFileId))
    start.httpMethod = existingFileId == nil ? "POST" : "PATCH"
    start.setValue("application/json; charset=UTF-8", forHTTPHeaderField: "Content-Type")
    start.setValue(mimeType, forHTTPHeaderField: "X-Upload-Content-Type")
    start.setValue(String(data.count), forHTTPHeaderField: "X-Upload-Content-Length")

    var metadata: [String: Any] =
      existingFileId == nil ? ["name": name, "parents": [parentId]] : [:]
    if let modifiedTimeMs, modifiedTimeMs > 0 {
      metadata["modifiedTime"] = GoogleDriveAPI.formatRFC3339(milliseconds: modifiedTimeMs)
    }
    start.httpBody = try JSONSerialization.data(withJSONObject: metadata)

    let (_, startResponse) = try await sendAuthorized(start)
    guard let location = startResponse.value(forHTTPHeaderField: "Location"),
      let sessionURL = URL(string: location)
    else {
      throw GoogleDriveSyncError.badResponse("Missing resumable upload Location header")
    }

    var put = URLRequest(url: sessionURL)
    put.httpMethod = "PUT"
    put.setValue(mimeType, forHTTPHeaderField: "Content-Type")
    put.setValue(String(data.count), forHTTPHeaderField: "Content-Length")
    put.httpBody = data

    let (putData, putResponse) = try await transport.send(put)
    guard (200..<300).contains(putResponse.statusCode) else {
      throw GoogleDriveSyncError.from(status: putResponse.statusCode, body: putData)
    }
    guard let obj = try JSONSerialization.jsonObject(with: putData) as? [String: Any],
      let file = DriveRemoteFile(json: obj)
    else {
      throw GoogleDriveSyncError.badResponse("Invalid upload response")
    }
    return file
  }
}
