// Copyright 2026 Google LLC
//
// Objective-C bridge over the portable C++ WA2 engine core, consumed by the
// SwiftUI host. Pure Objective-C interface (no C++ in this header).

#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

typedef NS_ENUM(NSInteger, WA2WaitKind) {
  WA2WaitKindNone = 0,
  WA2WaitKindClick,
  WA2WaitKindFrame,
  WA2WaitKindUntil,
  WA2WaitKindChoice,
  WA2WaitKindMovie,
  WA2WaitKindEnded,
};

typedef NS_ENUM(NSInteger, WA2SkipMode) {
  WA2SkipModeOff = 0,
  WA2SkipModeReadOnly,
  WA2SkipModeAll,
};

typedef NS_ENUM(NSInteger, WA2TransitionKind) {
  WA2TransitionKindCut = 0,
  WA2TransitionKindFade,
  WA2TransitionKindMask,
};

typedef NS_ENUM(NSInteger, WA2EventKind) {
  WA2EventKindPlayBgm = 0,
  WA2EventKindStopBgm,
  WA2EventKindPlaySe,
  WA2EventKindStopSe,
  WA2EventKindSeVolume,
  WA2EventKindPlayVoice,
  WA2EventKindStopVoice,
  WA2EventKindPlayMovie,
  WA2EventKindSceneChanged,
  WA2EventKindGameEnded,
};

/// Premultiplied RGBA8888 image (top-down rows, `width * 4` bytes per row).
@interface WA2Image : NSObject
@property(nonatomic, readonly) NSInteger width;
@property(nonatomic, readonly) NSInteger height;
@property(nonatomic, readonly) BOOL hasAlpha;
@property(nonatomic, readonly) NSData *rgba;
@end

/// 8-bit dissolve mask resampled to 1280x720 (`grp/f0%03d.bmp`).
@interface WA2Mask : NSObject
@property(nonatomic, readonly) NSInteger width;
@property(nonatomic, readonly) NSInteger height;
@property(nonatomic, readonly) NSData *levels;
@end

/// Decoded PCM (interleaved signed 16-bit).
@interface WA2PCM : NSObject
@property(nonatomic, readonly) NSInteger sampleRate;
@property(nonatomic, readonly) NSInteger channels;
@property(nonatomic, readonly) NSInteger frames;
@property(nonatomic, readonly) NSData *samples;
@end

/// One archive found by the game-folder preflight checker.
@interface WA2PakInfo : NSObject
@property(nonatomic, readonly, copy) NSString *fileName;
@property(nonatomic, readonly, copy) NSString *path;
@property(nonatomic, readonly) BOOL inIC;
/// "KCAP", "LAC", "ASF" or "?".
@property(nonatomic, readonly, copy) NSString *kind;
@property(nonatomic, readonly) long long bytes;
@property(nonatomic, readonly) NSInteger entries;
@end

/// Engine-faithful asset file system over a WA2 install directory
/// (loose `<dir>/` -> patch.pak -> `<dir>.pak` -> `IC/<dir>.pak`).
@interface WA2Assets : NSObject
- (instancetype)initWithRootPath:(NSString *)rootPath NS_DESIGNATED_INITIALIZER;
- (instancetype)init NS_UNAVAILABLE;
@property(nonatomic, readonly, copy) NSString *rootPath;
/// True when `script.pak` (JP) or `ck-gal.pak` (CN) is present.
@property(nonatomic, readonly) BOOL isValid;
@property(nonatomic, readonly) BOOL hasJapaneseScript;
@property(nonatomic, readonly) BOOL hasChineseScript;
- (NSArray<WA2PakInfo *> *)preflight;
- (nullable NSData *)readFileInDir:(NSString *)dir name:(NSString *)name;
- (BOOL)existsInDir:(NSString *)dir name:(NSString *)name;
/// Raw audio payload (OGG / WAV) from `BGM` / `SE` / `VOICE` (LAC archives).
- (nullable NSData *)audioDataInGroup:(NSString *)group name:(NSString *)name;
/// Decoded image (TGA / BMP) with up to two `.amp` LUTs applied.
- (nullable WA2Image *)imageInDir:(NSString *)dir
                             name:(NSString *)name
                              lut:(nullable NSString *)lut
                             lut2:(nullable NSString *)lut2;
