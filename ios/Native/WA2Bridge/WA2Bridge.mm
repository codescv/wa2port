// Copyright 2026 Google LLC

#import "WA2Bridge.h"

#import <CoreFoundation/CoreFoundation.h>

#include <algorithm>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include "wa2_core/aipack.h"
#include "wa2_core/archive.h"
#include "wa2_core/asf_movie_decoder.h"
#include "wa2_core/asf_probe.h"
#include "wa2_core/compositor.h"
#include "wa2_core/engine.h"
#include "wa2_core/furigana.h"
#include "wa2_core/gallery.h"
#include "wa2_core/image.h"
#include "wa2_core/layout.h"
#include "wa2_core/ogg_vorbis.h"
#include "wa2_core/text.h"

static NSString *const kWA2ErrorDomain = @"WA2Bridge";

static NSString *ToNS(const std::string &s) {
  NSString *r = [[NSString alloc] initWithBytes:s.data()
                                         length:s.size()
                                       encoding:NSUTF8StringEncoding];
  return r ?: @"";
}

static std::string ToStd(NSString *_Nullable s) {
  if (s == nil) return std::string();
  const char *c = s.UTF8String;
  return c ? std::string(c) : std::string();
}

static NSError *MakeError(const std::string &msg) {
  return [NSError errorWithDomain:kWA2ErrorDomain
                             code:1
                         userInfo:@{NSLocalizedDescriptionKey : ToNS(msg)}];
}

// CP932 table for every code the WA2 font map knows (+ half-width kana),
// built once with CoreFoundation's DOS Japanese (Windows-31J) converter.
static const std::map<int, std::string> &Cp932Table() {
  static std::map<int, std::string> *table = nullptr;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    table = new std::map<int, std::string>();
    for (int cell = 0; cell < wa2::fontmap::kCells; ++cell) {
      int code = wa2::fontmap::CodeOf(cell);
      if (code < 0x80) continue;
      uint8_t bytes[2];
      CFIndex n = 0;
      if (code <= 0xFF) {
        bytes[0] = static_cast<uint8_t>(code);
        n = 1;
      } else {
        bytes[0] = static_cast<uint8_t>(code >> 8);
        bytes[1] = static_cast<uint8_t>(code & 0xFF);
        n = 2;
      }
      CFStringRef s = CFStringCreateWithBytes(kCFAllocatorDefault, bytes, n,
                                              kCFStringEncodingDOSJapanese, false);
      if (s == nullptr) continue;
      NSString *ns = (__bridge_transfer NSString *)s;
      if (ns.length > 0 && ![ns isEqualToString:@"\uFFFD"]) {
        (*table)[code] = ToStd(ns);
      }
    }
  });
  return *table;
}

static WA2Image *MakeImage(const wa2::Image &img);

// ------------------------------------------------------------------ values

@interface WA2Image ()
- (instancetype)initWithWidth:(NSInteger)w height:(NSInteger)h alpha:(BOOL)a rgba:(NSData *)d;
@end
@implementation WA2Image
- (instancetype)initWithWidth:(NSInteger)w height:(NSInteger)h alpha:(BOOL)a rgba:(NSData *)d {
  if ((self = [super init])) {
    _width = w;
    _height = h;
    _hasAlpha = a;
    _rgba = d;
  }
  return self;
}
@end

static WA2Image *MakeImage(const wa2::Image &img) {
  NSMutableData *d = [NSMutableData dataWithLength:img.pixels.size() * 4];
  img.ToRgba(static_cast<uint8_t *>(d.mutableBytes));
  return [[WA2Image alloc] initWithWidth:img.width height:img.height alpha:img.has_alpha rgba:d];
}

@interface WA2Mask ()
- (instancetype)initWithMask:(const wa2::GrayImage &)m;
@end
@implementation WA2Mask
- (instancetype)initWithMask:(const wa2::GrayImage &)m {
  if ((self = [super init])) {
    _width = m.width;
    _height = m.height;
    _levels = [NSData dataWithBytes:m.levels.data() length:m.levels.size()];
  }
  return self;
}
@end

@interface WA2PCM ()
- (instancetype)initWithPcm:(wa2::PcmBuffer &&)pcm;
@end
@implementation WA2PCM
- (instancetype)initWithPcm:(wa2::PcmBuffer &&)pcm {
  if ((self = [super init])) {
    _sampleRate = pcm.sample_rate;
    _channels = pcm.channels;
    _frames = pcm.channels > 0 ? static_cast<NSInteger>(pcm.samples.size() / pcm.channels) : 0;
    _samples = [NSData dataWithBytes:pcm.samples.data()
                              length:pcm.samples.size() * sizeof(int16_t)];
  }
  return self;
}
@end

@interface WA2PakInfo ()
- (instancetype)initWithInfo:(const wa2::PakInfo &)i;
@end
@implementation WA2PakInfo
- (instancetype)initWithInfo:(const wa2::PakInfo &)i {
  if ((self = [super init])) {
    _fileName = ToNS(i.file_name);
    _path = ToNS(i.path);
    _inIC = i.in_ic;
    _kind = ToNS(wa2::PakKindName(i.kind));
    _bytes = static_cast<long long>(i.bytes);
    _entries = i.entries;
  }
  return self;
}
@end

// ------------------------------------------------------------------ assets

@implementation WA2Assets {
  std::shared_ptr<wa2::Assets> _assets;
  std::shared_ptr<wa2::StageCompositor> _images;
}

