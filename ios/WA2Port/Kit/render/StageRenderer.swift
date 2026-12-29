// Copyright 2026 Google LLC
//
// Metal stage renderer: shows the CPU-composited stage picture (WA2Compositor,
// composed off-main on a serial queue keyed by `pictureKey`) with the
// previous -> current crossfade / mask dissolve, F/FB tint tween, F flash,
// shake and procedural snow. The shader is compiled at runtime from source.

import Foundation
import Metal
import MetalKit
import QuartzCore
import UIKit

private let stageShaderSource = """
  #include <metal_stdlib>
  using namespace metal;

  struct VOut { float4 pos [[position]]; float2 uv; };

  struct Uniforms {
    float progress; int mode; int reverse; float time;
    float4 tint; float4 flash;
    int snow; float aspect; float2 pad;
  };

  vertex VOut stage_vertex(uint vid [[vertex_id]]) {
    const float2 p[4] = { float2(-1, -1), float2(1, -1), float2(-1, 1), float2(1, 1) };
    const float2 t[4] = { float2(0, 1), float2(1, 1), float2(0, 0), float2(1, 0) };
    VOut o;
    o.pos = float4(p[vid], 0, 1);
    o.uv = t[vid];
    return o;
  }

  static float hash21(float2 p) {
    p = fract(p * float2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  static float snowLayer(float2 uv, float t, float scale, float speed, float size) {
    float2 st = uv * scale;
    st.y -= t * speed;
    st.x += sin(t * 0.6 + st.y * 0.35) * 0.35;
    float2 cell = floor(st);
    float2 f = fract(st) - 0.5;
    float h = hash21(cell);
    if (h < 0.55) return 0.0;
    float2 off = (float2(hash21(cell + 1.7), hash21(cell + 3.1)) - 0.5) * 0.6;
    float d = length(f - off);
    return smoothstep(size, size * 0.35, d) * (0.6 + 0.4 * h);
  }

  fragment float4 stage_fragment(VOut in [[stage_in]],
                                 texture2d<float> cur [[texture(0)]],
                                 texture2d<float> prev [[texture(1)]],
                                 texture2d<float> mask [[texture(2)]],
                                 constant Uniforms& u [[buffer(0)]],
                                 sampler s [[sampler(0)]]) {
    float4 c1 = cur.sample(s, in.uv);
    float4 c0 = prev.sample(s, in.uv);
    float a = 1.0;
    if (u.mode == 1) {
      a = u.progress;
    } else if (u.mode == 2) {
      float m = mask.sample(s, in.uv).r;
      if (u.reverse != 0) m = 1.0 - m;
      const float soft = 0.08;
      a = clamp((u.progress * (1.0 + soft) - m) / soft, 0.0, 1.0);
    }
    float3 rgb = mix(c0.rgb, c1.rgb, a);
    float3 v = u.tint.rgb;
    float3 mulv = select(float3(1.0), v * 2.0 / 256.0, v < 128.0);
    float3 addv = select((v * 2.0 - 256.0) / 255.0, float3(0.0), v < 128.0);
    rgb = clamp(rgb * mulv + addv, 0.0, 1.0);
    rgb = mix(rgb, u.flash.rgb, u.flash.a);
    if (u.snow != 0) {
      float2 suv = float2(in.uv.x * u.aspect, in.uv.y);
      float sn = snowLayer(suv, u.time, 6.0, 0.55, 0.16)
               + snowLayer(suv + 3.1, u.time, 11.0, 0.42, 0.13) * 0.75
               + snowLayer(suv + 7.7, u.time, 19.0, 0.30, 0.10) * 0.5;
      rgb = mix(rgb, float3(1.0), clamp(sn, 0.0, 1.0));
    }
    return float4(rgb, 1.0);
  }
  """

private struct StageUniforms {
  var progress: Float = 1
  var mode: Int32 = 0
  var reverse: Int32 = 0
  var time: Float = 0
  var tint = SIMD4<Float>(128, 128, 128, 0)
  var flash = SIMD4<Float>(0, 0, 0, 0)
  var snow: Int32 = 0
  var aspect: Float = 16.0 / 9.0
  var pad = SIMD2<Float>(0, 0)
}

/// Owns the stage textures and animation state; outlives individual MTKViews so
/// orientation changes never restart a transition. Main-thread only.
@MainActor
public final class StageRenderer: NSObject, MTKViewDelegate {
  public let device: MTLDevice?
  private let queue: MTLCommandQueue?
  private var pipeline: MTLRenderPipelineState?
  private var sampler: MTLSamplerState?