/// Raw ASF movie container `<stem><variant>.pak` path, or nil.
- (nullable NSString *)asfMoviePathForStem:(NSString *)stem;
/// User-converted `<stem>.mp4|.m4v|.mov` (root, IC/, movies/ or movie/), or nil.
- (nullable NSString *)convertedMoviePathForStem:(NSString *)stem;
/// Probes the raw MS-ASF `.pak` header for `stem` (`exists`, `width`, `height`,
/// `durationMs`, `videoCodec`, `audioCodec`, `sampleRate`, `channels`, `pakPath`).
- (NSDictionary<NSString *, id> *)probeMovieInfo:(NSString *)stem;
+ (NSDictionary<NSString *, id> *)probeMovieData:(NSData *)data;
+ (NSDictionary<NSString *, id> *)probeMovieAtPath:(NSString *)path;
@end

@interface WA2AudioDecoder : NSObject
/// Decodes an in-memory Ogg Vorbis or RIFF WAVE payload.
+ (nullable WA2PCM *)decodeData:(NSData *)data error:(NSError **)error;
@end

/// Native FFmpeg-backed decoder for raw MS-ASF movie containers (`mv*0.pak`:
/// WMV3 video + WMAv2 audio).
@interface WA2MovieDecoder : NSObject
- (nullable instancetype)initWithPath:(NSString *)path NS_DESIGNATED_INITIALIZER;
- (instancetype)init NS_UNAVAILABLE;
@property(nonatomic, readonly) NSInteger width;
@property(nonatomic, readonly) NSInteger height;
@property(nonatomic, readonly) double displayAspect;
@property(nonatomic, readonly) int64_t durationMs;
@property(nonatomic, readonly) NSInteger sampleRate;
@property(nonatomic, readonly) BOOL hasAudio;
/// Decodes the next video frame (skipping frames older than `dropBeforeMs`)
/// into `rgbaData` (resizing it to `width * height * 4` bytes if needed).
/// Returns presentation timestamp in ms (>= 0), or -1 on EOF.
- (int64_t)decodeNextVideoFrameInto:(NSMutableData *)rgbaData
                              width:(NSInteger)width
                             height:(NSInteger)height
                       dropBeforeMs:(int64_t)dropBeforeMs;
/// Reads up to `maxFrames` stereo 16-bit PCM frames (`maxFrames * 2` int16_t
/// samples). Returns interleaved int16_t stereo data when > 0 samples are read,
/// or nil on EOF.
- (nullable NSData *)readAudioSamplesWithMaxFrames:(NSInteger)maxFrames;
- (void)close;
@end

/// Text segment of a line: plain run (`ruby == nil`) or script furigana.
@interface WA2TextSegment : NSObject
- (instancetype)initWithText:(NSString *)text ruby:(nullable NSString *)ruby;
@property(nonatomic, readonly, copy) NSString *text;
@property(nonatomic, readonly, copy, nullable) NSString *ruby;
@end

/// Furigana span over `jpSentence` (UTF-16 offsets).
@interface WA2ScriptRuby : NSObject
- (instancetype)initWithStart:(NSInteger)start end:(NSInteger)end reading:(NSString *)reading;
@property(nonatomic, readonly) NSInteger start;
@property(nonatomic, readonly) NSInteger end;
@property(nonatomic, readonly, copy) NSString *reading;
@end