- (instancetype)initWithRootPath:(NSString *)rootPath {
  if ((self = [super init])) {
    _rootPath = [rootPath copy];
    _assets = std::make_shared<wa2::Assets>(ToStd(rootPath));
    _images = std::make_shared<wa2::StageCompositor>(_assets.get(), 64u << 20);
  }
  return self;
}

- (std::shared_ptr<wa2::Assets>)core {
  return _assets;
}

- (BOOL)isValid {
  return _assets->valid();
}
- (BOOL)hasJapaneseScript {
  return _assets->has_jp_script();
}
- (BOOL)hasChineseScript {
  return _assets->has_cn_script();
}

- (NSArray<WA2PakInfo *> *)preflight {
  NSMutableArray *out = [NSMutableArray array];
  for (const auto &p : _assets->Preflight()) [out addObject:[[WA2PakInfo alloc] initWithInfo:p]];
  return out;
}

- (NSData *)readFileInDir:(NSString *)dir name:(NSString *)name {
  std::vector<uint8_t> data;
  if (!_assets->Read(ToStd(dir), ToStd(name), &data)) return nil;
  return [NSData dataWithBytes:data.data() length:data.size()];
}

- (BOOL)existsInDir:(NSString *)dir name:(NSString *)name {
  return _assets->Exists(ToStd(dir), ToStd(name));
}

- (NSData *)audioDataInGroup:(NSString *)group name:(NSString *)name {
  std::vector<uint8_t> data;
  if (!_assets->ReadAudio(ToStd(group), ToStd(name), &data)) return nil;
  return [NSData dataWithBytes:data.data() length:data.size()];
}

- (WA2Image *)imageInDir:(NSString *)dir
                    name:(NSString *)name
                     lut:(NSString *)lut
                    lut2:(NSString *)lut2 {
  auto img = _images->Graded(ToStd(dir), ToStd(name), ToStd(lut), ToStd(lut2));
  return img ? MakeImage(*img) : nil;
}

- (NSString *)asfMoviePathForStem:(NSString *)stem {
  std::string s = ToStd(stem);
  std::string p = _assets->MoviePath(s, 0);
  if (p.empty()) {
    auto info = wa2::ProbeAsfMovieInAssets(*_assets, s);
    p = info.pak_path;
  }
  return p.empty() ? nil : ToNS(p);
}

- (NSString *)convertedMoviePathForStem:(NSString *)stem {
  std::string s = ToStd(stem);
  std::string p = _assets->ConvertedMoviePath(s);
  if (p.empty()) {
    auto movies = _assets->LooseDir("movies");
    for (const char *ext : {".mp4", ".m4v", ".mov"}) {
      for (const std::string &name : {s + ext, s + "0" + ext}) {
        auto it = movies.find(wa2::AsciiLower(name));
        if (it != movies.end()) {
          p = it->second;
          break;
        }
      }
      if (!p.empty()) break;
    }
  }
  return p.empty() ? nil : ToNS(p);
}

static NSDictionary<NSString *, id> *MakeMovieInfoDict(const wa2::AsfMovieInfo &info) {
  return @{
    @"exists" : @(info.exists || info.valid),
    @"width" : @(info.width),
    @"height" : @(info.height),
    @"durationMs" : @(info.duration_ms),
    @"videoCodec" : ToNS(info.video_codec),
    @"audioCodec" : ToNS(info.audio_codec),
    @"sampleRate" : @(info.sample_rate),
    @"channels" : @(info.channels),
    @"pakPath" : ToNS(info.pak_path),
  };
}

- (NSDictionary<NSString *, id> *)probeMovieInfo:(NSString *)stem {
  return MakeMovieInfoDict(wa2::ProbeAsfMovieInAssets(*_assets, ToStd(stem)));
}

+ (NSDictionary<NSString *, id> *)probeMovieData:(NSData *)data {
  const uint8_t *bytes = static_cast<const uint8_t *>(data.bytes);
  return MakeMovieInfoDict(wa2::ProbeAsfMovie(bytes, data.length));
}

+ (NSDictionary<NSString *, id> *)probeMovieAtPath:(NSString *)path {
  return MakeMovieInfoDict(wa2::ProbeAsfMovieFile(ToStd(path)));
}
@end

@implementation WA2AudioDecoder
+ (WA2PCM *)decodeData:(NSData *)data error:(NSError **)error {
  wa2::PcmBuffer pcm;
  std::string err;
  if (!wa2::DecodeAudio(static_cast<const uint8_t *>(data.bytes), data.length, &pcm, &err)) {
    if (error) *error = MakeError(err.empty() ? "audio decode failed" : err);
    return nil;
  }
  return [[WA2PCM alloc] initWithPcm:std::move(pcm)];
}
@end

@implementation WA2MovieDecoder {
  std::mutex _mu;
  std::shared_ptr<wa2::AsfMovieDecoder> _decoder;
}

- (nullable instancetype)initWithPath:(NSString *)path {
  if ((self = [super init])) {
    auto dec = wa2::AsfMovieDecoder::Open(ToStd(path));
    if (!dec || dec->width() <= 0 || dec->height() <= 0) {
      return nil;
    }
    _width = dec->width();
    _height = dec->height();
    _displayAspect = dec->display_aspect();
    _durationMs = dec->duration_ms();
    _sampleRate = dec->sample_rate();
    _hasAudio = dec->has_audio() ? YES : NO;
    _decoder = std::shared_ptr<wa2::AsfMovieDecoder>(std::move(dec));
  }
  return self;
}

