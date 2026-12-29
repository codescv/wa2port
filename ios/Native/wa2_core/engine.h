// Copyright 2026 Google LLC
//
// The WA2 engine: owns the LSCR VM and turns engine calls (opcodes 128..238)
// into an immutable StageState snapshot, dialogue lines, choices and one-shot
// EngineEvents (audio / movie / scene). Not thread-safe: drive it from one
// game-loop thread. Also: global SystemData (gflags 1024 x i32, read tracker,
// CG / BGM flags) and save-slot serialization.

#ifndef WA2PORT_CORE_ENGINE_H_
#define WA2PORT_CORE_ENGINE_H_

#include <cstdint>
#include <deque>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <vector>

#include "wa2_core/archive.h"
#include "wa2_core/json.h"
#include "wa2_core/script.h"
#include "wa2_core/text.h"

namespace wa2 {

namespace stage {
inline constexpr int kWidth = 1280;
inline constexpr int kHeight = 720;
inline constexpr int kNeutralTint = 0x808080;
// WA2.exe .rdata 0x4be0bc: sprite position index -> x offset from centre.
inline constexpr int kPositionX[] = {-288, 0,    288,  -384, 384, -480,
                                     480,  -480, -160, 160,  480};
// Sprite-slot prefix table (.rdata 0x4a2904); nullptr = unused id.
const char* CharPrefix(int char_id);
// Script timing is in 60 Hz frames.
int64_t FramesToMs(int frames);
}  // namespace stage

struct SpriteState {
  int char_id = 0;
  std::string prefix;
  int number = 0;
  int position = 0;
  std::string image;  // char.pak file name
  int order = 0;      // later = on top
  int scale = 256;    // 1/256 units
  int bright = 128;   // 128 = neutral
  int center_x() const;
  bool operator==(const SpriteState& o) const;
};

struct BmpLayer {
  int slot = 0;
  std::string image;
  std::string dir = "grp";
  int layer = 0;
  bool visible = true;
  int alpha = 255;
  int x = 0;
  int y = 0;
  float zoom = 1.f;
  std::map<int, int> params;
  bool operator==(const BmpLayer& o) const;
};

enum class TransitionKind { kCut, kFade, kMask };

struct Transition {
  TransitionKind kind = TransitionKind::kCut;
  int64_t duration_ms = 0;
  std::string mask;  // `f0%03d.bmp` for kMask
  bool reverse = false;
  bool flip_x = false;
  bool flip_y = false;
};

struct CalendarCard {
  int year = 0, month = 0, day = 0;
};

// Everything the renderer needs to draw the 1280x720 stage.
struct StageState {
  std::string bg;  // "" = black
  std::string bg_dir = "bak";
  std::string sprite_lut;  // B....amp or time-mode default
  std::string cg;          // event CG (grp)
  std::vector<SpriteState> sprites;
  std::vector<BmpLayer> layers;
  std::string lut;                // effect slot 1: bg / CG / layers
  std::string sprite_effect_lut;  // effect slot 2: sprites
  int chroma = 0;
  int time_mode = 0;
  int weather = -1;  // -1 = none, 4 = snow
  int tint = stage::kNeutralTint;
  int64_t tint_fade_ms = 0;
  int flash_serial = 0;
  int flash_color = stage::kNeutralTint;
  int64_t flash_in_ms = 0;
  int64_t flash_out_ms = 0;
  int shake = 0;
  Transition transition;
  int serial = 0;  // bumps when the picture changes
  bool window_visible = false;
  bool novel_mode = false;
  std::optional<CalendarCard> calendar;

  // True when the composited picture (bg/sprites/cg/layers/LUTs) differs.
  bool SamePicture(const StageState& o) const;
};

struct VoiceRef {
  std::string file;
  int char_id = 0;
};

struct LineRef {
  std::string scene;
  int token = -1;
  int line_no = -1;
  int speaker_token = -1;
  std::optional<VoiceRef> voice;
  bool SameLine(const LineRef& o) const {
    return scene == o.scene && token == o.token && line_no == o.line_no;
  }
};

// A line ready for display (both languages, speaker, voice).
struct DialogueLine {
  LineRef ref;
  RichText jp;
  RichText cn;
  bool has_cn = false;
  RichText speaker_jp;
  RichText speaker_cn;
  bool read = false;
};

struct ChoiceOption {
  int token = -1;
  RichText jp;
  RichText cn;
};

// Engine -> host side effects, drained every frame.
struct EngineEvent {
  enum class Kind {
    kPlayBgm,
    kStopBgm,
    kPlaySe,
    kStopSe,
    kSeVolume,
    kPlayVoice,
    kStopVoice,
    kPlayMovie,
    kSceneChanged,
    kGameEnded,
  };
  Kind kind = Kind::kSceneChanged;
  int track = 0;      // BGM
  std::string intro;  // BGM `_A` (may be empty)
  std::string name;   // BGM loop / SE / voice file / movie stem / scene
  int channel = 0;    // SE
  bool loop = false;  // SE
  int volume = 255;
  int64_t fade_ms = 0;
  int char_id = 0;  // voice
};
const char* EventKindName(EngineEvent::Kind kind);

// SE channel used by one-shot `SE()` calls (ambient channels are 0..3).
inline constexpr int kSeOneshotChannel = 8;

enum class SkipMode { kOff, kReadOnly, kAll };

// Persistent per-scene "already read" bitsets indexed by line number.
class ReadTracker {
 public:
  bool IsRead(const std::string& scene, int line) const;
  void MarkRead(const std::string& scene, int line);
  int ReadCount(const std::string& scene) const;
  int TotalRead() const;
  Json Export() const;
  void Import(const Json& j);