/// A resolved dialogue / narration line (both languages + speaker + voice).
@interface WA2Line : NSObject
@property(nonatomic, readonly, copy) NSString *scene;
@property(nonatomic, readonly) NSInteger token;
@property(nonatomic, readonly) NSInteger lineNo;
/// JP display text (`\n` kept, ruby as base only).
@property(nonatomic, readonly, copy) NSString *jp;
/// CK-GAL Chinese display text ("" when ck-gal.pak is absent).
@property(nonatomic, readonly, copy) NSString *cn;
@property(nonatomic, readonly) BOOL hasCn;
@property(nonatomic, readonly, copy) NSString *speakerJp;
@property(nonatomic, readonly, copy) NSString *speakerCn;
/// `{scene}_{line:04d}_{spk:02d}.OGG` in VOICE.PAK, or nil.
@property(nonatomic, readonly, copy, nullable) NSString *voiceFile;
@property(nonatomic, readonly) BOOL read;
/// JP text split into plain runs and `<R base|reading>` ruby segments.
@property(nonatomic, readonly, copy) NSArray<WA2TextSegment *> *jpSegments;
/// AI-pack key sentence (JpSentence.fromRich: no newlines) + script ruby.
@property(nonatomic, readonly, copy) NSString *jpSentence;
@property(nonatomic, readonly, copy) NSArray<WA2ScriptRuby *> *jpScriptRuby;
/// CK-GAL line for AI comparison (newlines -> spaces, trimmed).
@property(nonatomic, readonly, copy) NSString *officialCn;
@end

@interface WA2Choice : NSObject
@property(nonatomic, readonly) NSInteger index;
@property(nonatomic, readonly, copy) NSString *jp;
@property(nonatomic, readonly, copy) NSString *cn;
@end

/// Engine -> host side effect (audio / movie / scene).
@interface WA2Event : NSObject
@property(nonatomic, readonly) WA2EventKind kind;
@property(nonatomic, readonly) NSInteger track;
/// BGM `_A` intro file ("" when single-file), loop file / SE / voice / movie
/// stem / scene name in `name`.
@property(nonatomic, readonly, copy) NSString *intro;
@property(nonatomic, readonly, copy) NSString *name;
@property(nonatomic, readonly) NSInteger channel;
@property(nonatomic, readonly) BOOL loop;
@property(nonatomic, readonly) NSInteger volume;
@property(nonatomic, readonly) NSInteger fadeMs;
@property(nonatomic, readonly) NSInteger charId;
@end

/// Immutable copy of the engine StageState (safe to hand to other threads).
@interface WA2StageSnapshot : NSObject
@property(nonatomic, readonly) NSInteger serial;
/// Changes whenever the composited picture (bg/sprites/CG/layers/LUTs) does.
@property(nonatomic, readonly, copy) NSString *pictureKey;
@property(nonatomic, readonly) WA2TransitionKind transitionKind;
@property(nonatomic, readonly) NSInteger transitionMs;
@property(nonatomic, readonly, copy) NSString *transitionMask;
@property(nonatomic, readonly) BOOL transitionReverse;
@property(nonatomic, readonly) BOOL transitionFlipX;
@property(nonatomic, readonly) BOOL transitionFlipY;
/// 0xRRGGBB (0x808080 neutral) F/FB tint and its tween duration.
@property(nonatomic, readonly) NSInteger tint;
@property(nonatomic, readonly) NSInteger tintFadeMs;
@property(nonatomic, readonly) NSInteger flashSerial;
@property(nonatomic, readonly) NSInteger flashColor;
@property(nonatomic, readonly) NSInteger flashInMs;
@property(nonatomic, readonly) NSInteger flashOutMs;
@property(nonatomic, readonly) NSInteger shake;
@property(nonatomic, readonly) BOOL windowVisible;
@property(nonatomic, readonly) BOOL novelMode;
/// -1 none, 4 = snow.
@property(nonatomic, readonly) NSInteger weather;
@property(nonatomic, readonly) NSInteger calendarYear;  // 0 = no card
@property(nonatomic, readonly) NSInteger calendarMonth;
@property(nonatomic, readonly) NSInteger calendarDay;
@property(nonatomic, readonly, copy) NSString *background;
@property(nonatomic, readonly, copy) NSString *eventCg;
@property(nonatomic, readonly) NSInteger spriteCount;
@end