  private let compositor: WA2Compositor
  private let composeQueue = DispatchQueue(label: "wa2.stage.compose", qos: .userInitiated)
  private var generation = 0
  private var requestedKey = ""

  private var curTex: MTLTexture?
  private var prevTex: MTLTexture?
  private var maskTex: MTLTexture?
  private var blackTex: MTLTexture?
  private var curImage: WA2Image?

  private var transMode: Int32 = 0
  private var transReverse = false
  private var transStart: CFTimeInterval = 0
  private var transMs: Double = 0

  private var tintFrom = SIMD3<Float>(128, 128, 128)
  private var tintTo = SIMD3<Float>(128, 128, 128)
  private var tintStart: CFTimeInterval = 0
  private var tintMs: Double = 0

  private var lastFlashSerial = 0
  private var flashColor = SIMD3<Float>(1, 1, 1)
  private var flashStart: CFTimeInterval = -1
  private var flashIn: Double = 0
  private var flashOut: Double = 0

  private var shake = 0
  private var snow = false
  private let startTime = CACurrentMediaTime()

  /// When true (skipping), picture changes cut instantly.
  public var instantTransitions = false

  /// The MTKView currently driven by this renderer (set by `MetalStageView`).
  /// Its draw loop is paused while the stage is static or covered by UI.
  public weak var attachedView: MTKView?
  /// Frames still to draw before a static stage pauses the draw loop.
  private var staticFramesRemaining: Int = 2
  private var uiPaused: Bool = false

  /// Whether the UI (AI sheet, backlog, config, save/load, movie, pause) has
  /// paused the stage draw loop.
  public var isUIPaused: Bool { uiPaused }

  /// True while anything on the stage animates (transition, tint fade, flash,
  /// shake, snow); the draw loop runs at full rate only while this holds.
  public var hasActiveVisualAnimation: Bool {
    let now = CACurrentMediaTime()
    let tintFading = tintMs > 0 && (now - tintStart) * 1000 < tintMs
    return transMode != 0 || tintFading || flashStart >= 0 || shake != 0 || snow
  }

  /// Pauses (`true`) or resumes (`false`) the stage draw loop for UI overlays.
  public func setUIPaused(_ paused: Bool) {
    if paused {
      uiPaused = true
      if attachedView?.isPaused == false { attachedView?.isPaused = true }
    } else if uiPaused {
      uiPaused = false
      requestWakeFrames(2)
    }
  }

  /// Attaches [view] as the driven MTKView (a new view after an orientation
  /// change always draws its first frames) and applies the UI pause state.
  public func attach(_ view: MTKView, uiPaused paused: Bool) {
    if attachedView !== view {
      attachedView = view
      staticFramesRemaining = max(staticFramesRemaining, 2)
      if !paused && !uiPaused && view.isPaused { view.isPaused = false }
    }
    setUIPaused(paused)
  }

  /// Ensures at least [count] more frames are drawn (state changed).
  private func requestWakeFrames(_ count: Int = 2) {
    staticFramesRemaining = max(staticFramesRemaining, count)
    if !uiPaused, let v = attachedView, v.isPaused { v.isPaused = false }
  }

  /// Draw-loop bookkeeping after a frame: keeps animating stages at full rate
  /// and pauses static (or UI-covered) stages after their last frame.
  public func frameDidRender(in view: MTKView) {
    if uiPaused {
      view.isPaused = true
    } else if hasActiveVisualAnimation {
      staticFramesRemaining = 1
      if view.isPaused { view.isPaused = false }
    } else {
      staticFramesRemaining -= 1
      if staticFramesRemaining <= 0 {
        staticFramesRemaining = 0
        view.isPaused = true
      }
    }
  }

  public init(compositor: WA2Compositor) {
    self.compositor = compositor
    let dev = MTLCreateSystemDefaultDevice()
    device = dev
    queue = dev?.makeCommandQueue()
    super.init()
    buildPipeline()
    blackTex = makeSolidTexture(r: 0, g: 0, b: 0)
  }

