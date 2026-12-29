// Copyright 2026 Google LLC
//
// WA2Image <-> CGImage / UIImage helpers, base64 JPEG thumbnails and an async
// cache for gallery / replay thumbnails decoded from the game archives.

import CoreGraphics
import Foundation
import SwiftUI
import UIKit

public enum ImageUtil {
  /// Wraps a premultiplied top-down RGBA8888 image as a CGImage (copies the bytes).
  public static func cgImage(_ img: WA2Image) -> CGImage? {
    let w = img.width
    let h = img.height
    guard w > 0, h > 0, img.rgba.count >= w * h * 4 else { return nil }
    guard let provider = CGDataProvider(data: img.rgba as CFData) else { return nil }
    let info = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
    return CGImage(
      width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: w * 4,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: info, provider: provider, decode: nil,
      shouldInterpolate: true, intent: .defaultIntent)
  }

  public static func uiImage(_ img: WA2Image) -> UIImage? {
    cgImage(img).map { UIImage(cgImage: $0) }
  }

  /// Scales [cg] to width x height and encodes it as base64 JPEG (save thumbnails).
  public static func thumbnailBase64(_ cg: CGImage, width: Int = 320, height: Int = 180) -> String?
  {
    guard
      let ctx = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    else { return nil }
    ctx.interpolationQuality = .high
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: width, height: height))
    guard let scaled = ctx.makeImage() else { return nil }
    return UIImage(cgImage: scaled).jpegData(compressionQuality: 0.8)?.base64EncodedString()
  }

  /// Downscales [img] keeping the aspect (gallery thumbnails).
  public static func downscaled(_ img: UIImage, maxWidth: CGFloat) -> UIImage {
    guard img.size.width > maxWidth else { return img }
    let size = CGSize(
      width: maxWidth, height: (img.size.height * maxWidth / img.size.width).rounded())
    let fmt = UIGraphicsImageRendererFormat()
    fmt.scale = 1
    return UIGraphicsImageRenderer(size: size, format: fmt).image { _ in
      img.draw(in: CGRect(origin: .zero, size: size))
    }
  }
}

/// Decodes `dir/name` images from the archives on a background queue with an
/// in-memory cache. Use from the main actor.
@MainActor
public final class AssetImageCache: ObservableObject {
  private let assets: WA2Assets
  private let cache = NSCache<NSString, UIImage>()
  private let queue = DispatchQueue(label: "wa2.image-cache", qos: .userInitiated)
  private var waiting: [String: [(UIImage?) -> Void]] = [:]

  public init(assets: WA2Assets) {
    self.assets = assets
    cache.countLimit = 160
  }

  public func cached(_ dir: String, _ name: String, maxWidth: CGFloat) -> UIImage? {
    cache.object(forKey: Self.key(dir, name, maxWidth) as NSString)
  }

  private static func key(_ dir: String, _ name: String, _ w: CGFloat) -> String {
    "\(dir)/\(name)@\(Int(w))"
  }

  /// Loads the image (maxWidth 0 = full size) and calls [done] on the main actor.
  public func load(
    _ dir: String, _ name: String, maxWidth: CGFloat, done: @escaping (UIImage?) -> Void
  ) {
    let k = Self.key(dir, name, maxWidth)
    if let hit = cache.object(forKey: k as NSString) {
      done(hit)
      return
    }
    if waiting[k] != nil {
      waiting[k]?.append(done)
      return
    }
    waiting[k] = [done]
    let assets = self.assets
    queue.async { [weak self] in
      var out: UIImage?
      if let img = assets.image(inDir: dir, name: name, lut: nil, lut2: nil),
        let ui = ImageUtil.uiImage(img)
      {
        out = maxWidth > 0 ? ImageUtil.downscaled(ui, maxWidth: maxWidth) : ui
      }
      let result = out
      DispatchQueue.main.async {
        guard let self else { return }
        if let result { self.cache.setObject(result, forKey: k as NSString) }
        let cbs = self.waiting.removeValue(forKey: k) ?? []
        cbs.forEach { $0(result) }
      }
    }
  }
}

/// SwiftUI view that shows an archive image (async, cached) with a placeholder.
public struct ArchiveImage: View {
  let cache: AssetImageCache
  let dir: String
  let name: String
  var maxWidth: CGFloat = 480
  var contentMode: ContentMode = .fill

  @State private var image: UIImage?
  @State private var loadedKey = ""

  public init(
    cache: AssetImageCache, dir: String, name: String, maxWidth: CGFloat = 480,
    contentMode: ContentMode = .fill
  ) {
    self.cache = cache
    self.dir = dir
    self.name = name
    self.maxWidth = maxWidth
    self.contentMode = contentMode
  }

  public var body: some View {
    ZStack {
      if let image {
        Image(uiImage: image).resizable().aspectRatio(contentMode: contentMode)
      } else {
        Rectangle().fill(Color.white.opacity(0.06))
          .overlay(ProgressView().tint(.white.opacity(0.5)))
      }
    }
    .onAppear(perform: reload)
    .onChange(of: name) { reload() }
  }

  private func reload() {
    let key = "\(dir)/\(name)"
    if key == loadedKey, image != nil { return }
    loadedKey = key
    if let hit = cache.cached(dir, name, maxWidth: maxWidth) {
      image = hit
      return
    }
    image = nil
    cache.load(dir, name, maxWidth: maxWidth) { img in
      if loadedKey == key { image = img }
    }
  }
}