/// CPU stage compositor (bg -> sprites -> layers -> CG with exact LUT
/// routing). Thread-safe; compose off the main thread.
@interface WA2Compositor : NSObject
- (instancetype)initWithAssets:(WA2Assets *)assets NS_DESIGNATED_INITIALIZER;
- (instancetype)init NS_UNAVAILABLE;
- (WA2Image *)composeSnapshot:(WA2StageSnapshot *)snapshot;
- (nullable WA2Mask *)maskNamed:(NSString *)name flipX:(BOOL)flipX flipY:(BOOL)flipY;
- (void)clearCache;
@end

/// Global persistent data (Sys.sav): 1024 gflags, read tracker, CG/BGM flags.
@interface WA2SystemData : NSObject
- (instancetype)init NS_DESIGNATED_INITIALIZER;
- (NSInteger)gflag:(NSInteger)index;
- (void)setGflag:(NSInteger)index value:(NSInteger)value;
- (BOOL)isReadScene:(NSString *)scene line:(NSInteger)line;
@property(nonatomic, readonly) NSInteger totalRead;
@property(nonatomic, readonly, copy) NSArray<NSString *> *cgFlags;
- (void)addCgFlag:(NSString *)flag;
- (NSString *)jsonString;
- (BOOL)loadJSON:(NSString *)json error:(NSError **)error;
@end

/// The WA2 engine + reverse-engineered LSCR VM. Not thread-safe: drive it
/// from the main actor (`update` every frame, `advance` on tap).
@interface WA2Engine : NSObject
- (instancetype)initWithAssets:(WA2Assets *)assets
                        system:(WA2SystemData *)system
                    cnCellsTSV:(nullable NSString *)cnCellsTSV
                    cnRemapTSV:(nullable NSString *)cnRemapTSV NS_DESIGNATED_INITIALIZER;
- (instancetype)init NS_UNAVAILABLE;

/// "1001" = IC prologue, "2001" = CC.
- (BOOL)startScene:(NSString *)scene;
/// Scene Replay slot 1..24 through `9999.bnr`.
- (BOOL)startReplaySlot:(NSInteger)slot;
- (WA2WaitKind)update:(NSInteger)deltaMs;
- (void)advance;
- (void)choose:(NSInteger)index;
- (void)movieFinished;
- (NSArray<WA2Event *> *)drainEvents;

@property(nonatomic, readonly) WA2WaitKind waitKind;
@property(nonatomic, readonly, copy) NSString *waitMovie;
@property(nonatomic, readonly, copy) NSString *scene;
@property(nonatomic, readonly) BOOL isEnded;
@property(nonatomic, readonly) BOOL willAutoAdvance;
@property(nonatomic) WA2SkipMode skipMode;
@property(nonatomic) BOOL skipUnread;
@property(nonatomic, readonly) NSInteger replayMode;
@property(nonatomic, readonly, nullable) WA2Line *currentLine;
@property(nonatomic, readonly, copy) NSArray<WA2Choice *> *choices;
/// Backlog (oldest first, up to 500 lines).
- (NSArray<WA2Line *> *)backlogWithLimit:(NSInteger)limit;
@property(nonatomic, readonly) WA2StageSnapshot *stage;
@property(nonatomic, readonly, copy) NSArray<NSString *> *sceneNames;
@property(nonatomic, readonly) NSInteger unknownOpCount;
@property(nonatomic, readonly) NSInteger unhandledOpCount;
@property(nonatomic, readonly, copy) NSArray<NSString *> *missingAssets;

/// Save slot JSON (VM snapshot, stage, audio, backlog, preview text).
- (NSString *)saveJSONWithTimestamp:(int64_t)timestampMs
                          thumbnail:(nullable NSString *)thumbnailBase64;
- (BOOL)loadJSON:(NSString *)json error:(NSError **)error;
/// Preview fields of a save JSON without loading it.
+ (nullable NSDictionary<NSString *, id> *)savePreview:(NSString *)json;