 private:
  std::map<std::string, std::vector<uint8_t>> sets_;  // little-endian bits
};

// Number of global flags (WA2.exe 0x521930; Sys.sav offset 0x268480).
inline constexpr int kGflagCount = 1024;

// Global, save-independent data (`Sys.sav` equivalent).
struct SystemData {
  std::vector<int32_t> gflags = std::vector<int32_t>(kGflagCount, 0);
  ReadTracker read;
  std::set<std::string> cg_flags;
  std::set<int> bgm_flags;

  int32_t Gflag(int i) const {
    return i >= 0 && i < kGflagCount ? gflags[i] : 0;
  }
  void SetGflag(int i, int32_t v) {
    if (i >= 0 && i < kGflagCount) gflags[i] = v;
  }
  std::string ToJson() const;
  bool LoadJson(const std::string& text, std::string* error);
};

struct AudioState {
  int bgm_track = 0;
  int bgm_volume = 255;
  std::map<int, std::pair<std::string, int>> loops;  // ch -> (name, volume)
};

// One save slot.
struct SaveData {
  int version = 1;
  int64_t timestamp = 0;
  std::string scene;
  std::string preview_jp;
  std::string preview_cn;
  VmSnapshot vm;
  StageState stage;
  AudioState audio;
  std::optional<LineRef> message;
  int voice_scene = 0;
  int speaker_token = -1;
  std::vector<int> pending_choices;
  std::vector<LineRef> backlog;
  std::string thumbnail;  // base64 PNG/JPEG supplied by the host
  int replay_mode = 0;

  std::string ToJson() const;
  static bool FromJson(const std::string& text, SaveData* out,
                       std::string* error);
};

// Comma-token stream of one `NNNN.txt` (raw bytes per token).
struct TokenStream {
  std::vector<std::string> tokens;
  static TokenStream Split(const std::vector<uint8_t>& data);
  RichText Rich(int i) const;
  size_t size() const { return tokens.size(); }
};

struct Scene {
  std::string name;
  std::shared_ptr<LscrProgram> program;
  TokenStream jp;
  TokenStream cn;
  bool has_cn = false;
};

struct GlobalVar {
  int type = 0;
  std::string name;
  int init = 0;
};

// Loads scenes from `script.pak` (JP, + `IC/`) and `ck-gal.pak` (CN).
class ScenarioStore {
 public:
  explicit ScenarioStore(const Assets* assets);
  std::shared_ptr<Scene> GetScene(const std::string& name);
  std::vector<std::string> SceneNames() const;
  const std::map<int, FuncSpec>& functions();
  const std::vector<GlobalVar>& global_vars();
  bool has_jp() const { return !jp_.empty(); }
  bool has_cn() const { return !cn_.empty(); }

 private:
  bool ReadFirst(const std::vector<const KcapArchive*>& list,
                 const std::string& name, std::vector<uint8_t>* out) const;
  bool ReadAny(const std::string& name, std::vector<uint8_t>* out) const;
  const Assets* assets_;
  std::vector<const KcapArchive*> jp_;
  std::vector<const KcapArchive*> cn_;
  std::map<std::string, std::shared_ptr<Scene>> cache_;
  bool functions_loaded_ = false;
  std::map<int, FuncSpec> functions_;
  bool globals_loaded_ = false;
  std::vector<GlobalVar> globals_;
};

class Engine : public VmHost {
 public:
  static constexpr int kBacklogMax = 500;
  static constexpr int kBacklogSave = 200;

  Engine(const Assets* assets, SystemData* system);
  ~Engine() override;