- (int64_t)decodeNextVideoFrameInto:(NSMutableData *)rgbaData
                              width:(NSInteger)width
                             height:(NSInteger)height
                       dropBeforeMs:(int64_t)dropBeforeMs {
  std::shared_ptr<wa2::AsfMovieDecoder> dec;
  {
    std::lock_guard<std::mutex> lock(_mu);
    dec = _decoder;
  }
  if (!dec || !rgbaData || width <= 0 || height <= 0) return -1;
  NSUInteger needed = static_cast<NSUInteger>(width) * static_cast<NSUInteger>(height) * 4u;
  if (rgbaData.length != needed) {
    [rgbaData setLength:needed];
  }
  int64_t pts =
      dec->NextVideoFrameRgba(static_cast<uint8_t *>(rgbaData.mutableBytes),
                              static_cast<int>(width), static_cast<int>(height), dropBeforeMs);
  return pts < 0 ? -1 : pts;
}

- (nullable NSData *)readAudioSamplesWithMaxFrames:(NSInteger)maxFrames {
  std::shared_ptr<wa2::AsfMovieDecoder> dec;
  {
    std::lock_guard<std::mutex> lock(_mu);
    dec = _decoder;
  }
  if (!dec || !_hasAudio || maxFrames <= 0) return nil;
  int maxShorts = static_cast<int>(std::min<NSInteger>(maxFrames, 1 << 20) * 2);
  NSMutableData *pcm =
      [NSMutableData dataWithLength:static_cast<NSUInteger>(maxShorts) * sizeof(int16_t)];
  int n = dec->ReadAudioStereoS16(static_cast<int16_t *>(pcm.mutableBytes), maxShorts);
  if (n <= 0) return nil;
  [pcm setLength:static_cast<NSUInteger>(n) * sizeof(int16_t)];
  return pcm;
}

- (void)close {
  std::shared_ptr<wa2::AsfMovieDecoder> dec;
  {
    std::lock_guard<std::mutex> lock(_mu);
    dec = std::move(_decoder);
  }
  if (dec) dec->Close();
}
@end

// ------------------------------------------------------------------ lines

@implementation WA2TextSegment
- (instancetype)initWithText:(NSString *)t ruby:(NSString *)r {
  if ((self = [super init])) {
    _text = [t copy];
    _ruby = [r copy];
  }
  return self;
}
@end

@interface WA2ScriptRuby ()
- (instancetype)initWithRuby:(const wa2::ScriptRuby &)r;
@end
@implementation WA2ScriptRuby
- (instancetype)initWithStart:(NSInteger)start end:(NSInteger)end reading:(NSString *)reading {
  if ((self = [super init])) {
    _start = start;
    _end = end;
    _reading = [reading copy];
  }
  return self;
}
- (instancetype)initWithRuby:(const wa2::ScriptRuby &)r {
  return [self initWithStart:r.start end:r.end reading:ToNS(r.reading)];
}
@end