/// Probes the raw MS-ASF `.pak` header for `stem` (`exists`, `width`, `height`,
/// `durationMs`, `videoCodec`, `audioCodec`, `sampleRate`, `channels`, `pakPath`).
- (NSDictionary<NSString *, id> *)probeMovieInfo:(NSString *)stem;
+ (NSDictionary<NSString *, id> *)probeMovieData:(NSData *)data;
+ (NSDictionary<NSString *, id> *)probeMovieAtPath:(NSString *)path;
@end

@interface WA2CgCard : NSObject
@property(nonatomic, readonly, copy) NSString *cardId;
/// 0 = IC, 1 = CC/Coda, 2 = other.
@property(nonatomic, readonly) NSInteger category;
@property(nonatomic, readonly, copy) NSString *categoryLabel;
@property(nonatomic, readonly, copy) NSArray<NSString *> *variations;
@property(nonatomic, readonly) NSInteger record;
- (BOOL)isUnlockedIn:(WA2SystemData *)system;
- (NSInteger)unlockedCountIn:(WA2SystemData *)system;
- (BOOL)isVariation:(NSString *)variation unlockedIn:(WA2SystemData *)system;
@end

@interface WA2BgmTrack : NSObject
@property(nonatomic, readonly) NSInteger slot;
@property(nonatomic, readonly) NSInteger bgmId;
/// 0 = Page 1 · IC, 1 = Page 2 · CC / Coda.
@property(nonatomic, readonly) NSInteger page;
@property(nonatomic, readonly, copy) NSString *title;
@property(nonatomic, readonly, copy) NSString *credits;
- (BOOL)isUnlockedIn:(WA2SystemData *)system;
- (NSInteger)effectiveBgmIdIn:(WA2SystemData *)system;
@end

@interface WA2ReplayEntry : NSObject
@property(nonatomic, readonly) NSInteger slot;
@property(nonatomic, readonly, copy) NSString *script;
@property(nonatomic, readonly) NSInteger gflag;
@property(nonatomic, readonly) NSInteger thumbCg;
/// 0 = IC, 1 = CC, 2 = Coda.
@property(nonatomic, readonly) NSInteger category;
@property(nonatomic, readonly, copy) NSString *categoryLabel;
@property(nonatomic, readonly, copy) NSString *heroineJp;
@property(nonatomic, readonly, copy) NSString *heroineCn;
@property(nonatomic, readonly, copy) NSString *titleJp;
@property(nonatomic, readonly, copy) NSString *titleCn;
@property(nonatomic, readonly, copy) NSString *thumbFile;
@property(nonatomic, readonly, copy) NSString *cgFile;
- (BOOL)isUnlockedIn:(WA2SystemData *)system;
@end

@interface WA2Gallery : NSObject
/// 149-card CG gallery indexed from the install (card table from WA2.exe).
+ (NSArray<WA2CgCard *> *)cgCardsForAssets:(WA2Assets *)assets;
/// Card table size (149) and total variation ids (272).
+ (NSInteger)cgCardTableCount;
+ (NSInteger)cgCardTableVariationCount;
+ (NSArray<WA2BgmTrack *> *)bgmTracks;
+ (NSArray<WA2ReplayEntry *> *)replayEntries;
+ (void)applyBgmAutoUnlocks:(WA2SystemData *)system;
@end

