// Copyright 2026 Google LLC

#include "wa2_core/engine.h"

#include <algorithm>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <utility>

#include "wa2_core/bytes.h"
#include "wa2_core/image.h"

namespace wa2 {
namespace stage {

const char* CharPrefix(int id) {
  switch (id) {
    case 0:
      return "har";
    case 1:
      return "kaz";
    case 2:
      return "set";
    case 3:
      return "koh";
    case 4:
      return "izu";
    case 5:
      return "mar";
    case 10:
      return "tak";
    case 11:
      return "ioo";
    case 12:
      return "chi";
    case 13:
      return "pap";
    case 14:
      return "mam";
    case 15:
      return "oto";
    case 16:
      return "you";
    case 17:
      return "tan";
    case 18:
      return "shi";
    case 19:
      return "tom";
    case 20:
      return "sat";
    case 21:
      return "hon";
    case 22:
      return "nak";
    case 23:
      return "say";
    case 24:
      return "aco";
    case 25:
      return "mih";
    case 26:
      return "mhh";
    case 27:
      return "ueh";
    case 28:
      return "yos";
    case 29:
      return "tan";
    case 30:
      return "ham";
    case 31:
      return "mat";
    case 32:
      return "kiz";
    case 33:
      return "suz";
    case 34:
      return "saw";
    case 35:
      return "miy";
    case 36:
      return "yan";
    case 37:
      return "mas";
    default:
      return nullptr;
  }
}

int64_t FramesToMs(int frames) {
  return static_cast<int64_t>(std::max(frames, 0) * (1000.0 / 60.0));
}

}  // namespace stage

namespace {

std::string Fmt(const char* fmt, ...) __attribute__((format(printf, 1, 2)));
std::string Fmt(const char* fmt, ...) {
  char buf[128];
  va_list ap;
  va_start(ap, fmt);
  std::vsnprintf(buf, sizeof(buf), fmt, ap);
  va_end(ap);
  return buf;
}

Transition Tr(TransitionKind kind, int64_t ms) {
  Transition t;
  t.kind = kind;
  t.duration_ms = ms;
  return t;
}

int IntArg(const std::vector<Value>& args, size_t i, int def = 0) {
  return i < args.size() ? ValueToInt(args[i]) : def;
}

int TextToken(const std::vector<Value>& args, size_t i) {
  return (i < args.size() && args[i].kind == Value::Kind::kText) ? args[i].i
                                                                 : -1;
}

std::string Trim(const std::string& s) {
  size_t b = s.find_first_not_of(" \t\r\n");
  size_t e = s.find_last_not_of(" \t\r\n");
  return b == std::string::npos ? std::string() : s.substr(b, e - b + 1);
}

std::string DropExt(const std::string& s) {
  size_t dot = s.find_last_of('.');
  return dot == std::string::npos ? s : s.substr(0, dot);
}

// ---------------------------------------------------------------- JSON codecs

Json ValueToJson(const Value& v) {
  Json j = Json::Object();
  switch (v.kind) {
    case Value::Kind::kInt:
      j.Set("k", Json::String("i"));
      j.Set("v", Json::Int(v.i));
      break;
    case Value::Kind::kFloat:
      j.Set("k", Json::String("f"));
      j.Set("b", Json::Int(FloatToBits(v.f)));  // bit-exact
      break;
    case Value::Kind::kText:
      j.Set("k", Json::String("t"));
      j.Set("v", Json::Int(v.i));
      break;
    case Value::Kind::kStr:
      j.Set("k", Json::String("s"));
      j.Set("s", Json::String(v.s));
      break;
    case Value::Kind::kGRef:
      j.Set("k", Json::String("g"));
      j.Set("v", Json::Int(v.i));
      break;
    case Value::Kind::kLArr:
      j.Set("k", Json::String("la"));
      j.Set("v", Json::Int(v.i));
      break;
    case Value::Kind::kLRef:
      j.Set("k", Json::String("lr"));
      j.Set("v", Json::Int(v.i));
      j.Set("e", Json::Int(v.elem));
      break;
  }
  return j;
}

bool ParseIntKey(const std::string& key, int* out) {
  if (key.empty()) return false;
  char* end = nullptr;
  long parsed = std::strtol(key.c_str(), &end, 10);
  if (end == key.c_str() || *end != '\0') return false;
  *out = static_cast<int>(parsed);
  return true;
}

Value ValueFromJson(const Json& j) {
  const std::string& k =
      j.Has("k") ? j.Get("k").AsString() : j.Get("type").AsString();
  int32_t v = static_cast<int32_t>(j.Get("v").AsInt());
  if (k == "f") {
    if (j.Has("b")) {
      return Value::Float(
          BitsToFloat(static_cast<uint32_t>(j.Get("b").AsInt())));
    }
    return Value::Float(static_cast<float>(j.Get("v").AsDouble()));
  }
  if (k == "t") {
    return Value::Text(static_cast<int32_t>(
        j.Has("v") ? j.Get("v").AsInt() : j.Get("token").AsInt()));
  }
  if (k == "s") return Value::Str(j.Get("s").AsString());
  if (k == "g") {
    return Value::GRef(static_cast<int32_t>(
        j.Has("v") ? j.Get("v").AsInt() : j.Get("index").AsInt()));
  }
  if (k == "la") {
    return Value::LArr(static_cast<int32_t>(
        j.Has("v") ? j.Get("v").AsInt() : j.Get("index").AsInt()));
  }
  if (k == "lr") {
    int32_t idx = static_cast<int32_t>(j.Has("v") ? j.Get("v").AsInt()
                                                  : j.Get("index").AsInt());
    int32_t elem = static_cast<int32_t>(j.Has("e") ? j.Get("e").AsInt()
                                                   : j.Get("elem").AsInt());
    return Value::LRef(idx, elem);
  }
  return Value::Int(v);
}

Json VmToJson(const VmSnapshot& s) {
  Json j = Json::Object();
  j.Set("script", Json::String(s.script));
  j.Set("pc", Json::Int(s.pc));
  Json cs = Json::Array();
  for (const auto& f : s.call_stack) {
    Json o = Json::Object();
    o.Set("script", Json::String(f.script));
    o.Set("returnPc", Json::Int(f.return_pc));
    cs.Push(std::move(o));
  }
  j.Set("callStack", std::move(cs));
  Json ss = Json::Array();
  for (int e : s.switch_stack) ss.Push(Json::Int(e));
  j.Set("switchStack", std::move(ss));
  Json g = Json::Array();
  for (const Value& v : s.globals) g.Push(ValueToJson(v));
  j.Set("globals", std::move(g));
  Json l = Json::Array();
  for (const auto& [arr, elems] : s.locals) {
    for (const auto& [el, v] : elems) {
      Json o = Json::Object();
      o.Set("a", Json::Int(arr));
      o.Set("e", Json::Int(el));
      o.Set("v", ValueToJson(v));
      l.Push(std::move(o));
    }
  }
  j.Set("locals", std::move(l));
  j.Set("ended", Json::Bool(s.ended));
  return j;
}

VmSnapshot VmFromJson(const Json& j) {
  VmSnapshot s;
  s.script = j.Get("script").AsString();
  s.pc = static_cast<int>(j.Get("pc").AsInt());
  for (const Json& f : j.Get("callStack").items()) {
    s.call_stack.push_back({f.Get("script").AsString(),
                            static_cast<int>(f.Get("returnPc").AsInt())});
  }
  for (const Json& e : j.Get("switchStack").items()) {
    if (e.is_object()) {
      s.switch_stack.push_back(static_cast<int>(e.Get("end").AsInt()));
    } else {
      s.switch_stack.push_back(static_cast<int>(e.AsInt()));
    }
  }
  for (const Json& v : j.Get("globals").items())
    s.globals.push_back(ValueFromJson(v));
  const Json& locals = j.Get("locals");
  if (locals.is_object()) {
    for (const auto& [arr_key, elems] : locals.fields()) {
      int arr = 0;
      if (!ParseIntKey(arr_key, &arr) || !elems.is_object()) continue;
      for (const auto& [el_key, val] : elems.fields()) {
        int elem = 0;
        if (ParseIntKey(el_key, &elem)) {
          s.locals[arr][elem] = ValueFromJson(val);
        }
      }
    }
  } else {
    for (const Json& o : locals.items()) {
      s.locals[static_cast<int>(o.Get("a").AsInt())]
              [static_cast<int>(o.Get("e").AsInt())] =
          ValueFromJson(o.Get("v"));
    }
  }
  if (j.Has("ended")) {
    s.ended = j.Get("ended").AsBool();
  } else if (j.Get("wait").is_object()) {
    const std::string& wt = j.Get("wait").Get("type").AsString();
    s.ended = (wt.size() >= 5 && wt.substr(wt.size() - 5) == "Ended");
  } else {
    s.ended = false;
  }
  return s;
}

Json StageToJson(const StageState& s) {
  Json j = Json::Object();
  j.Set("bg", Json::String(s.bg));
  j.Set("bgDir", Json::String(s.bg_dir));
  j.Set("spriteLut", Json::String(s.sprite_lut));
  j.Set("cg", Json::String(s.cg));
  Json sp = Json::Array();
  for (const auto& x : s.sprites) {
    Json o = Json::Object();
    o.Set("charId", Json::Int(x.char_id));
    o.Set("prefix", Json::String(x.prefix));
    o.Set("number", Json::Int(x.number));
    o.Set("position", Json::Int(x.position));
    o.Set("image", Json::String(x.image));
    o.Set("order", Json::Int(x.order));
    o.Set("scale", Json::Int(x.scale));
    o.Set("bright", Json::Int(x.bright));
    sp.Push(std::move(o));
  }
  j.Set("sprites", std::move(sp));
  Json ly = Json::Array();
  for (const auto& l : s.layers) {
    Json o = Json::Object();
    o.Set("slot", Json::Int(l.slot));
    o.Set("image", Json::String(l.image));
    o.Set("dir", Json::String(l.dir));
    o.Set("layer", Json::Int(l.layer));
    o.Set("visible", Json::Bool(l.visible));
    o.Set("alpha", Json::Int(l.alpha));
    o.Set("x", Json::Int(l.x));
    o.Set("y", Json::Int(l.y));
    o.Set("zoom", Json::Number(l.zoom));
    Json pr = Json::Array();
    for (const auto& [k, v] : l.params) {
      Json kv = Json::Array();
      kv.Push(Json::Int(k));
      kv.Push(Json::Int(v));
      pr.Push(std::move(kv));
    }
    o.Set("params", std::move(pr));
    ly.Push(std::move(o));
  }
  j.Set("layers", std::move(ly));
  j.Set("lut", Json::String(s.lut));
  j.Set("spriteEffectLut", Json::String(s.sprite_effect_lut));
  j.Set("chroma", Json::Int(s.chroma));
  j.Set("timeMode", Json::Int(s.time_mode));
  j.Set("weather", Json::Int(s.weather));
  j.Set("tint", Json::Int(s.tint));
  j.Set("shake", Json::Int(s.shake));
  j.Set("serial", Json::Int(s.serial));
  j.Set("windowVisible", Json::Bool(s.window_visible));
  j.Set("novelMode", Json::Bool(s.novel_mode));
  j.Set("flashSerial", Json::Int(s.flash_serial));
  if (s.calendar) {
    Json c = Json::Object();
    c.Set("year", Json::Int(s.calendar->year));
    c.Set("month", Json::Int(s.calendar->month));
    c.Set("day", Json::Int(s.calendar->day));
    j.Set("calendar", std::move(c));
  }
  return j;
}

StageState StageFromJson(const Json& j) {
  StageState s;
  s.bg = j.Get("bg").AsString();
  s.bg_dir = j.Get("bgDir").is_string() ? j.Get("bgDir").AsString() : "bak";
  s.sprite_lut = j.Get("spriteLut").AsString();
  s.cg = j.Get("cg").AsString();
  for (const Json& o : j.Get("sprites").items()) {
    SpriteState x;
    x.char_id = static_cast<int>(o.Get("charId").AsInt());
    x.prefix = o.Get("prefix").AsString();
    x.number = static_cast<int>(o.Get("number").AsInt());
    x.position = static_cast<int>(o.Get("position").AsInt());
    x.image = o.Get("image").AsString();
    x.order = static_cast<int>(o.Get("order").AsInt());
    x.scale = static_cast<int>(o.Get("scale").AsInt(256));
    x.bright = static_cast<int>(o.Get("bright").AsInt(128));
    s.sprites.push_back(std::move(x));
  }
  for (const Json& o : j.Get("layers").items()) {
    BmpLayer l;
    l.slot = static_cast<int>(o.Get("slot").AsInt());
    l.image = o.Get("image").AsString();
    l.dir = o.Get("dir").is_string() ? o.Get("dir").AsString() : "grp";
    l.layer = static_cast<int>(o.Get("layer").AsInt());
    l.visible = o.Get("visible").AsBool(true);
    l.alpha = static_cast<int>(o.Get("alpha").AsInt(255));
    l.x = static_cast<int>(o.Get("x").AsInt());
    l.y = static_cast<int>(o.Get("y").AsInt());
    l.zoom = static_cast<float>(o.Get("zoom").AsDouble(1.0));
    const Json& pr = o.Get("params");
    if (pr.is_object()) {
      for (const auto& [pk, pv] : pr.fields()) {
        int key = 0;
        if (ParseIntKey(pk, &key)) {
          l.params[key] = static_cast<int>(pv.AsInt());
        }
      }
    } else {
      for (const Json& kv : pr.items()) {
        l.params[static_cast<int>(kv[0].AsInt())] =
            static_cast<int>(kv[1].AsInt());
      }
    }
    s.layers.push_back(std::move(l));
  }
  s.lut = j.Get("lut").AsString();
  s.sprite_effect_lut = j.Get("spriteEffectLut").AsString();
  s.chroma = static_cast<int>(j.Get("chroma").AsInt());
  s.time_mode = static_cast<int>(j.Get("timeMode").AsInt());
  s.weather = static_cast<int>(j.Get("weather").AsInt(-1));
  s.tint = static_cast<int>(j.Get("tint").AsInt(stage::kNeutralTint));
  s.shake = static_cast<int>(j.Get("shake").AsInt());
  s.serial = static_cast<int>(j.Get("serial").AsInt());
  s.window_visible = j.Get("windowVisible").AsBool();
  s.novel_mode = j.Get("novelMode").AsBool();
  s.flash_serial = static_cast<int>(j.Get("flashSerial").AsInt());
  if (j.Get("calendar").is_object()) {
    const Json& c = j.Get("calendar");
    s.calendar = CalendarCard{static_cast<int>(c.Get("year").AsInt()),
                              static_cast<int>(c.Get("month").AsInt()),
                              static_cast<int>(c.Get("day").AsInt())};
  }
  return s;
}

Json LineToJson(const LineRef& r) {
  Json j = Json::Object();
  j.Set("scene", Json::String(r.scene));
  j.Set("token", Json::Int(r.token));
  j.Set("lineNo", Json::Int(r.line_no));
  j.Set("speakerToken", Json::Int(r.speaker_token));
  if (r.voice) {
    Json v = Json::Object();
    v.Set("file", Json::String(r.voice->file));
    v.Set("charId", Json::Int(r.voice->char_id));
    j.Set("voice", std::move(v));
  }
  return j;
}

LineRef LineFromJson(const Json& j) {
  LineRef r;
  r.scene = j.Get("scene").AsString();
  r.token = static_cast<int>(j.Get("token").AsInt(-1));
  r.line_no = static_cast<int>(j.Get("lineNo").AsInt(-1));
  r.speaker_token = static_cast<int>(j.Get("speakerToken").AsInt(-1));
  if (j.Get("voice").is_object()) {
    r.voice = VoiceRef{j.Get("voice").Get("file").AsString(),
                       static_cast<int>(j.Get("voice").Get("charId").AsInt())};
  }
  return r;
}

}  // namespace

int SpriteState::center_x() const {
  int off = (position >= 0 && position < 11) ? stage::kPositionX[position] : 0;
  return stage::kWidth / 2 + off;
}

bool SpriteState::operator==(const SpriteState& o) const {
  return char_id == o.char_id && image == o.image && position == o.position &&
         order == o.order && scale == o.scale && bright == o.bright;
}

bool BmpLayer::operator==(const BmpLayer& o) const {
  return slot == o.slot && image == o.image && dir == o.dir &&
         layer == o.layer && visible == o.visible && alpha == o.alpha &&
         x == o.x && y == o.y && zoom == o.zoom;
}

bool StageState::SamePicture(const StageState& o) const {
  return bg == o.bg && bg_dir == o.bg_dir && sprite_lut == o.sprite_lut &&
         cg == o.cg && sprites == o.sprites && layers == o.layers &&
         lut == o.lut && sprite_effect_lut == o.sprite_effect_lut;
}

const char* EventKindName(EngineEvent::Kind kind) {
  switch (kind) {
    case EngineEvent::Kind::kPlayBgm:
      return "playBgm";
    case EngineEvent::Kind::kStopBgm:
      return "stopBgm";
    case EngineEvent::Kind::kPlaySe:
      return "playSe";
    case EngineEvent::Kind::kStopSe:
      return "stopSe";
    case EngineEvent::Kind::kSeVolume:
      return "seVolume";
    case EngineEvent::Kind::kPlayVoice:
      return "playVoice";
    case EngineEvent::Kind::kStopVoice:
      return "stopVoice";
    case EngineEvent::Kind::kPlayMovie:
      return "playMovie";
    case EngineEvent::Kind::kSceneChanged:
      return "sceneChanged";
    case EngineEvent::Kind::kGameEnded:
      return "gameEnded";
  }
  return "?";
}

// ---------------------------------------------------------------- ReadTracker

bool ReadTracker::IsRead(const std::string& scene, int line) const {
  if (line < 0) return false;
  auto it = sets_.find(AsciiLower(scene));
  if (it == sets_.end()) return false;
  size_t byte = static_cast<size_t>(line) / 8;
  return byte < it->second.size() && (it->second[byte] >> (line % 8)) & 1;
}

void ReadTracker::MarkRead(const std::string& scene, int line) {
  if (line < 0 || line > (1 << 24)) return;
  auto& bits = sets_[AsciiLower(scene)];
  size_t byte = static_cast<size_t>(line) / 8;
  if (bits.size() <= byte) bits.resize(byte + 1, 0);
  bits[byte] |= static_cast<uint8_t>(1u << (line % 8));
}

int ReadTracker::ReadCount(const std::string& scene) const {
  auto it = sets_.find(AsciiLower(scene));
  if (it == sets_.end()) return 0;
  int n = 0;
  for (uint8_t b : it->second) n += __builtin_popcount(b);
  return n;
}

int ReadTracker::TotalRead() const {
  int n = 0;
  for (const auto& [k, v] : sets_) {
    for (uint8_t b : v) n += __builtin_popcount(b);
  }
  return n;
}

Json ReadTracker::Export() const {
  Json j = Json::Object();
  for (const auto& [k, v] : sets_) {
    j.Set(k, Json::String(Base64Encode(v.data(), v.size())));
  }
  return j;
}

void ReadTracker::Import(const Json& j) {
  sets_.clear();
  for (const auto& [k, v] : j.fields()) {
    std::vector<uint8_t> bits;
    if (Base64Decode(v.AsString(), &bits))
      sets_[AsciiLower(k)] = std::move(bits);
  }
}

// ---------------------------------------------------------------- SystemData

std::string SystemData::ToJson() const {
  Json j = Json::Object();
  Json g = Json::Array();
  for (int32_t v : gflags) g.Push(Json::Int(v));
  j.Set("gflags", std::move(g));
  j.Set("read", read.Export());
  Json cg = Json::Array();
  for (const auto& s : cg_flags) cg.Push(Json::String(s));
  j.Set("cgFlags", std::move(cg));
  Json bgm = Json::Array();
  for (int v : bgm_flags) bgm.Push(Json::Int(v));
  j.Set("bgmFlags", std::move(bgm));
  return j.Dump();
}

bool SystemData::LoadJson(const std::string& text, std::string* error) {
  Json j;
  if (!Json::Parse(text, &j, error)) return false;
  std::fill(gflags.begin(), gflags.end(), 0);
  const Json& g = j.Get("gflags");
  for (size_t i = 0; i < g.size() && i < gflags.size(); ++i) {
    gflags[i] = static_cast<int32_t>(g[i].AsInt());
  }
  read.Import(j.Get("read"));
  cg_flags.clear();
  for (const Json& s : j.Get("cgFlags").items()) cg_flags.insert(s.AsString());
  bgm_flags.clear();
  for (const Json& v : j.Get("bgmFlags").items()) {
    int id = static_cast<int>(v.AsInt());
    bgm_flags.insert(id);
    // Sync legacy bgmFlags into gflags[100 + id].
    if (id >= 1 && id <= 199) gflags[100 + id] = 1;
  }
  return true;
}

// ---------------------------------------------------------------- SaveData

std::string SaveData::ToJson() const {
  Json j = Json::Object();
  j.Set("version", Json::Int(version));
  j.Set("timestamp", Json::Int(timestamp));
  j.Set("scene", Json::String(scene));
  j.Set("previewJp", Json::String(preview_jp));
  j.Set("previewCn", Json::String(preview_cn));
  j.Set("vm", VmToJson(vm));
  j.Set("stage", StageToJson(stage));
  Json a = Json::Object();
  a.Set("bgmTrack", Json::Int(audio.bgm_track));
  a.Set("bgmVolume", Json::Int(audio.bgm_volume));
  Json loops = Json::Array();
  for (const auto& [ch, p] : audio.loops) {
    Json o = Json::Object();
    o.Set("ch", Json::Int(ch));
    o.Set("name", Json::String(p.first));
    o.Set("vol", Json::Int(p.second));
    loops.Push(std::move(o));
  }
  a.Set("loops", std::move(loops));
  j.Set("audio", std::move(a));
  if (message) j.Set("message", LineToJson(*message));
  j.Set("voiceScene", Json::Int(voice_scene));
  j.Set("speakerToken", Json::Int(speaker_token));
  Json pc = Json::Array();
  for (int t : pending_choices) pc.Push(Json::Int(t));
  j.Set("pendingChoices", std::move(pc));
  Json bl = Json::Array();
  for (const auto& r : backlog) bl.Push(LineToJson(r));
  j.Set("backlog", std::move(bl));
  if (!thumbnail.empty()) j.Set("thumbnail", Json::String(thumbnail));
  j.Set("replayMode", Json::Int(replay_mode));
  return j.Dump();
}

bool SaveData::FromJson(const std::string& text, SaveData* out,
                        std::string* error) {
  Json j;
  if (!Json::Parse(text, &j, error)) return false;
  if (!j.is_object() || !j.Get("vm").is_object()) {
    if (error) *error = "save: missing vm";
    return false;
  }
  SaveData d;
  d.version = static_cast<int>(j.Get("version").AsInt(1));
  d.timestamp = j.Get("timestamp").AsInt();
  d.scene = j.Get("scene").AsString();
  d.preview_jp = j.Get("previewJp").AsString();
  d.preview_cn = j.Get("previewCn").AsString();
  d.vm = VmFromJson(j.Get("vm"));
  d.stage = StageFromJson(j.Get("stage"));
  const Json& a = j.Get("audio");
  d.audio.bgm_track = static_cast<int>(a.Get("bgmTrack").AsInt());
  d.audio.bgm_volume = static_cast<int>(a.Get("bgmVolume").AsInt(255));
  const Json& loops = a.Get("loops");
  if (loops.is_object()) {
    for (const auto& [ch_key, pair_obj] : loops.fields()) {
      int ch = 0;
      if (ParseIntKey(ch_key, &ch) && pair_obj.is_object()) {
        d.audio.loops[ch] = {
            pair_obj.Get("first").AsString(),
            static_cast<int>(pair_obj.Get("second").AsInt(255))};
      }
    }
  } else {
    for (const Json& o : loops.items()) {
      d.audio.loops[static_cast<int>(o.Get("ch").AsInt())] = {
          o.Get("name").AsString(), static_cast<int>(o.Get("vol").AsInt(255))};
    }
  }
  if (j.Get("message").is_object()) d.message = LineFromJson(j.Get("message"));
  d.voice_scene = static_cast<int>(j.Get("voiceScene").AsInt());
  d.speaker_token = static_cast<int>(j.Get("speakerToken").AsInt(-1));
  for (const Json& t : j.Get("pendingChoices").items()) {
    d.pending_choices.push_back(static_cast<int>(t.AsInt()));
  }
  for (const Json& r : j.Get("backlog").items())
    d.backlog.push_back(LineFromJson(r));
  d.thumbnail = j.Get("thumbnail").AsString();
  d.replay_mode = static_cast<int>(j.Get("replayMode").AsInt());
  *out = std::move(d);
  return true;
}

// ---------------------------------------------------------------- scenario

TokenStream TokenStream::Split(const std::vector<uint8_t>& data) {
  TokenStream ts;
  size_t s = 0;
  for (size_t i = 0; i < data.size(); ++i) {
    if (data[i] == 0x2C) {  // commas never occur as SJIS trail bytes
      ts.tokens.emplace_back(reinterpret_cast<const char*>(data.data()) + s,
                             i - s);
      s = i + 1;
    }
  }
  ts.tokens.emplace_back(reinterpret_cast<const char*>(data.data()) + s,
                         data.size() - s);
  return ts;
}

RichText TokenStream::Rich(int i) const {
  if (i < 0 || static_cast<size_t>(i) >= tokens.size()) return RichText();
  return ParseScenarioText(tokens[i]);
}

ScenarioStore::ScenarioStore(const Assets* assets) : assets_(assets) {
  for (bool ic : {false, true}) {
    if (const KcapArchive* a = assets_->Kcap("script", ic)) jp_.push_back(a);
    if (const KcapArchive* a = assets_->Kcap("ck-gal", ic)) cn_.push_back(a);
  }
}

bool ScenarioStore::ReadFirst(const std::vector<const KcapArchive*>& list,
                              const std::string& name,
                              std::vector<uint8_t>* out) const {
  for (const KcapArchive* a : list) {
    if (const KcapEntry* e = a->Find(name)) return a->Read(*e, out);
  }
  return false;
}

bool ScenarioStore::ReadAny(const std::string& name,
                            std::vector<uint8_t>* out) const {
  return ReadFirst(jp_, name, out) || ReadFirst(cn_, name, out);
}

std::shared_ptr<Scene> ScenarioStore::GetScene(const std::string& name) {
  std::string key = AsciiLower(name);
  auto it = cache_.find(key);
  if (it != cache_.end()) return it->second;
  std::vector<uint8_t> bnr;
  if (name.empty() || !ReadAny(name + ".bnr", &bnr)) return nullptr;
  auto prog = LscrProgram::Parse(name, bnr.data(), bnr.size(), nullptr);
  if (!prog) return nullptr;
  auto sc = std::make_shared<Scene>();
  sc->name = name;
  sc->program = prog;
  std::vector<uint8_t> jp_txt, cn_txt;
  if (!ReadFirst(jp_, name + ".txt", &jp_txt))
    ReadFirst(cn_, name + ".txt", &jp_txt);
  sc->jp = TokenStream::Split(jp_txt);
  if (ReadFirst(cn_, name + ".txt", &cn_txt)) {
    sc->cn = TokenStream::Split(cn_txt);
    sc->has_cn = true;
  }
  cache_[key] = sc;
  return sc;
}

std::vector<std::string> ScenarioStore::SceneNames() const {
  std::set<std::string> names;
  std::vector<const KcapArchive*> all = jp_;
  all.insert(all.end(), cn_.begin(), cn_.end());
  for (const KcapArchive* a : all) {
    std::set<std::string> bnr;
    for (const KcapEntry* e : a->files()) {
      std::string lower = AsciiLower(e->name);
      if (lower.size() > 4 && lower.substr(lower.size() - 4) == ".bnr") {
        bnr.insert(e->name.substr(0, e->name.size() - 4));
      }
    }
    for (const KcapEntry* e : a->files()) {
      std::string lower = AsciiLower(e->name);
      if (lower.size() > 4 && lower.substr(lower.size() - 4) == ".txt") {
        std::string stem = e->name.substr(0, e->name.size() - 4);
        if (bnr.count(stem)) names.insert(stem);
      }
    }
  }
  std::vector<std::string> out(names.begin(), names.end());
  std::stable_sort(out.begin(), out.end(),
                   [](const std::string& a, const std::string& b) {
                     bool da = !a.empty() && a[0] >= '0' && a[0] <= '9';
                     bool db = !b.empty() && b[0] >= '0' && b[0] <= '9';
                     if (da != db) return da;
                     return a < b;
                   });
  return out;
}

const std::map<int, FuncSpec>& ScenarioStore::functions() {
  if (!functions_loaded_) {
    functions_loaded_ = true;
    for (const char* f : {"LFScriptFunc.fnc", "LFScriptFuncEx.fnc"}) {
      std::vector<uint8_t> data;
      if (ReadAny(f, &data)) {
        for (auto& spec : ParseFunctionTable(data.data(), data.size())) {
          functions_[spec.id] = spec;
        }
      }
    }
  }
  return functions_;
}

const std::vector<GlobalVar>& ScenarioStore::global_vars() {
  if (!globals_loaded_) {
    globals_loaded_ = true;
    std::vector<uint8_t> data;
    if (ReadAny("Global.vrb", &data)) {
      std::string text(data.begin(), data.end());
      size_t pos = 0;
      while (pos <= text.size()) {
        size_t eol = text.find('\n', pos);
        if (eol == std::string::npos) eol = text.size();
        std::string line = Trim(text.substr(pos, eol - pos));
        pos = eol + 1;
        std::vector<std::string> f;
        size_t s = 0;
        for (size_t i = 0; i <= line.size(); ++i) {
          if (i == line.size() || line[i] == ',') {
            f.push_back(line.substr(s, i - s));
            s = i + 1;
          }
        }
        if (f.size() < 3) continue;
        GlobalVar g;
        g.type = std::atoi(f[0].c_str());
        g.name = f[1];
        g.init = std::atoi(Trim(f[2]).c_str());
        globals_.push_back(std::move(g));
      }
    }
  }
  return globals_;
}

// ---------------------------------------------------------------- Engine

Engine::Engine(const Assets* assets, SystemData* system)
    : assets_(assets), system_(system), store_(assets) {
  vm_ = std::make_unique<LscrVm>(this, store_.functions());
  ResetGlobals();
}

Engine::~Engine() = default;

void Engine::ResetGlobals() {
  const auto& gv = store_.global_vars();
  for (size_t i = 0; i < gv.size() && i < vm_->globals().size(); ++i) {
    vm_->globals()[i] = Value::Int(gv[i].init);
  }
}

bool Engine::Start(const std::string& scene_name) {
  replay_mode_ = 0;
  ero_mode_ = 0;
  return StartInternal(scene_name);
}

bool Engine::StartReplay(int slot, const std::string& fallback_script) {
  if (slot < 1 || slot > 24) return false;
  replay_mode_ = slot;
  ero_mode_ = 0;
  std::string target =
      LoadProgram("9999")
          ? "9999"
          : (fallback_script.empty() ? "9999" : fallback_script);
  return StartInternal(target);
}

bool Engine::StartInternal(const std::string& scene_name) {
  stage_ = StageState();
  current_line_.reset();
  choices_.clear();
  backlog_.clear();
  speaker_token_ = -1;
  pending_voice_.reset();
  pending_choice_tokens_.clear();
  audio_ = AudioState();
  ResetGlobals();
  vm_->locals().clear();
  bool ok = vm_->Start(scene_name);
  if (ok) {
    EngineEvent e;
    e.kind = EngineEvent::Kind::kSceneChanged;
    e.name = scene_name;
    events_.push_back(std::move(e));
  }
  return ok;
}

const WaitState& Engine::Update(int64_t delta_ms) {
  now_ms_ += std::max<int64_t>(delta_ms, 0);
  const WaitState& w = vm_->wait();
  switch (w.kind) {
    case WaitState::Kind::kFrame:
      vm_->Resume();
      click_latch_ = false;  // GetClick() sees a click for exactly one frame
      break;
    case WaitState::Kind::kUntil:
      if (now_ms_ >= w.until_ms || (skipping() && w.skippable)) vm_->Resume();
      break;
    case WaitState::Kind::kClick:
      if (skipping() && CanSkipCurrent()) AdvanceInternal();
      break;
    default:
      break;
  }
  if (!vm_->wait().active()) {
    std::string before = scene();
    vm_->Run();
    if (scene() != before) {
      EngineEvent e;
      e.kind = EngineEvent::Kind::kSceneChanged;
      e.name = scene();
      events_.push_back(std::move(e));
    }
    if (vm_->ended()) {
      EngineEvent e;
      e.kind = EngineEvent::Kind::kGameEnded;
      events_.push_back(std::move(e));
    }
  }
  return vm_->wait();
}

void Engine::Advance() {
  click_latch_ = true;
  const WaitState& w = vm_->wait();
  if (w.kind == WaitState::Kind::kClick) {
    AdvanceInternal();
  } else if (w.kind == WaitState::Kind::kUntil && w.skippable) {
    vm_->Resume();
  }
}

void Engine::AdvanceInternal() {
  if (current_line_) {
    system_->read.MarkRead(current_line_->ref.scene,
                           current_line_->ref.line_no);
  }
  vm_->Resume();
}

bool Engine::CanSkipCurrent() const {
  if (!current_line_) return true;
  return skip_mode_ == SkipMode::kAll || skip_unread_ || replay_mode_ != 0 ||
         system_->read.IsRead(current_line_->ref.scene,
                              current_line_->ref.line_no);
}

bool Engine::will_auto_advance() const {
  return vm_->wait().kind == WaitState::Kind::kClick && skipping() &&
         CanSkipCurrent();
}

void Engine::Choose(int index) {
  if (vm_->wait().kind != WaitState::Kind::kChoice) return;
  if (index < 0 ||
      static_cast<size_t>(index) >= std::max<size_t>(choices_.size(), 1)) {
    return;
  }
  choices_.clear();
  vm_->Resume(Value::Int(index));
}

void Engine::MovieFinished() {
  if (vm_->wait().kind == WaitState::Kind::kMovie) vm_->Resume();
}

std::vector<EngineEvent> Engine::DrainEvents() {
  std::vector<EngineEvent> out;
  out.swap(events_);
  return out;
}

DialogueLine Engine::Resolve(const LineRef& ref) const {
  DialogueLine d;
  d.ref = ref;
  auto sc = const_cast<ScenarioStore&>(store_).GetScene(ref.scene);
  if (sc) {
    d.jp = sc->jp.Rich(ref.token);
    if (sc->has_cn) {
      d.cn = sc->cn.Rich(ref.token);
      d.has_cn = true;
    }
    if (ref.speaker_token >= 0) {
      d.speaker_jp = sc->jp.Rich(ref.speaker_token);
      if (sc->has_cn) d.speaker_cn = sc->cn.Rich(ref.speaker_token);
    }
  }
  d.read = replay_mode_ != 0 || system_->read.IsRead(ref.scene, ref.line_no);
  return d;
}

SaveData Engine::Save(int64_t timestamp_ms,
                      const std::string& thumbnail) const {
  SaveData d;
  d.timestamp = timestamp_ms;
  d.scene = scene();
  if (current_line_) {
    d.preview_jp = Plain(current_line_->jp, TextLang::kJp);
    d.preview_cn = Plain(current_line_->cn, TextLang::kCn);
  }
  d.vm = vm_->Snapshot();
  d.stage = stage_;
  d.audio = audio_;
  if (current_line_) d.message = current_line_->ref;
  d.voice_scene = voice_scene_;
  d.speaker_token = speaker_token_;
  d.pending_choices = pending_choice_tokens_;
  size_t start =
      backlog_.size() > kBacklogSave ? backlog_.size() - kBacklogSave : 0;
  d.backlog.assign(backlog_.begin() + static_cast<long>(start), backlog_.end());
  d.thumbnail = thumbnail;
  d.replay_mode = replay_mode_;
  return d;
}

void Engine::Load(const SaveData& data) {
  vm_->Restore(data.vm);
  stage_ = data.stage;
  stage_.transition = Tr(TransitionKind::kFade, 300);
  stage_.serial = data.stage.serial + 1;
  audio_ = data.audio;
  voice_scene_ = data.voice_scene;
  speaker_token_ = data.speaker_token;
  pending_choice_tokens_ = data.pending_choices;
  pending_voice_.reset();
  replay_mode_ = data.replay_mode;
  if (data.message) {
    current_line_ = Resolve(*data.message);
  } else {
    current_line_.reset();
  }
  choices_.clear();
  backlog_.assign(data.backlog.begin(), data.backlog.end());
  EngineEvent sc;
  sc.kind = EngineEvent::Kind::kSceneChanged;
  sc.name = scene();
  events_.push_back(sc);
  EngineEvent sv;
  sv.kind = EngineEvent::Kind::kStopVoice;
  events_.push_back(sv);
  std::optional<EngineEvent> bgm;
  if (audio_.bgm_track > 0)
    bgm = BgmEvent(audio_.bgm_track, 0, audio_.bgm_volume);
  if (bgm) {
    events_.push_back(*bgm);
  } else {
    EngineEvent st;
    st.kind = EngineEvent::Kind::kStopBgm;
    events_.push_back(st);
  }
  for (int ch = 0; ch < 4; ++ch) {
    EngineEvent st;
    st.kind = EngineEvent::Kind::kStopSe;
    st.channel = ch;
    events_.push_back(st);
  }
  for (const auto& [ch, p] : audio_.loops) {
    EngineEvent e;
    e.kind = EngineEvent::Kind::kPlaySe;
    e.channel = ch;
    e.name = p.first;
    e.loop = true;
    e.volume = p.second;
    events_.push_back(e);
  }
}

std::shared_ptr<LscrProgram> Engine::LoadProgram(const std::string& name) {
  auto sc = store_.GetScene(name);
  return sc ? sc->program : nullptr;
}

std::string Engine::TokenString(const std::string& script, int token) {
  auto sc = store_.GetScene(script);
  if (!sc) return std::string();
  return decoder_.ToPlain(sc->jp.Rich(token), TextLang::kJp);
}

void Engine::Log(const std::string& msg) {
  if (log_lines_.size() < 2000)
    log_lines_.push_back("[" + scene() + "] " + msg);
}

std::string Engine::TextArg(const Value* v) {
  if (v == nullptr) return std::string();
  switch (v->kind) {
    case Value::Kind::kText:
      return TokenString(scene(), v->i);
    case Value::Kind::kStr:
      return v->s;
    case Value::Kind::kInt:
      return std::to_string(v->i);
    default:
      return std::string();
  }
}

CallOutcome Engine::EffectWait(int frames) {
  int64_t ms = stage::FramesToMs(frames);
  if (ms <= 0 || skipping()) return CallOutcome::Ret();
  return CallOutcome::Block(WaitState::Until(now_ms_ + ms));
}

void Engine::SetStage(const StageState& next, const Transition* transition) {
  int serial = stage_.serial;
  stage_ = next;
  if (transition != nullptr) {
    stage_.transition = *transition;
    stage_.serial = serial + 1;
  }
}

std::optional<VoiceRef> Engine::MakeVoiceRef(int scene_id, int line, int ch) {
  std::string name = Fmt("%04d_%04d_%02d.OGG", scene_id, line, ch);
  if (!assets_->Audio("VOICE", name)) {
    missing_assets_.insert("voice/" + name);
    return std::nullopt;
  }
  return VoiceRef{name, ch};
}

std::string Engine::SeName(int id) {
  for (const char* ext : {"WAV", "OGG"}) {
    std::string n = Fmt("SE_%04d.%s", id, ext);
    if (assets_->Audio("SE", n)) return n;
  }
  missing_assets_.insert(Fmt("se/SE_%04d", id));
  return std::string();
}

std::optional<EngineEvent> Engine::BgmEvent(int track, int fade_frames,
                                            int vol) const {
  std::string a = Fmt("BGM_%03d_A.OGG", track);
  std::string b = Fmt("BGM_%03d_B.OGG", track);
  std::string single = Fmt("BGM_%03d.OGG", track);
  EngineEvent e;
  e.kind = EngineEvent::Kind::kPlayBgm;
  e.track = track;
  e.fade_ms = stage::FramesToMs(fade_frames);
  e.volume = vol;
  if (assets_->Audio("BGM", b)) {
    e.intro = assets_->Audio("BGM", a) ? a : std::string();
    e.name = b;
    return e;
  }
  if (assets_->Audio("BGM", single)) {
    e.name = single;
    return e;
  }
  return std::nullopt;
}

std::string Engine::BackgroundName(int x, int y, int time) const {
  int t0 = std::clamp(time, 0, 9);
  std::vector<int> order;
  for (int t = t0; t >= 0; --t) order.push_back(t);
  for (int t = t0 + 1; t <= 9; ++t) order.push_back(t);
  for (int t : order) {
    std::string n = Fmt("B%04d%d%d.tga", x, y, t);
    if (assets_->Exists("bak", n)) return n;
  }
  std::string fallback = Fmt("B%04d00.tga", x);
  return assets_->Exists("bak", fallback) ? fallback : std::string();
}

std::string Engine::EventCgName(char prefix, int x, int y) const {
  for (const std::string& c :
       {Fmt("%c%05d%d.tga", prefix, x, y), Fmt("%c%05d0.tga", prefix, x),
        Fmt("%c%06d.tga", prefix, x)}) {
    if (assets_->Exists("grp", c)) return c;
  }
  return std::string();
}

Transition Engine::TransitionFor(int mode, int frames) const {
  int64_t ms = stage::FramesToMs(frames);
  if (ms <= 0 || skipping() || mode == -1) return Tr(TransitionKind::kCut, 0);
  if (mode >= 128) {
    std::string mask = Fmt("f0%03d.bmp", mode & 0x7F);
    if (assets_->Exists("grp", mask)) {
      Transition t = Tr(TransitionKind::kMask, ms);
      t.mask = mask;
      t.reverse = (mode & 0x100) != 0;
      t.flip_x = (mode & 0x800) != 0;
      t.flip_y = (mode & 0x1000) != 0;
      return t;
    }
    return Tr(TransitionKind::kFade, ms);
  }
  if (mode == 1 || (mode >= 11 && mode <= 19))
    return Tr(TransitionKind::kFade, ms);
  return Tr(TransitionKind::kCut, 0);
}

void Engine::Picture(int op, const std::vector<Value>& args) {
  int mode = IntArg(args, 0);
  int x = IntArg(args, 1);
  int y = IntArg(args, 2);
  int frames = IntArg(args, 3);
  Transition tr = TransitionFor(mode, frames);
  if (op == 146 || op == 225 || op == 147 || op == 226) {
    bool keep_chars = op == 147 || op == 226;
    if (x < 0) {
      MutateStage([](StageState&) {}, &tr);
      return;
    }
    std::string name = BackgroundName(x, y, stage_.time_mode);
    if (name.empty())
      missing_assets_.insert(Fmt("bak/B%04d%d%d", x, y, stage_.time_mode));
    std::string amp;
    if (!name.empty() && assets_->Exists("grp", DropExt(name) + ".amp")) {
      amp = DropExt(name) + ".amp";
    } else if (const char* def = AmpLut::TimeModeDefault(stage_.time_mode)) {
      if (assets_->Exists("grp", def)) amp = def;
    }
    MutateStage(
        [&](StageState& s) {
          s.bg = name;
          s.bg_dir = "bak";
          s.sprite_lut = amp;
          s.cg.clear();
          if (!keep_chars) s.sprites.clear();
          s.layers.clear();
        },
        &tr);
    return;
  }
  char prefix = (op == 149 || op == 228) ? 'h' : 'v';
  std::string name = x > 0 ? EventCgName(prefix, x, y) : std::string();
  if (x > 0 && name.empty())
    missing_assets_.insert(Fmt("grp/%c%05d%d", prefix, x, y));
  // Displaying a CG marks it seen for the gallery (WA2.exe 0x416929).
  if (!name.empty()) system_->cg_flags.insert(AsciiLower(DropExt(name)));
  MutateStage(
      [&](StageState& s) {
        s.cg = name;
        s.sprites.clear();
      },
      &tr);
}

CallOutcome Engine::ShowSprite(int op, const std::vector<Value>& args) {
  int ch = IntArg(args, 0);
  int number = IntArg(args, 1);
  int pos = IntArg(args, 2);
  bool is_c = op != 155;
  int fade = is_c ? IntArg(args, 5, 15) : 15;
  int scale = IntArg(args, is_c ? 6 : 4, 256);
  int bright = IntArg(args, is_c ? 7 : 5, 128);
  const char* prefix = stage::CharPrefix(ch);
  Transition tr = (skipping() || fade <= 0)
                      ? Tr(TransitionKind::kCut, 0)
                      : Tr(TransitionKind::kFade, stage::FramesToMs(fade));
  if (prefix == nullptr || number == 4000) {  // 4000 = hide sentinel
    MutateStage(
        [&](StageState& s) {
          s.sprites.erase(std::remove_if(s.sprites.begin(), s.sprites.end(),
                                         [&](const SpriteState& x) {
                                           return x.char_id == ch;
                                         }),
                          s.sprites.end());
        },
        &tr);
    return CallOutcome::Ret();
  }
  std::string image = Fmt("%s%06d.tga", prefix, number);
  if (!assets_->Exists("char", image)) missing_assets_.insert("char/" + image);
  int order = 0;
  for (const auto& s : stage_.sprites) {
    if (s.char_id == ch) order = s.order;
  }
  if (order == 0) order = ++sprite_order_;
  SpriteState sp;
  sp.char_id = ch;
  sp.prefix = prefix;
  sp.number = number;
  sp.position = pos;
  sp.image = image;
  sp.order = order;
  sp.scale = scale;
  sp.bright = bright;
  MutateStage(
      [&](StageState& s) {
        s.sprites.erase(std::remove_if(s.sprites.begin(), s.sprites.end(),
                                       [&](const SpriteState& x) {
                                         return x.char_id == ch;
                                       }),
                        s.sprites.end());
        s.sprites.push_back(sp);
        std::stable_sort(s.sprites.begin(), s.sprites.end(),
                         [](const SpriteState& a, const SpriteState& b) {
                           return a.order < b.order;
                         });
        if (s.sprites.size() > 8) s.sprites.resize(8);
      },
      &tr);
  return CallOutcome::Ret();
}

CallOutcome Engine::LoadBmp(int op, const std::vector<Value>& args) {
  int slot = IntArg(args, 0);
  std::string name = Trim(TextArg(args.size() > 1 ? &args[1] : nullptr));
  int layer_no = IntArg(args, 2);
  size_t dir_idx = op == 177 ? 5 : 6;
  std::string dir =
      Trim(TextArg(args.size() > dir_idx ? &args[dir_idx] : nullptr));
  if (dir.empty()) dir = "grp";
  if (name.empty()) return CallOutcome::Ret();
  if (!assets_->Exists(dir, name)) missing_assets_.insert(dir + "/" + name);
  Transition tr = Tr(TransitionKind::kFade, 300);
  MutateStage(
      [&](StageState& s) {
        s.layers.erase(
            std::remove_if(s.layers.begin(), s.layers.end(),
                           [&](const BmpLayer& l) { return l.slot == slot; }),
            s.layers.end());
        BmpLayer l;
        l.slot = slot;
        l.image = name;
        l.dir = dir;
        l.layer = layer_no;
        s.layers.push_back(std::move(l));
      },
      &tr);
  return CallOutcome::Ret();
}

CallOutcome Engine::Call(LscrVm& vm, int op, const FuncSpec* spec,
                         const std::vector<Value>& args, const Value* resume) {
  using R = CallOutcome;
  switch (op) {
    // ---- messages
    case 130:
    case 131:
    case 133: {  // SetMessage / SetMessageE / SetMessage2
      LineRef ref;
      ref.scene = scene();
      ref.token = TextToken(args, 0);
      ref.line_no = IntArg(args, 1, -1);
      ref.speaker_token = speaker_token_;
      ref.voice = pending_voice_;
      if (pending_voice_) {
        EngineEvent e;
        e.kind = EngineEvent::Kind::kPlayVoice;
        e.name = pending_voice_->file;
        e.char_id = pending_voice_->char_id;
        events_.push_back(std::move(e));
      }
      pending_voice_.reset();
      current_line_ = Resolve(ref);
      // A restored save re-executes the statement: never duplicate the tail.
      if (backlog_.empty() || !backlog_.back().SameLine(ref))
        backlog_.push_back(ref);
      while (backlog_.size() > kBacklogMax) backlog_.pop_front();
      MutateStage([](StageState& s) { s.window_visible = true; });
      return R::Ret();
    }
    case 132:
    case 134:  // EndMessage / WaitMessage2
      if (resume != nullptr) return R::Ret();
      return R::Block(WaitState::Of(WaitState::Kind::kClick));
    case 135:
    case 136:
      return R::Ret();  // K / SetDemoMode
    case 210:
    case 211:
    case 212:
    case 213:
      return R::Ret();  // camera effects
    case 233:
    case 234:
      return R::Ret();  // NB / NBR
    case 144:
    case 223:
    case 145:
    case 224:  // WN / WN2 speaker name token
      speaker_token_ = TextToken(args, 0);
      return R::Ret();
    case 142:
      return R::Ret();  // W
    case 143:           // WR: window reset/hide
      current_line_.reset();
      speaker_token_ = -1;
      MutateStage([](StageState& s) { s.window_visible = false; });
      return R::Ret();
    case 220:
      MutateStage([&](StageState& s) { s.novel_mode = IntArg(args, 0) != 0; });
      return R::Ret();

    // ---- voice
    case 137: {  // VI(?, scene)
      int sc = IntArg(args, 1);
      if (sc > 0) voice_scene_ = sc;
      return R::Ret();
    }
    case 138:  // VV(char, 256, 0, 0, line)
      pending_voice_ =
          MakeVoiceRef(voice_scene_, IntArg(args, 4), IntArg(args, 0));
      return R::Ret();
    case 139: {  // VX(char, line, scene=-1, ...)
      int sc = IntArg(args, 2);
      pending_voice_ = MakeVoiceRef(sc > 0 ? sc : voice_scene_, IntArg(args, 1),
                                    IntArg(args, 0));
      return R::Ret();
    }
    case 235:
      return R::Ret();  // VXV
    case 140:
    case 141:
    case 215:
      if (op == 141) {
        EngineEvent e;
        e.kind = EngineEvent::Kind::kStopVoice;
        events_.push_back(std::move(e));
      }
      return R::Ret();

    // ---- pictures
    case 146:
    case 147:
    case 148:
    case 149:
    case 225:
    case 226:
    case 227:
    case 228: {
      if (resume != nullptr) return R::Ret();
      Picture(op, args);
      bool wait = IntArg(args, 0) != -1 &&
                  (op < 225 || op > 228 || IntArg(args, 10, 1) != 0);
      return wait ? EffectWait(IntArg(args, 3, 30)) : R::Ret();
    }
    case 150:
    case 231: {  // SetShake / SetShake2
      if (resume != nullptr) {
        MutateStage([](StageState& s) { s.shake = 0; });
        return R::Ret();
      }
      int amp = IntArg(args, 1);
      if (amp == 0) amp = IntArg(args, 0) != 0 ? IntArg(args, 0) : 8;
      int frames = IntArg(args, 2);
      bool wait = op == 150 || IntArg(args, 5, 1) != 0;
      MutateStage([&](StageState& s) { s.shake = amp; });
      if (frames <= 0 || !wait) return R::Ret();
      CallOutcome out = EffectWait(frames);
      if (!out.block) MutateStage([](StageState& s) { s.shake = 0; });
      return out;
    }
    case 151:
    case 214:
      MutateStage([](StageState& s) { s.shake = 0; });
      return R::Ret();
    case 153: {  // FB(time, r, g, b)
      int t = IntArg(args, 0);
      int r = std::clamp(IntArg(args, 1, 128), 0, 255);
      int g = std::clamp(IntArg(args, 2, 128), 0, 255);
      int b = std::clamp(IntArg(args, 3, 128), 0, 255);
      if (resume != nullptr) return R::Ret();
      int64_t ms = (skipping() || t <= 0) ? 0 : stage::FramesToMs(t);
      MutateStage([&](StageState& s) {
        s.tint = (r << 16) | (g << 8) | b;
        s.tint_fade_ms = ms;
      });
      return EffectWait(t);
    }
    case 152: {  // F(t1, t2, r, g, b)
      if (skipping() || resume != nullptr) return R::Ret();
      int r = std::clamp(IntArg(args, 2, 128), 0, 255);
      int g = std::clamp(IntArg(args, 3, 128), 0, 255);
      int b = std::clamp(IntArg(args, 4, 128), 0, 255);
      MutateStage([&](StageState& s) {
        s.flash_serial += 1;
        s.flash_color = (r << 16) | (g << 8) | b;
        s.flash_in_ms = stage::FramesToMs(IntArg(args, 0));
        s.flash_out_ms = stage::FramesToMs(IntArg(args, 1));
      });
      return EffectWait(IntArg(args, 0) + IntArg(args, 1));
    }
    case 154:
    case 216:  // C / CS: blocking crossfade (fade = arg5, default 15)
      if (resume != nullptr) return R::Ret();
      ShowSprite(op, args);
      return EffectWait(IntArg(args, 5, 15));
    case 155:  // CW: asynchronous
      return ShowSprite(op, args);
    case 156:
    case 157:
    case 218: {  // CR blocking / CRW asynchronous
      if (resume != nullptr) return R::Ret();
      int ch = IntArg(args, 0);
      int fade = op == 156 ? IntArg(args, 2, 15) : 15;
      Transition tr = (skipping() || fade <= 0)
                          ? Tr(TransitionKind::kCut, 0)
                          : Tr(TransitionKind::kFade, stage::FramesToMs(fade));
      MutateStage(
          [&](StageState& s) {
            s.sprites.erase(std::remove_if(s.sprites.begin(), s.sprites.end(),
                                           [&](const SpriteState& x) {
                                             return x.char_id == ch;
                                           }),
                            s.sprites.end());
          },
          &tr);
      return op == 156 ? EffectWait(fade) : R::Ret();
    }
    case 217:
      return R::Ret();  // CM
    case 170:
      MutateStage([&](StageState& s) { s.time_mode = IntArg(args, 0); });
      return R::Ret();
    case 171:
      MutateStage([&](StageState& s) { s.chroma = IntArg(args, 0); });
      return R::Ret();
    case 172: {  // SetEffctMode(lutName, which)
      std::string name = Trim(TextArg(args.empty() ? nullptr : &args[0]));
      if (!name.empty() && !assets_->Exists("grp", name))
        missing_assets_.insert("grp/" + name);
      int which = IntArg(args, 1);
      MutateStage([&](StageState& s) {
        if (which == 1) {
          s.lut = name;
        } else if (which == 2) {
          s.sprite_effect_lut = name;
        } else {
          s.lut = name;
          s.sprite_effect_lut = name;
        }
      });
      return R::Ret();
    }
    case 173:
    case 229:
      MutateStage([&](StageState& s) { s.weather = IntArg(args, 0); });
      return R::Ret();
    case 174:
    case 230:
      return R::Ret();
    case 175:
      MutateStage([](StageState& s) { s.weather = -1; });
      return R::Ret();
    case 176:
    case 177:
      return LoadBmp(op, args);
    case 180: {
      int slot = IntArg(args, 0);
      MutateStage([&](StageState& s) {
        s.layers.erase(
            std::remove_if(s.layers.begin(), s.layers.end(),
                           [&](const BmpLayer& l) { return l.slot == slot; }),
            s.layers.end());
      });
      return R::Ret();
    }
    case 183:
      MutateLayer(IntArg(args, 0),
                  [&](BmpLayer& l) { l.visible = IntArg(args, 1) != 0; });
      return R::Ret();
    case 184:
      MutateLayer(IntArg(args, 0),
                  [&](BmpLayer& l) { l.layer = IntArg(args, 1); });
      return R::Ret();
    case 185: {  // SetBmpParam(slot, param, value, ?)
      int p = IntArg(args, 1), v = IntArg(args, 2);
      MutateLayer(IntArg(args, 0), [&](BmpLayer& l) {
        if (p == 1) l.alpha = std::clamp(v, 0, 255);
        l.params[p] = v;
      });
      return R::Ret();
    }
    case 187:
      MutateLayer(IntArg(args, 0), [&](BmpLayer& l) {
        l.alpha = std::clamp(IntArg(args, 1), 0, 255);
      });
      return R::Ret();
    case 188:
    case 189:
      MutateLayer(IntArg(args, 0), [&](BmpLayer& l) {
        l.x = IntArg(args, 1);
        l.y = IntArg(args, 2);
      });
      return R::Ret();
    case 190:
    case 191: {
      double z = args.empty() ? 100.0 : ValueToNum(args.back());
      float zoom = std::clamp(static_cast<float>(z / 100.0), 0.01f, 100.f);
      MutateLayer(IntArg(args, 0), [&](BmpLayer& l) { l.zoom = zoom; });
      return R::Ret();
    }
    case 178:
    case 179:
    case 181:
    case 182:
    case 186:
    case 192:
      return R::Ret();
    case 203:
      MutateStage([&](StageState& s) {
        s.calendar =
            CalendarCard{IntArg(args, 0), IntArg(args, 1), IntArg(args, 2)};
      });
      return R::Ret();

    // ---- audio
    case 158:
    case 232: {  // M(track, fade, loop, vol): sets gflags[100+track]
      int track = IntArg(args, 0);
      int fade = IntArg(args, 1);
      int vol = IntArg(args, 3, 255);
      if (track <= 0) {
        audio_.bgm_track = 0;
        EngineEvent e;
        e.kind = EngineEvent::Kind::kStopBgm;
        e.fade_ms = stage::FramesToMs(fade);
        events_.push_back(std::move(e));
      } else {
        if (track >= 1 && track <= 199) system_->SetGflag(100 + track, 1);
        system_->bgm_flags.insert(track);
        audio_.bgm_track = track;
        audio_.bgm_volume = vol;
        if (auto e = BgmEvent(track, fade, vol)) {
          events_.push_back(*e);
        } else {
          missing_assets_.insert(Fmt("bgm/BGM_%03d.OGG", track));
        }
      }
      return R::Ret();
    }
    case 159: {
      audio_.bgm_track = 0;
      EngineEvent e;
      e.kind = EngineEvent::Kind::kStopBgm;
      e.fade_ms = stage::FramesToMs(IntArg(args, 0));
      events_.push_back(std::move(e));
      return R::Ret();
    }
    case 160:
    case 161:
    case 162:
    case 163:
      return R::Ret();
    case 164: {  // SE(id, vol)
      std::string n = SeName(IntArg(args, 0));
      if (!n.empty()) {
        EngineEvent e;
        e.kind = EngineEvent::Kind::kPlaySe;
        e.channel = kSeOneshotChannel;
        e.name = n;
        e.volume = IntArg(args, 1, 255);
        events_.push_back(std::move(e));
      }
      return R::Ret();
    }
    case 165: {  // SEP(ch, id, fade, loop, vol, ?)
      int ch = IntArg(args, 0);
      bool loop = IntArg(args, 3) != 0;
      int vol = IntArg(args, 4, 255);
      std::string n = SeName(IntArg(args, 1));
      if (!n.empty()) {
        EngineEvent e;
        e.kind = EngineEvent::Kind::kPlaySe;
        e.channel = ch;
        e.name = n;
        e.loop = loop;
        e.volume = vol;
        e.fade_ms = stage::FramesToMs(IntArg(args, 2));
        events_.push_back(std::move(e));
        if (loop) {
          audio_.loops[ch] = {n, vol};
        } else {
          audio_.loops.erase(ch);
        }
      }
      return R::Ret();
    }
    case 166: {  // SES(ch, fade)
      int ch = IntArg(args, 0);
      EngineEvent e;
      e.kind = EngineEvent::Kind::kStopSe;
      e.channel = ch;
      e.fade_ms = stage::FramesToMs(IntArg(args, 1));
      events_.push_back(std::move(e));
      audio_.loops.erase(ch);
      return R::Ret();
    }
    case 167: {
      EngineEvent e;
      e.kind = EngineEvent::Kind::kSeVolume;
      e.channel = IntArg(args, 0);
      e.volume = IntArg(args, 1);
      e.fade_ms = stage::FramesToMs(IntArg(args, 2));
      events_.push_back(std::move(e));
      return R::Ret();
    }
    case 168:
    case 169:
      return R::Ret();

    // ---- movie
    case 193: {
      if (resume != nullptr) return R::Ret();
      std::string stem = Trim(TextArg(args.empty() ? nullptr : &args[0]));
      if (stem.empty() || skipping()) return R::Ret();
      EngineEvent e;
      e.kind = EngineEvent::Kind::kPlayMovie;
      e.name = stem;
      events_.push_back(std::move(e));
      return R::Block(WaitState::Movie(stem));
    }

    // ---- timing
    case 194:
    case 236: {  // Wait(frames)
      if (resume != nullptr) return R::Ret();
      int64_t ms = stage::FramesToMs(IntArg(args, 0));
      if (ms <= 0 || skipping()) return R::Ret();
      return R::Block(WaitState::Until(now_ms_ + ms));
    }
    case 195:
      timer_base_ = now_ms_;
      return R::Ret();
    case 196: {
      if (resume != nullptr) return R::Ret();
      int64_t target = timer_base_ + IntArg(args, 0);
      if (now_ms_ >= target || skipping()) return R::Ret();
      return R::Block(WaitState::Until(target));
    }
    case 204:
      return R::Ret(static_cast<int>(now_ms_ - timer_base_));
    case 205:
    case 238:
      return R::Ret(skipping() ? 1 : 0);
    case 206:
      return R::Ret(click_latch_ ? 1 : 0);
    case 207:  // runEX: yield one frame
      if (resume != nullptr) return R::Ret();
      return R::Block(WaitState::Of(WaitState::Kind::kFrame));
    case 237:  // IfSkip: stop unread skipping before choices
      if (skip_mode_ != SkipMode::kOff && !skip_unread_ &&
          skip_mode_ != SkipMode::kAll) {
        skip_mode_ = SkipMode::kOff;
      }
      return R::Ret(skipping() ? 1 : 0);
    case 219:
      skip_mode_ = SkipMode::kOff;
      return R::Ret();

    // ---- flags
    case 197:  // GoTitle
      vm.End();
      return R::Block(WaitState::Of(WaitState::Kind::kEnded));
    case 198:
      return R::Ret(system_->Gflag(IntArg(args, 0)));
    case 199:
      system_->SetGflag(IntArg(args, 0), IntArg(args, 1));
      return R::Ret();
    case 201:
    case 202: {  // V_Flag / H_Flag(X, Y, flag=1)
      std::string name = Fmt("%c%06d", op == 201 ? 'v' : 'h',
                             IntArg(args, 0) * 10 + IntArg(args, 1));
      if (IntArg(args, 2, 1) != 0) {
        system_->cg_flags.insert(name);
      } else {
        system_->cg_flags.erase(name);
      }
      return R::Ret();
    }
    case 200:
    case 128:
    case 129:
      return R::Ret();
    case 221:  // EroMode(flag, ?)
      ero_mode_ = IntArg(args, 0);
      return R::Ret(0);
    case 222:  // GetReplayMode
      return R::Ret(replay_mode_);

    // ---- choices
    case 208: {  // SetSelectMess(text, ...)
      int tok = TextToken(args, 0);
      if (tok >= 0) pending_choice_tokens_.push_back(tok);
      return R::Ret();
    }
    case 209: {  // SetSelect(id) -> 0-based index
      if (resume != nullptr) {
        pending_choice_tokens_.clear();
        choices_.clear();
        return R::Ret(ValueToInt(*resume));
      }
      auto sc = store_.GetScene(scene());
      choices_.clear();
      for (int t : pending_choice_tokens_) {
        ChoiceOption c;
        c.token = t;
        if (sc) {
          c.jp = sc->jp.Rich(t);
          if (sc->has_cn) c.cn = sc->cn.Rich(t);
        }
        choices_.push_back(std::move(c));
      }
      if (skip_mode_ == SkipMode::kReadOnly) skip_mode_ = SkipMode::kOff;
      return R::Block(WaitState::Of(WaitState::Kind::kChoice));
    }
    default:
      break;
  }
  unhandled_ops_[op]++;
  return R::Ret();
}

}  // namespace wa2