  // ---- host API
  bool Start(const std::string& scene_name);  // "1001" IC, "2001" CC
  // Scene Replay slot 1..24 via `9999.bnr` (GetReplayMode = slot).
  bool StartReplay(int slot, const std::string& fallback_script = "");
  // Advances the clock and runs the VM until it blocks.
  const WaitState& Update(int64_t delta_ms);
  void Advance();
  void Choose(int index);
  void MovieFinished();
  std::vector<EngineEvent> DrainEvents();
  DialogueLine Resolve(const LineRef& ref) const;
  std::string Plain(const RichText& t, TextLang lang, bool ruby = false) const {
    return decoder_.ToPlain(t, lang, ruby);
  }

  SaveData Save(int64_t timestamp_ms, const std::string& thumbnail_b64) const;
  void Load(const SaveData& data);

  // ---- state
  const StageState& stage() const { return stage_; }
  const std::optional<DialogueLine>& current_line() const {
    return current_line_;
  }
  const std::vector<ChoiceOption>& choices() const { return choices_; }
  const std::deque<LineRef>& backlog() const { return backlog_; }
  const WaitState& wait() const { return vm_->wait(); }
  std::string scene() const { return vm_->script_name(); }
  bool ended() const { return vm_->ended(); }
  bool skipping() const { return skip_mode_ != SkipMode::kOff; }
  bool will_auto_advance() const;
  SkipMode skip_mode() const { return skip_mode_; }
  void set_skip_mode(SkipMode m) { skip_mode_ = m; }
  bool skip_unread() const { return skip_unread_; }
  void set_skip_unread(bool v) { skip_unread_ = v; }
  int replay_mode() const { return replay_mode_; }
  int ero_mode() const { return ero_mode_; }
  int64_t now_ms() const { return now_ms_; }
  LscrVm& vm() { return *vm_; }
  ScenarioStore& store() { return store_; }
  TextDecoder& decoder() { return decoder_; }
  const TextDecoder& decoder() const { return decoder_; }
  SystemData& system() { return *system_; }
  const std::map<int, int>& unhandled_ops() const { return unhandled_ops_; }
  const std::set<std::string>& missing_assets() const {
    return missing_assets_;
  }
  const std::vector<std::string>& log_lines() const { return log_lines_; }

  // Asset name resolution (exposed for tests / galleries).
  std::string BackgroundName(int x, int y, int time) const;
  std::string EventCgName(char prefix, int x, int y) const;
  std::optional<EngineEvent> BgmEvent(int track, int fade_frames,
                                      int vol) const;

  // ---- VmHost
  std::shared_ptr<LscrProgram> LoadProgram(const std::string& name) override;
  CallOutcome Call(LscrVm& vm, int op, const FuncSpec* spec,
                   const std::vector<Value>& args,
                   const Value* resume) override;
  std::string TokenString(const std::string& script, int token) override;
  int64_t NowMs() const override { return now_ms_; }
  void Log(const std::string& msg) override;

 private:
  bool StartInternal(const std::string& scene_name);
  void AdvanceInternal();
  bool CanSkipCurrent() const;
  CallOutcome EffectWait(int frames);
  void SetStage(const StageState& next, const Transition* transition);
  template <typename F>
  void MutateStage(F f, const Transition* transition = nullptr) {
    StageState next = stage_;
    f(next);
    SetStage(next, transition);
  }
  template <typename F>
  void MutateLayer(int slot, F f) {
    MutateStage([&](StageState& s) {
      for (BmpLayer& l : s.layers) {
        if (l.slot == slot) f(l);
      }
    });
  }
  std::optional<VoiceRef> MakeVoiceRef(int scene_id, int line, int ch);
  std::string SeName(int id);
  Transition TransitionFor(int mode, int frames) const;
  void Picture(int op, const std::vector<Value>& args);
  CallOutcome ShowSprite(int op, const std::vector<Value>& args);
  CallOutcome LoadBmp(int op, const std::vector<Value>& args);
  std::string TextArg(const Value* v);
  void ResetGlobals();

  const Assets* assets_;
  SystemData* system_;
  ScenarioStore store_;
  TextDecoder decoder_;
  std::unique_ptr<LscrVm> vm_;
  int64_t now_ms_ = 0;
  StageState stage_;
  std::optional<DialogueLine> current_line_;
  std::vector<ChoiceOption> choices_;
  std::deque<LineRef> backlog_;
  SkipMode skip_mode_ = SkipMode::kOff;
  bool skip_unread_ = false;
  int replay_mode_ = 0;
  int ero_mode_ = 0;
  std::vector<EngineEvent> events_;
  int voice_scene_ = 0;
  int speaker_token_ = -1;
  std::optional<VoiceRef> pending_voice_;
  std::vector<int> pending_choice_tokens_;
  int64_t timer_base_ = 0;
  bool click_latch_ = false;
  AudioState audio_;
  int sprite_order_ = 0;
  std::map<int, int> unhandled_ops_;
  std::set<std::string> missing_assets_;
  std::vector<std::string> log_lines_;
};

}  // namespace wa2

#endif  // WA2PORT_CORE_ENGINE_H_