/// Pure layout geometry (MessageLayout / DeckLayout / TextScale / QuickBar).
@interface WA2Layout : NSObject
+ (double)advTopForScale:(double)textScale twoColumn:(BOOL)twoColumn;
+ (double)advTextAvailForTop:(double)topFraction;
+ (double)advColumnWidthForScale:(double)textScale;
+ (double)advColumnGapForScale:(double)textScale;
+ (double)advSingleWidth;
+ (double)lineCapForAvail:(double)availPx size:(double)sizePx maxChars:(double)maxChars;
+ (double)balancedCapForChars:(double)chars maxChars:(double)maxChars;
+ (double)novelLineCapForWidth:(double)width scale:(double)scale;
/// YES = two-column CN|JP, NO = stacked CN above JP (portrait deck).
+ (BOOL)deckUsesTwoColumnsForTextWidth:(double)textWidth scale:(double)textScale;
+ (double)deckLineCapForTextWidth:(double)textWidth em:(double)em;
+ (double)deckEmForStagePx:(double)stagePx scale:(double)textScale;
+ (double)minDeckHeightForScale:(double)textScale stacked:(BOOL)stacked;
+ (double)promptHeightForDeck:(double)deckHeight scale:(double)textScale stacked:(BOOL)stacked;
+ (NSInteger)novelParagraphCapacityForFrame:(double)frameHeight scale:(double)textScale;
/// Split-Stage Theater portrait frame: keys stageX/Y/W/H, deckX/Y/W/H, hudY/H.
+ (NSDictionary<NSString *, NSNumber *> *)portraitFrameForWidth:(double)width
                                                         height:(double)height
                                                       insetTop:(double)insetTop
                                                    insetBottom:(double)insetBottom;
+ (NSArray<NSNumber *> *)textScalePresets;
+ (NSString *)textScaleLabel:(NSInteger)percent;
+ (NSInteger)textScaleClamp:(NSInteger)percent;
+ (NSInteger)textScaleNext:(NSInteger)percent;
+ (NSInteger)textScaleStep:(NSInteger)percent up:(BOOL)up;
/// Quick-bar labels: 6 landscape ADV, 7/8 landscape NOVEL, 7 portrait dock.
+ (NSArray<NSString *> *)quickBarKeysPortrait:(BOOL)portrait
                                        novel:(BOOL)novel
                                     hasVoice:(BOOL)hasVoice;
@end

/// Method 3A clean-room offline AI pack (`ai-pack-v1`, `WA2AIPK1`).
@interface WA2AiPack : NSObject
+ (nullable instancetype)openPath:(NSString *)path error:(NSError **)error;
+ (nullable instancetype)openData:(NSData *)data error:(NSError **)error;
- (instancetype)init NS_UNAVAILABLE;
@property(nonatomic, readonly, copy) NSString *packVersion;
@property(nonatomic, readonly, copy) NSString *promptVersion;
@property(nonatomic, readonly, copy) NSString *model;
@property(nonatomic, readonly, copy) NSString *modelLabel;
@property(nonatomic, readonly) int64_t createdAt;
@property(nonatomic, readonly) NSInteger sceneCount;
@property(nonatomic, readonly) NSInteger occurrenceCount;
@property(nonatomic, readonly) NSInteger entryCount;
@property(nonatomic, readonly) long long fileBytes;
- (BOOL)containsScene:(nullable NSString *)scene
                token:(NSInteger)token
             sentence:(NSString *)sentence;
/// Raw clean-room entry JSON (spans over `sentence`) or nil when uncovered.
- (nullable NSString *)lookupJSONForScene:(nullable NSString *)scene
                                    token:(NSInteger)token
                                 sentence:(NSString *)sentence;
/// Auto-furigana ruby spans from the offline AI pack (empty when uncovered).
- (NSArray<WA2ScriptRuby *> *)lookupRubyForScene:(nullable NSString *)scene
                                           token:(NSInteger)token
                                        sentence:(NSString *)sentence;
+ (int64_t)hash64:(NSString *)sentence;
+ (int32_t)noteScopeHash:(NSString *)cn;
@end

/// Clean-room Japanese kanji furigana pack (`WA2FURI1`, `wa2_furigana.bin`).
@interface WA2FuriganaPack : NSObject
+ (nullable instancetype)openFile:(NSString *)path error:(NSError **)error;
+ (nullable instancetype)openData:(NSData *)data error:(NSError **)error;
- (instancetype)init NS_UNAVAILABLE;
@property(nonatomic, readonly) NSInteger entryCount;
- (NSArray<WA2ScriptRuby *> *)lookupSentence:(NSString *)jpSentence;
@end

NS_ASSUME_NONNULL_END