  private func buildPipeline() {
    guard let device else { return }
    do {
      let lib = try device.makeLibrary(source: stageShaderSource, options: nil)
      let desc = MTLRenderPipelineDescriptor()
      desc.vertexFunction = lib.makeFunction(name: "stage_vertex")
      desc.fragmentFunction = lib.makeFunction(name: "stage_fragment")
      desc.colorAttachments[0].pixelFormat = .bgra8Unorm
      pipeline = try device.makeRenderPipelineState(descriptor: desc)
    } catch {
      NSLog("wa2port: stage shader failed: \(error)")
    }
    let sd = MTLSamplerDescriptor()
    sd.minFilter = .linear
    sd.magFilter = .linear
    sd.sAddressMode = .clampToEdge
    sd.tAddressMode = .clampToEdge
    sampler = device.makeSamplerState(descriptor: sd)
  }

  private func makeSolidTexture(r: UInt8, g: UInt8, b: UInt8) -> MTLTexture? {
    guard let device else { return nil }
    let d = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .rgba8Unorm, width: 1, height: 1, mipmapped: false)
    guard let t = device.makeTexture(descriptor: d) else { return nil }
    var px: [UInt8] = [r, g, b, 255]
    t.replace(region: MTLRegionMake2D(0, 0, 1, 1), mipmapLevel: 0, withBytes: &px, bytesPerRow: 4)
    return t
  }

  private func makeTexture(_ img: WA2Image) -> MTLTexture? {
    guard let device, img.width > 0, img.height > 0 else { return nil }
    let d = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .rgba8Unorm, width: img.width, height: img.height, mipmapped: false)
    d.usage = .shaderRead
    guard let t = device.makeTexture(descriptor: d) else { return nil }
    img.rgba.withUnsafeBytes { raw in
      if let base = raw.baseAddress {
        t.replace(
          region: MTLRegionMake2D(0, 0, img.width, img.height), mipmapLevel: 0, withBytes: base,
          bytesPerRow: img.width * 4)
      }
    }
    return t
  }

  private func makeMaskTexture(_ m: WA2Mask) -> MTLTexture? {
    guard let device, m.width > 0, m.height > 0 else { return nil }
    let d = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .r8Unorm, width: m.width, height: m.height, mipmapped: false)
    d.usage = .shaderRead
    guard let t = device.makeTexture(descriptor: d) else { return nil }
    m.levels.withUnsafeBytes { raw in
      if let base = raw.baseAddress {
        t.replace(
          region: MTLRegionMake2D(0, 0, m.width, m.height), mipmapLevel: 0, withBytes: base,
          bytesPerRow: m.width)
      }
    }
    return t
  }

  // MARK: - State input

  /// Clears the picture to black (new game / load).
  public func reset() {
    generation += 1
    requestedKey = ""
    curTex = nil
    prevTex = nil
    curImage = nil
    transMode = 0
    tintFrom = SIMD3(128, 128, 128)
    tintTo = tintFrom
    tintMs = 0
    flashStart = -1
    shake = 0
    snow = false
    requestWakeFrames(2)
  }

  /// Feeds the latest engine stage snapshot (call when `serial` changes).
  public func update(snapshot s: WA2StageSnapshot) {
    let now = CACurrentMediaTime()
    defer { requestWakeFrames(2) }
    shake = s.shake
    snow = s.weather == 4
    let tint = Self.rgb(s.tint)
    if tint != tintTo {
      tintFrom = currentTint(now)
      tintTo = tint
      tintStart = now
      tintMs = instantTransitions ? 0 : Double(max(0, s.tintFadeMs))
    }
    if s.flashSerial != lastFlashSerial {
      lastFlashSerial = s.flashSerial
      if s.flashSerial != 0 && !instantTransitions {
        let c = Self.rgb(s.flashColor)
        flashColor = c / 255
        flashStart = now
        flashIn = Double(max(0, s.flashInMs))
        flashOut = Double(max(0, s.flashOutMs))
      }
    }
    if s.pictureKey != requestedKey {
      requestedKey = s.pictureKey
      generation += 1
      let gen = generation
      let compositor = self.compositor
      let instant = instantTransitions
      let wantMask = s.transitionKind == .mask && !s.transitionMask.isEmpty && !instant
      composeQueue.async { [weak self] in
        let img = compositor.composeSnapshot(s)
        let mask =
          wantMask
          ? compositor.maskNamed(
            s.transitionMask, flipX: s.transitionFlipX, flipY: s.transitionFlipY) : nil
        DispatchQueue.main.async {
          MainActor.assumeIsolated {
            guard let self, gen == self.generation else { return }
            self.present(img, snapshot: s, mask: mask, instant: instant || self.instantTransitions)
          }
        }
      }
    }
  }

  private func present(_ img: WA2Image, snapshot s: WA2StageSnapshot, mask: WA2Mask?, instant: Bool)
  {
    guard let tex = makeTexture(img) else { return }
    defer { requestWakeFrames(2) }
    prevTex = curTex ?? blackTex
    curTex = tex
    curImage = img
    let ms = Double(s.transitionMs)
    if instant || s.transitionKind == .cut || ms <= 0 {
      transMode = 0
      return
    }
    if s.transitionKind == .mask, let mask, let mt = makeMaskTexture(mask) {
      maskTex = mt
      transMode = 2
      transReverse = s.transitionReverse
    } else {
      transMode = 1
    }
    transStart = CACurrentMediaTime()
    transMs = ms
  }

  private static func rgb(_ v: Int) -> SIMD3<Float> {
    SIMD3(Float((v >> 16) & 0xFF), Float((v >> 8) & 0xFF), Float(v & 0xFF))
  }

  private func currentTint(_ now: CFTimeInterval) -> SIMD3<Float> {
    guard tintMs > 0 else { return tintTo }
    let f = Float(min(1, (now - tintStart) * 1000 / tintMs))
    return tintFrom + (tintTo - tintFrom) * f
  }

  /// Base64 JPEG (320x180) of the current stage picture, for save thumbnails.
  public func thumbnailBase64() -> String? {
    guard let img = curImage, let cg = ImageUtil.cgImage(img) else { return nil }
    return ImageUtil.thumbnailBase64(cg)
  }

  // MARK: - MTKViewDelegate

  public nonisolated func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {
    MainActor.assumeIsolated { requestWakeFrames(2) }
  }

  public nonisolated func draw(in view: MTKView) {
    MainActor.assumeIsolated { render(in: view) }
  }

  private func render(in view: MTKView) {
    guard let pipeline, let queue, let pass = view.currentRenderPassDescriptor,
      let drawable = view.currentDrawable, let cmd = queue.makeCommandBuffer()
    else {
      // No drawable yet: keep the loop alive (unless UI-paused) and retry.
      if uiPaused { view.isPaused = true }
      return
    }
    pass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)
    pass.colorAttachments[0].loadAction = .clear
    guard let enc = cmd.makeRenderCommandEncoder(descriptor: pass) else { return }
    let now = CACurrentMediaTime()
    var u = StageUniforms()
    if transMode != 0 {
      let p = transMs > 0 ? min(1, (now - transStart) * 1000 / transMs) : 1
      if p >= 1 {
        transMode = 0
        prevTex = nil
      }
      u.progress = Float(p)
    }
    u.mode = transMode
    u.reverse = transReverse ? 1 : 0
    u.time = Float(now - startTime)
    let t = currentTint(now)
    u.tint = SIMD4(t.x, t.y, t.z, 0)
    if flashStart >= 0 {
      let el = (now - flashStart) * 1000
      var a: Double
      if el < flashIn {
        a = flashIn > 0 ? el / flashIn : 1
      } else if el < flashIn + flashOut {
        a = flashOut > 0 ? 1 - (el - flashIn) / flashOut : 0
      } else {
        a = 0
        flashStart = -1
      }
      a = min(max(a, 0), 1)
      u.flash = SIMD4(flashColor.x, flashColor.y, flashColor.z, Float(a))
    }
    u.snow = snow ? 1 : 0
    let size = view.drawableSize
    u.aspect = size.height > 0 ? Float(size.width / size.height) : 16.0 / 9.0
    var vp = MTLViewport(
      originX: 0, originY: 0, width: size.width, height: size.height, znear: 0, zfar: 1)
    if shake != 0 {
      let px = Double(shake) * size.width / 1280
      vp.originX = Double.random(in: -px...px)
      vp.originY = Double.random(in: -px...px)
    }
    enc.setViewport(vp)
    enc.setRenderPipelineState(pipeline)
    enc.setFragmentTexture(curTex ?? blackTex, index: 0)
    enc.setFragmentTexture(prevTex ?? curTex ?? blackTex, index: 1)
    enc.setFragmentTexture(maskTex ?? blackTex, index: 2)
    enc.setFragmentBytes(&u, length: MemoryLayout<StageUniforms>.stride, index: 0)
    if let sampler { enc.setFragmentSamplerState(sampler, index: 0) }
    enc.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
    enc.endEncoding()
    cmd.present(drawable)
    cmd.commit()
    frameDidRender(in: view)
  }
}