static NSString *TrimNS(NSString *s) {
  return [s stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
}

@interface WA2Line ()
- (instancetype)initWithLine:(const wa2::DialogueLine &)l decoder:(const wa2::TextDecoder &)d;
@end
@implementation WA2Line
- (instancetype)initWithLine:(const wa2::DialogueLine &)l decoder:(const wa2::TextDecoder &)d {
  if ((self = [super init])) {
    _scene = ToNS(l.ref.scene);
    _token = l.ref.token;
    _lineNo = l.ref.line_no;
    _jp = ToNS(d.ToPlain(l.jp, wa2::TextLang::kJp));
    _hasCn = l.has_cn;
    _cn = l.has_cn ? ToNS(d.ToPlain(l.cn, wa2::TextLang::kCn)) : @"";
    _speakerJp = TrimNS(ToNS(d.ToPlain(l.speaker_jp, wa2::TextLang::kJp)));
    _speakerCn = TrimNS(ToNS(d.ToPlain(l.speaker_cn, wa2::TextLang::kCn)));
    _voiceFile = l.ref.voice ? ToNS(l.ref.voice->file) : nil;
    _read = l.read;
    NSMutableArray *segs = [NSMutableArray array];
    std::string run;
    auto flush = [&] {
      if (!run.empty()) {
        [segs addObject:[[WA2TextSegment alloc] initWithText:ToNS(run) ruby:nil]];
        run.clear();
      }
    };
    for (const auto &it : l.jp.items) {
      switch (it.kind) {
        case wa2::TextItem::Kind::kRun:
          for (int c : it.codes) run += d.JpChar(c);
          break;
        case wa2::TextItem::Kind::kRuby: {
          flush();
          std::string base, reading;
          for (int c : it.codes) base += d.JpChar(c);
          for (int c : it.reading) reading += d.JpChar(c);
          [segs addObject:[[WA2TextSegment alloc]
                              initWithText:ToNS(base)
                                      ruby:reading.empty() ? nil : ToNS(reading)]];
          break;
        }
        case wa2::TextItem::Kind::kNewLine:
        case wa2::TextItem::Kind::kPageBreak:
          run += "\n";
          break;
        case wa2::TextItem::Kind::kWait:
          break;
      }
    }
    flush();
    _jpSegments = segs;
    std::vector<wa2::ScriptRuby> ruby;
    _jpSentence = ToNS(wa2::JpSentenceFromRich(l.jp, d, &ruby));
    NSMutableArray *rs = [NSMutableArray array];
    for (const auto &r : ruby) [rs addObject:[[WA2ScriptRuby alloc] initWithRuby:r]];
    _jpScriptRuby = rs;
    _officialCn = l.has_cn ? ToNS(wa2::OfficialCnFromRich(l.cn, d)) : @"";
  }
  return self;
}
@end

@interface WA2Choice ()
- (instancetype)initWithIndex:(NSInteger)i jp:(NSString *)jp cn:(NSString *)cn;
@end
@implementation WA2Choice
- (instancetype)initWithIndex:(NSInteger)i jp:(NSString *)jp cn:(NSString *)cn {
  if ((self = [super init])) {
    _index = i;
    _jp = [jp copy];
    _cn = [cn copy];
  }
  return self;
}
@end

@interface WA2Event ()
- (instancetype)initWithEvent:(const wa2::EngineEvent &)e;
@end
@implementation WA2Event
- (instancetype)initWithEvent:(const wa2::EngineEvent &)e {
  if ((self = [super init])) {
    _kind = static_cast<WA2EventKind>(static_cast<int>(e.kind));
    _track = e.track;
    _intro = ToNS(e.intro);
    _name = ToNS(e.name);
    _channel = e.channel;
    _loop = e.loop;
    _volume = e.volume;
    _fadeMs = static_cast<NSInteger>(e.fade_ms);
    _charId = e.char_id;
  }
  return self;
}
@end

// ------------------------------------------------------------------ stage

static std::string PictureKey(const wa2::StageState &s) {
  std::string k = s.bg_dir + "/" + s.bg + "|" + s.sprite_lut + "|" + s.cg + "|" + s.lut + "|" +
                  s.sprite_effect_lut;
  for (const auto &sp : s.sprites) {
    k += "|s" + sp.image + "@" + std::to_string(sp.position) + "," + std::to_string(sp.order) +
         "," + std::to_string(sp.scale) + "," + std::to_string(sp.bright);
  }
  for (const auto &l : s.layers) {
    k += "|l" + std::to_string(l.slot) + l.dir + "/" + l.image + "@" + std::to_string(l.x) + "," +
         std::to_string(l.y) + "," + std::to_string(l.alpha) + "," + std::to_string(l.layer) + "," +
         std::to_string(l.visible) + "," + std::to_string(static_cast<int>(l.zoom * 1000));
  }
  return k;
}

@interface WA2StageSnapshot ()
- (instancetype)initWithStage:(const wa2::StageState &)s;
- (const wa2::StageState &)state;
@end
@implementation WA2StageSnapshot {
  wa2::StageState _state;
}
- (instancetype)initWithStage:(const wa2::StageState &)s {
  if ((self = [super init])) {
    _state = s;
    _serial = s.serial;
    _pictureKey = ToNS(PictureKey(s));
    _transitionKind = static_cast<WA2TransitionKind>(static_cast<int>(s.transition.kind));
    _transitionMs = static_cast<NSInteger>(s.transition.duration_ms);
    _transitionMask = ToNS(s.transition.mask);
    _transitionReverse = s.transition.reverse;
    _transitionFlipX = s.transition.flip_x;
    _transitionFlipY = s.transition.flip_y;
    _tint = s.tint;
    _tintFadeMs = static_cast<NSInteger>(s.tint_fade_ms);
    _flashSerial = s.flash_serial;
    _flashColor = s.flash_color;
    _flashInMs = static_cast<NSInteger>(s.flash_in_ms);
    _flashOutMs = static_cast<NSInteger>(s.flash_out_ms);
    _shake = s.shake;
    _windowVisible = s.window_visible;
    _novelMode = s.novel_mode;
    _weather = s.weather;
    _calendarYear = s.calendar ? s.calendar->year : 0;
    _calendarMonth = s.calendar ? s.calendar->month : 0;
    _calendarDay = s.calendar ? s.calendar->day : 0;
    _background = ToNS(s.bg);
    _eventCg = ToNS(s.cg);
    _spriteCount = static_cast<NSInteger>(s.sprites.size());
  }
  return self;
}
- (const wa2::StageState &)state {
  return _state;
}
@end

@interface WA2Assets (Core)
- (std::shared_ptr<wa2::Assets>)core;
@end

@implementation WA2Compositor {
  std::shared_ptr<wa2::Assets> _assets;
  std::unique_ptr<wa2::StageCompositor> _comp;
}
- (instancetype)initWithAssets:(WA2Assets *)assets {
  if ((self = [super init])) {
    _assets = [assets core];
    _comp = std::make_unique<wa2::StageCompositor>(_assets.get());
  }
  return self;
}
- (WA2Image *)composeSnapshot:(WA2StageSnapshot *)snapshot {
  wa2::Image img;
  _comp->Compose([snapshot state], &img);
  return MakeImage(img);
}
- (WA2Mask *)maskNamed:(NSString *)name flipX:(BOOL)flipX flipY:(BOOL)flipY {
  auto m = _comp->Mask(ToStd(name), flipX, flipY);
  return m ? [[WA2Mask alloc] initWithMask:*m] : nil;
}
- (void)clearCache {
  _comp->Clear();
}
@end

// ------------------------------------------------------------------ system

@implementation WA2SystemData {
  std::shared_ptr<wa2::SystemData> _sys;
}
- (instancetype)init {
  if ((self = [super init])) _sys = std::make_shared<wa2::SystemData>();
  return self;
}
- (std::shared_ptr<wa2::SystemData>)core {
  return _sys;
}
- (NSInteger)gflag:(NSInteger)index {
  return _sys->Gflag(static_cast<int>(index));
}
- (void)setGflag:(NSInteger)index value:(NSInteger)value {
  _sys->SetGflag(static_cast<int>(index), static_cast<int32_t>(value));
}
- (BOOL)isReadScene:(NSString *)scene line:(NSInteger)line {
  return _sys->read.IsRead(ToStd(scene), static_cast<int>(line));
}
- (NSInteger)totalRead {
  return _sys->read.TotalRead();
}
- (NSArray<NSString *> *)cgFlags {
  NSMutableArray *out = [NSMutableArray array];
  for (const auto &f : _sys->cg_flags) [out addObject:ToNS(f)];
  return out;
}
- (void)addCgFlag:(NSString *)flag {
  _sys->cg_flags.insert(ToStd(flag));
}
- (NSString *)jsonString {
  return ToNS(_sys->ToJson());
}
- (BOOL)loadJSON:(NSString *)json error:(NSError **)error {
  std::string err;
  if (!_sys->LoadJson(ToStd(json), &err)) {
    if (error) *error = MakeError(err);
    return NO;
  }
  return YES;
}
@end

@interface WA2SystemData (Core)
- (std::shared_ptr<wa2::SystemData>)core;
@end

// ------------------------------------------------------------------ engine

@implementation WA2Engine {
  std::shared_ptr<wa2::Assets> _assets;
  std::shared_ptr<wa2::SystemData> _sys;
  std::unique_ptr<wa2::Engine> _engine;
}

- (instancetype)initWithAssets:(WA2Assets *)assets
                        system:(WA2SystemData *)system
                    cnCellsTSV:(NSString *)cnCellsTSV
                    cnRemapTSV:(NSString *)cnRemapTSV {
  if ((self = [super init])) {
    _assets = [assets core];
    _sys = [system core];
    _engine = std::make_unique<wa2::Engine>(_assets.get(), _sys.get());
    _engine->decoder().SetCp932Table(Cp932Table());
    if (cnCellsTSV.length > 0) _engine->decoder().LoadCnCells(ToStd(cnCellsTSV));
    if (cnRemapTSV.length > 0) _engine->decoder().LoadCnRemap(ToStd(cnRemapTSV));
  }
  return self;
}

- (BOOL)startScene:(NSString *)scene {
  return _engine->Start(ToStd(scene));
}
- (BOOL)startReplaySlot:(NSInteger)slot {
  return _engine->StartReplay(static_cast<int>(slot));
}
- (WA2WaitKind)update:(NSInteger)deltaMs {
  return static_cast<WA2WaitKind>(static_cast<int>(_engine->Update(deltaMs).kind));
}
- (void)advance {
  _engine->Advance();
}
- (void)choose:(NSInteger)index {
  _engine->Choose(static_cast<int>(index));
}
- (void)movieFinished {
  _engine->MovieFinished();
}
- (NSArray<WA2Event *> *)drainEvents {
  NSMutableArray *out = [NSMutableArray array];
  for (const auto &e : _engine->DrainEvents()) [out addObject:[[WA2Event alloc] initWithEvent:e]];
  return out;
}
- (WA2WaitKind)waitKind {
  return static_cast<WA2WaitKind>(static_cast<int>(_engine->wait().kind));
}
- (NSString *)waitMovie {
  return ToNS(_engine->wait().movie);
}
- (NSString *)scene {
  return ToNS(_engine->scene());
}
- (BOOL)isEnded {
  return _engine->ended();
}
- (BOOL)willAutoAdvance {
  return _engine->will_auto_advance();
}
- (WA2SkipMode)skipMode {
  return static_cast<WA2SkipMode>(static_cast<int>(_engine->skip_mode()));
}
- (void)setSkipMode:(WA2SkipMode)skipMode {
  _engine->set_skip_mode(static_cast<wa2::SkipMode>(static_cast<int>(skipMode)));
}
- (BOOL)skipUnread {
  return _engine->skip_unread();
}
- (void)setSkipUnread:(BOOL)skipUnread {
  _engine->set_skip_unread(skipUnread);
}
- (NSInteger)replayMode {
  return _engine->replay_mode();
}
- (WA2Line *)currentLine {
  const auto &l = _engine->current_line();
  return l ? [[WA2Line alloc] initWithLine:*l decoder:_engine->decoder()] : nil;
}
- (NSArray<WA2Choice *> *)choices {
  NSMutableArray *out = [NSMutableArray array];
  NSInteger i = 0;
  for (const auto &c : _engine->choices()) {
    NSString *jp = TrimNS(ToNS(_engine->Plain(c.jp, wa2::TextLang::kJp)));
    NSString *cn = TrimNS(ToNS(_engine->Plain(c.cn, wa2::TextLang::kCn)));
    [out addObject:[[WA2Choice alloc] initWithIndex:i++ jp:jp cn:cn]];
  }
  return out;
}
- (NSArray<WA2Line *> *)backlogWithLimit:(NSInteger)limit {
  const auto &bl = _engine->backlog();
  size_t n = bl.size();
  size_t start = (limit > 0 && n > static_cast<size_t>(limit)) ? n - static_cast<size_t>(limit) : 0;
  NSMutableArray *out = [NSMutableArray arrayWithCapacity:n - start];
  for (size_t i = start; i < n; ++i) {
    [out addObject:[[WA2Line alloc] initWithLine:_engine->Resolve(bl[i])
                                         decoder:_engine->decoder()]];
  }
  return out;
}
- (WA2StageSnapshot *)stage {
  return [[WA2StageSnapshot alloc] initWithStage:_engine->stage()];
}
- (NSArray<NSString *> *)sceneNames {
  NSMutableArray *out = [NSMutableArray array];
  for (const auto &n : _engine->store().SceneNames()) [out addObject:ToNS(n)];
  return out;
}
- (NSInteger)unknownOpCount {
  NSInteger n = 0;
  for (const auto &[k, v] : _engine->vm().unknown_ops()) n += v;
  return n;
}
- (NSInteger)unhandledOpCount {
  NSInteger n = 0;
  for (const auto &[k, v] : _engine->unhandled_ops()) n += v;
  return n;
}
- (NSArray<NSString *> *)missingAssets {
  NSMutableArray *out = [NSMutableArray array];
  for (const auto &m : _engine->missing_assets()) [out addObject:ToNS(m)];
  return out;
}
- (NSString *)saveJSONWithTimestamp:(int64_t)timestampMs thumbnail:(NSString *)thumbnailBase64 {
  return ToNS(_engine->Save(timestampMs, ToStd(thumbnailBase64)).ToJson());
}
- (BOOL)loadJSON:(NSString *)json error:(NSError **)error {
  wa2::SaveData d;
  std::string err;
  if (!wa2::SaveData::FromJson(ToStd(json), &d, &err)) {
    if (error) *error = MakeError(err);
    return NO;
  }
  _engine->Load(d);
  return YES;
}
+ (NSDictionary<NSString *, id> *)savePreview:(NSString *)json {
  wa2::SaveData d;
  if (!wa2::SaveData::FromJson(ToStd(json), &d, nullptr)) return nil;
  return @{
    @"timestamp" : @(d.timestamp),
    @"scene" : ToNS(d.scene),
    @"previewJp" : ToNS(d.preview_jp),
    @"previewCn" : ToNS(d.preview_cn),
    @"thumbnail" : ToNS(d.thumbnail),
    @"replayMode" : @(d.replay_mode),
  };
}
- (NSDictionary<NSString *, id> *)probeMovieInfo:(NSString *)stem {
  return MakeMovieInfoDict(wa2::ProbeAsfMovieInAssets(*_assets, ToStd(stem)));
}
+ (NSDictionary<NSString *, id> *)probeMovieData:(NSData *)data {
  return [WA2Assets probeMovieData:data];
}
+ (NSDictionary<NSString *, id> *)probeMovieAtPath:(NSString *)path {
  return [WA2Assets probeMovieAtPath:path];
}
@end

// ------------------------------------------------------------------ gallery

@interface WA2CgCard ()
- (instancetype)initWithGroup:(const wa2::CgGroup &)g;
@end
@implementation WA2CgCard {
  wa2::CgGroup _group;
}
- (instancetype)initWithGroup:(const wa2::CgGroup &)g {
  if ((self = [super init])) {
    _group = g;
    _cardId = ToNS(g.id);
    _category = static_cast<NSInteger>(g.category);
    _categoryLabel = ToNS(wa2::CgCategoryLabel(g.category));
    NSMutableArray *v = [NSMutableArray array];
    for (const auto &s : g.variations) [v addObject:ToNS(s)];
    _variations = v;
    _record = g.record;
  }
  return self;
}
- (BOOL)isUnlockedIn:(WA2SystemData *)system {
  return _group.IsUnlocked(*[system core]);
}
- (NSInteger)unlockedCountIn:(WA2SystemData *)system {
  return _group.UnlockedCount(*[system core]);
}
- (BOOL)isVariation:(NSString *)variation unlockedIn:(WA2SystemData *)system {
  return wa2::CgGallery::IsUnlocked(ToStd(variation), *[system core]);
}
@end

@interface WA2BgmTrack ()
- (instancetype)initWithTrack:(const wa2::BgmTrack &)t;
@end
@implementation WA2BgmTrack {
  wa2::BgmTrack _t;
}
- (instancetype)initWithTrack:(const wa2::BgmTrack &)t {
  if ((self = [super init])) {
    _t = t;
    _slot = t.slot;
    _bgmId = t.bgm_id;
    _page = t.page;
    _title = ToNS(t.title_jp);
    _credits = ToNS(t.credits_jp);
  }
  return self;
}
- (BOOL)isUnlockedIn:(WA2SystemData *)system {
  return _t.IsUnlocked(*[system core]);
}
- (NSInteger)effectiveBgmIdIn:(WA2SystemData *)system {
  return _t.EffectiveBgmId(*[system core]);
}
@end

@interface WA2ReplayEntry ()
- (instancetype)initWithEntry:(const wa2::ReplayEntry &)e;
@end
@implementation WA2ReplayEntry {
  wa2::ReplayEntry _e;
}
- (instancetype)initWithEntry:(const wa2::ReplayEntry &)e {
  if ((self = [super init])) {
    _e = e;
    _slot = e.slot;
    _script = ToNS(e.script);
    _gflag = e.gflag;
    _thumbCg = e.thumb_cg;
    _category = static_cast<NSInteger>(e.category);
    _categoryLabel = ToNS(wa2::ReplayCategoryLabel(e.category));
    _heroineJp = ToNS(e.heroine_jp);
    _heroineCn = ToNS(e.heroine_cn);
    _titleJp = ToNS(e.title_jp);
    _titleCn = ToNS(e.title_cn);
    _thumbFile = ToNS(e.ThumbFile());
    _cgFile = ToNS(e.CgFile());
  }
  return self;
}
- (BOOL)isUnlockedIn:(WA2SystemData *)system {
  return _e.IsUnlocked(*[system core]);
}
@end

@implementation WA2Gallery
+ (NSArray<WA2CgCard *> *)cgCardsForAssets:(WA2Assets *)assets {
  wa2::CgGallery g = wa2::CgGallery::FromAssets(*[assets core]);
  NSMutableArray *out = [NSMutableArray array];
  for (const auto &grp : g.groups()) [out addObject:[[WA2CgCard alloc] initWithGroup:grp]];
  return out;
}
+ (NSInteger)cgCardTableCount {
  return static_cast<NSInteger>(wa2::CgCardTable().size());
}
+ (NSInteger)cgCardTableVariationCount {
  NSInteger n = 0;
  for (const auto &r : wa2::CgCardTable()) n += static_cast<NSInteger>(r.stems.size());
  return n;
}
+ (NSArray<WA2BgmTrack *> *)bgmTracks {
  NSMutableArray *out = [NSMutableArray array];
  for (const auto &t : wa2::BgmTracks()) [out addObject:[[WA2BgmTrack alloc] initWithTrack:t]];
  return out;
}
+ (NSArray<WA2ReplayEntry *> *)replayEntries {
  NSMutableArray *out = [NSMutableArray array];
  for (const auto &e : wa2::ReplayEntries())
    [out addObject:[[WA2ReplayEntry alloc] initWithEntry:e]];
  return out;
}
+ (void)applyBgmAutoUnlocks:(WA2SystemData *)system {
  wa2::ApplyBgmAutoUnlocks([system core].get());
}
@end

// ------------------------------------------------------------------ layout

@implementation WA2Layout
+ (double)advTopForScale:(double)textScale twoColumn:(BOOL)twoColumn {
  return wa2::message_layout::AdvTop(static_cast<float>(textScale), twoColumn);
}
+ (double)advTextAvailForTop:(double)topFraction {
  return wa2::message_layout::AdvTextAvail(static_cast<float>(topFraction));
}
+ (double)advColumnWidthForScale:(double)textScale {
  return wa2::message_layout::AdvColumnWidth(static_cast<float>(textScale));
}
+ (double)advColumnGapForScale:(double)textScale {
  return wa2::message_layout::AdvColumnGap(static_cast<float>(textScale));
}
+ (double)advSingleWidth {
  return wa2::message_layout::AdvSingleWidth();
}
+ (double)lineCapForAvail:(double)availPx size:(double)sizePx maxChars:(double)maxChars {
  return wa2::message_layout::LineCap(static_cast<float>(availPx), static_cast<float>(sizePx),
                                      static_cast<float>(maxChars));
}
+ (double)balancedCapForChars:(double)chars maxChars:(double)maxChars {
  return wa2::message_layout::BalancedCap(static_cast<float>(chars), static_cast<float>(maxChars));
}
+ (double)novelLineCapForWidth:(double)width scale:(double)scale {
  return wa2::message_layout::NovelLineCap(static_cast<float>(width), static_cast<float>(scale));
}
+ (BOOL)deckUsesTwoColumnsForTextWidth:(double)textWidth scale:(double)textScale {
  return wa2::deck_layout::ChooseBothMode(static_cast<float>(textWidth),
                                          static_cast<float>(textScale)) ==
         wa2::deck_layout::BothMode::kTwoCol;
}
+ (double)deckLineCapForTextWidth:(double)textWidth em:(double)em {
  return wa2::deck_layout::LineCap(static_cast<float>(textWidth), static_cast<float>(em));
}
+ (double)deckEmForStagePx:(double)stagePx scale:(double)textScale {
  return wa2::deck_layout::Em(static_cast<float>(stagePx), static_cast<float>(textScale));
}
+ (double)minDeckHeightForScale:(double)textScale stacked:(BOOL)stacked {
  return wa2::deck_layout::MinDeckDp(static_cast<float>(textScale), stacked);
}
+ (double)promptHeightForDeck:(double)deckHeight scale:(double)textScale stacked:(BOOL)stacked {
  return wa2::deck_layout::PromptHeight(static_cast<float>(deckHeight),
                                        static_cast<float>(textScale), stacked);
}
+ (NSInteger)novelParagraphCapacityForFrame:(double)frameHeight scale:(double)textScale {
  return wa2::deck_layout::NovelParagraphCapacity(static_cast<float>(frameHeight),
                                                  static_cast<float>(textScale));
}
+ (NSDictionary<NSString *, NSNumber *> *)portraitFrameForWidth:(double)width
                                                         height:(double)height
                                                       insetTop:(double)insetTop
                                                    insetBottom:(double)insetBottom {
  auto f = wa2::deck_layout::ComputePortraitFrame(
      static_cast<float>(width), static_cast<float>(height), static_cast<float>(insetTop),
      static_cast<float>(insetBottom));
  return @{
    @"stageX" : @(f.stage_x),
    @"stageY" : @(f.stage_y),
    @"stageW" : @(f.stage_w),
    @"stageH" : @(f.stage_h),
    @"deckX" : @(f.deck_x),
    @"deckY" : @(f.deck_y),
    @"deckW" : @(f.deck_w),
    @"deckH" : @(f.deck_h),
    @"hudY" : @(f.hud_y),
    @"hudH" : @(f.hud_h),
  };
}
+ (NSArray<NSNumber *> *)textScalePresets {
  NSMutableArray *out = [NSMutableArray array];
  for (const auto &[p, l] : wa2::text_scale::Presets()) [out addObject:@(p)];
  return out;
}
+ (NSString *)textScaleLabel:(NSInteger)percent {
  return ToNS(wa2::text_scale::PresetLabel(static_cast<int>(percent)));
}
+ (NSInteger)textScaleClamp:(NSInteger)percent {
  return wa2::text_scale::Clamp(static_cast<int>(percent));
}
+ (NSInteger)textScaleNext:(NSInteger)percent {
  return wa2::text_scale::NextPreset(static_cast<int>(percent));
}
+ (NSInteger)textScaleStep:(NSInteger)percent up:(BOOL)up {
  return wa2::text_scale::Step(static_cast<int>(percent), up);
}
+ (NSArray<NSString *> *)quickBarKeysPortrait:(BOOL)portrait
                                        novel:(BOOL)novel
                                     hasVoice:(BOOL)hasVoice {
  NSMutableArray *out = [NSMutableArray array];
  for (auto k : wa2::QuickBarKeys(portrait, novel, hasVoice))
    [out addObject:ToNS(wa2::QuickKeyLabel(k))];
  return out;
}
@end

// ------------------------------------------------------------------ AI pack

@implementation WA2AiPack {
  std::unique_ptr<wa2::OfflineAiPack> _pack;
}

- (instancetype)initWithPack:(std::unique_ptr<wa2::OfflineAiPack>)pack {
  if ((self = [super init])) {
    _pack = std::move(pack);
    const auto &m = _pack->meta();
    _packVersion = ToNS(m.pack_version);
    _promptVersion = ToNS(m.prompt_version);
    _model = ToNS(m.model);
    _modelLabel = ToNS(_pack->model_label());
    _createdAt = m.created_at;
    auto st = _pack->stats();
    _sceneCount = st.scene_count;
    _occurrenceCount = st.occurrence_count;
    _entryCount = st.entry_count;
    _fileBytes = static_cast<long long>(st.file_bytes);
  }
  return self;
}

+ (instancetype)openPath:(NSString *)path error:(NSError **)error {
  std::string err;
  auto pack = wa2::OfflineAiPack::OpenFile(ToStd(path), &err);
  if (!pack) {
    if (error) *error = MakeError(err);
    return nil;
  }
  return [[WA2AiPack alloc] initWithPack:std::move(pack)];
}

+ (instancetype)openData:(NSData *)data error:(NSError **)error {
  std::string err;
  const uint8_t *b = static_cast<const uint8_t *>(data.bytes);
  auto pack =
      wa2::OfflineAiPack::Open(wa2::MemorySource(std::vector<uint8_t>(b, b + data.length)), &err);
  if (!pack) {
    if (error) *error = MakeError(err);
    return nil;
  }
  return [[WA2AiPack alloc] initWithPack:std::move(pack)];
}

- (BOOL)containsScene:(NSString *)scene token:(NSInteger)token sentence:(NSString *)sentence {
  return _pack->Contains(ToStd(scene), static_cast<int>(token), ToStd(sentence));
}

- (NSString *)lookupJSONForScene:(NSString *)scene
                           token:(NSInteger)token
                        sentence:(NSString *)sentence {
  wa2::PackEntry e;
  if (!_pack->Lookup(ToStd(scene), static_cast<int>(token), ToStd(sentence), &e)) return nil;
  return ToNS(e.ToJson().Dump());
}

- (NSArray<WA2ScriptRuby *> *)lookupRubyForScene:(NSString *)scene
                                           token:(NSInteger)token
                                        sentence:(NSString *)sentence {
  wa2::PackEntry e;
  if (!_pack->Lookup(ToStd(scene), static_cast<int>(token), ToStd(sentence), &e)) return @[];
  NSMutableArray<WA2ScriptRuby *> *out = [NSMutableArray arrayWithCapacity:e.ruby.size()];
  for (const auto &r : e.ruby) {
    [out addObject:[[WA2ScriptRuby alloc] initWithStart:r.start end:r.end reading:ToNS(r.reading)]];
  }
  return out;
}

+ (int64_t)hash64:(NSString *)sentence {
  return wa2::AiPackHash64(ToStd(sentence));
}

+ (int32_t)noteScopeHash:(NSString *)cn {
  return wa2::AiPackNoteScopeHash(ToStd(cn));
}
@end

// ------------------------------------------------------------------ Furigana

@implementation WA2FuriganaPack {
  std::unique_ptr<wa2::FuriganaPack> _pack;
}

- (instancetype)initWithPack:(std::unique_ptr<wa2::FuriganaPack>)pack {
  if ((self = [super init])) {
    _pack = std::move(pack);
    _entryCount = _pack->entry_count();
  }
  return self;
}

+ (instancetype)openFile:(NSString *)path error:(NSError **)error {
  std::string err;
  auto pack = wa2::FuriganaPack::OpenFile(ToStd(path), &err);
  if (!pack) {
    if (error) *error = MakeError(err);
    return nil;
  }
  return [[WA2FuriganaPack alloc] initWithPack:std::move(pack)];
}

+ (instancetype)openData:(NSData *)data error:(NSError **)error {
  std::string err;
  std::vector<uint8_t> buf;
  if (data.length > 0 && data.bytes != nullptr) {
    const uint8_t *b = static_cast<const uint8_t *>(data.bytes);
    buf.assign(b, b + data.length);
  }
  auto pack = wa2::FuriganaPack::Open(wa2::MemorySource(std::move(buf)), &err);
  if (!pack) {
    if (error) *error = MakeError(err);
    return nil;
  }
  return [[WA2FuriganaPack alloc] initWithPack:std::move(pack)];
}

- (NSArray<WA2ScriptRuby *> *)lookupSentence:(NSString *)jpSentence {
  std::vector<wa2::PackRuby> spans = _pack->Lookup(ToStd(jpSentence));
  if (spans.empty()) return @[];
  NSMutableArray<WA2ScriptRuby *> *out = [NSMutableArray arrayWithCapacity:spans.size()];
  for (const auto &r : spans) {
    [out addObject:[[WA2ScriptRuby alloc] initWithStart:r.start end:r.end reading:ToNS(r.reading)]];
  }
  return out;
}
@end
