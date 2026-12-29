// Copyright 2026 Google LLC

#include "wa2_core/script.h"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <utility>

#include "wa2_core/bytes.h"

namespace wa2 {
namespace {

constexpr double kPi = 3.14159265358979323846;

int ControlLengthOf(const std::vector<int32_t>& w, size_t i) {
  int32_t sub = i + 1 < w.size() ? w[i + 1] : -1;
  switch (sub) {
    case 2:
      return 4;
    case 3:
    case 6:
    case 12:
      return 3;
    case 5:
      return 6;
    case 7: {
      int32_t n = i + 2 < w.size() ? w[i + 2] : 0;
      n = std::clamp<int32_t>(n, 0, 4096);
      return 4 + 2 * n;
    }
    default:
      return 2;
  }
}

}  // namespace

double ValueToNum(const Value& v) {
  switch (v.kind) {
    case Value::Kind::kInt:
      return v.i;
    case Value::Kind::kFloat:
      return v.f;
    case Value::Kind::kStr: {
      char* end = nullptr;
      double d = std::strtod(v.s.c_str(), &end);
      return (end != v.s.c_str() && *end == '\0') ? d : 0.0;
    }
    default:
      return 0.0;
  }
}

int32_t ValueToInt(const Value& v) {
  switch (v.kind) {
    case Value::Kind::kInt:
      return v.i;
    case Value::Kind::kFloat: {
      float f = v.f;
      if (!(f == f)) return 0;  // NaN
      if (f >= 2147483647.f) return INT32_MAX;
      if (f <= -2147483648.f) return INT32_MIN;
      return static_cast<int32_t>(f);
    }
    case Value::Kind::kStr: {
      char* end = nullptr;
      long l = std::strtol(v.s.c_str(), &end, 10);
      if (end == v.s.c_str() || *end != '\0') return 0;
      return static_cast<int32_t>(std::clamp<long>(l, INT32_MIN, INT32_MAX));
    }
    default:
      return 0;
  }
}

bool ValueTruthy(const Value& v) {
  switch (v.kind) {
    case Value::Kind::kInt:
      return v.i != 0;
    case Value::Kind::kFloat:
      return v.f != 0.f;
    case Value::Kind::kStr:
      return !v.s.empty();
    case Value::Kind::kText:
      return true;
    default:
      return false;
  }
}

// ----------------------------------------------------------------- program

std::shared_ptr<LscrProgram> LscrProgram::Parse(const std::string& name,
                                                const uint8_t* data,
                                                size_t size,
                                                std::string* error) {
  if (size < 12 || data[0] != 'L' || data[1] != 'S' || data[2] != 'C' ||
      data[3] != 'R') {
    if (error) *error = name + ": not LSCR";
    return nullptr;
  }
  auto p = std::make_shared<LscrProgram>();
  p->name_ = name;
  size_t n = size / 4;
  p->words_.resize(n);
  for (size_t k = 0; k < n; ++k) p->words_[k] = LoadLE32s(data + k * 4);
  const auto& w = p->words_;
  int32_t count = w[2];
  for (int32_t k = 0; k >= 0 && k < count; ++k) {
    size_t idx = 3 + static_cast<size_t>(k) * 2;
    if (idx + 1 >= n) break;
    p->labels_[w[idx]] = w[idx + 1];
  }
  p->header_bytes_ = n > 1 ? w[1] : 8;
  size_t i =
      p->header_bytes_ > 0 ? static_cast<size_t>(p->header_bytes_) / 4 : 0;
  while (i < n) {
    int32_t t = w[i];
    switch (t) {
      case 5:
        i += 3;
        break;
      case 1:
      case 2:
      case 3:
      case 6:
        i += 2;
        break;
      case 4:
        p->call_census_[i + 1 < n ? w[i + 1] : -1]++;
        i += 2;
        break;
      case 0: {
        int32_t sub = i + 1 < n ? w[i + 1] : -1;
        if (sub == 2) {
          int32_t a = i + 2 < n ? w[i + 2] : 0;
          int32_t b = i + 3 < n ? w[i + 3] : 0;
          if (a != 0) p->else_end_[a] = b;
        } else if (sub == 5 && i + 5 < n) {
          ForInfo f{w[i + 2], w[i + 3], w[i + 4], w[i + 5]};
          p->for_by_cond_[f.cond] = f;
        }
        i += ControlLengthOf(w, i);
        break;
      }
      default:
        i += 1;
        break;
    }
  }
  // Propagate the chain end through `else if` headers.
  std::vector<std::pair<int, int>> pairs(p->else_end_.begin(),
                                         p->else_end_.end());
  for (const auto& [a, b] : pairs) {
    int at = a;
    for (int guard = 0; guard < 64; ++guard) {
      int wi = at / 4;
      if (!p->HasWord(wi) || w[wi] != 0 || p->WordAt(wi + 1) != 3) break;
      int t = p->WordAt(wi + 2);
      if (t == 0 || p->else_end_.count(t)) break;
      p->else_end_[t] = b;
      at = t;
    }
  }
  return p;
}

int LscrProgram::entry() const {
  auto it = labels_.find(0);
  return it != labels_.end() ? it->second : header_bytes_;
}

int LscrProgram::ControlLength(int i) const {
  return i < 0 ? 2 : ControlLengthOf(words_, static_cast<size_t>(i));
}

// ----------------------------------------------------------------- fnc

std::vector<FuncSpec> ParseFunctionTable(const uint8_t* data, size_t size) {
  std::vector<FuncSpec> out;
  if (size < 4) return out;
  int id = LoadLE32s(data);
  auto find_next = [&](size_t from) -> size_t {
    for (size_t p = from; p + 40 <= size && p < from + 200; ++p) {
      int c = data[p];
      int prev = data[p - 1];
      bool ident = c == '_' || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
      if (ident && (prev == 0 || prev == ',')) {
        int argc = data[p + 32];
        int32_t ret = LoadLE32s(data + p + 36);
        if (argc <= 16 && (ret == 3 || ret == 4)) return p;
      }
    }
    return 0;
  };
  size_t o = 4;
  while (o + 56 <= size) {
    FuncSpec f;
    f.id = id;
    size_t ne = 0;
    while (ne < 32 && data[o + ne] != 0) ++ne;
    f.name.assign(reinterpret_cast<const char*>(data + o), ne);
    f.argc = data[o + 32];
    bool has_def = data[o + 33] != 0;
    f.ret_type = LoadLE32s(data + o + 36);
    for (int k = 0; k < f.argc; ++k) {
      f.types.push_back(k < 16 ? data[o + 40 + k] : 3);
    }
    for (int k = 0; k < f.argc; ++k) {
      size_t at = o + 56 + static_cast<size_t>(k) * 4;
      if (!has_def || at + 4 > size) {
        f.defaults.emplace_back(std::nullopt);
        continue;
      }
      uint32_t raw = LoadLE32(data + at);
      if (raw == 0x80000000u) {
        f.defaults.emplace_back(std::nullopt);
      } else if (f.types[k] == 4) {
        f.defaults.emplace_back(Value::Float(BitsToFloat(raw)));
      } else {
        f.defaults.emplace_back(Value::Int(static_cast<int32_t>(raw)));
      }
    }
    out.push_back(std::move(f));
    ++id;
    size_t next = find_next(o + 100);
    if (next == 0) break;
    o = next;
  }
  return out;
}

const char* WaitKindName(WaitState::Kind kind) {
  switch (kind) {
    case WaitState::Kind::kNone:
      return "none";
    case WaitState::Kind::kClick:
      return "click";
    case WaitState::Kind::kFrame:
      return "frame";
    case WaitState::Kind::kUntil:
      return "until";
    case WaitState::Kind::kChoice:
      return "choice";
    case WaitState::Kind::kMovie:
      return "movie";
    case WaitState::Kind::kEnded:
      return "ended";
  }
  return "?";
}

uint32_t VmHost::NextRandom() {
  uint32_t x = rng_;
  x ^= x << 13;
  x ^= x >> 17;
  x ^= x << 5;
  rng_ = x;
  return x;
}

// ----------------------------------------------------------------- VM

LscrVm::LscrVm(VmHost* host, std::map<int, FuncSpec> functions,
               int global_count)
    : host_(host),
      functions_(std::move(functions)),
      globals_(static_cast<size_t>(std::max(global_count, 1)), Value::Int(0)) {}

bool LscrVm::Start(const std::string& name) {
  auto p = host_->LoadProgram(name);
  if (!p) return false;
  program_ = std::move(p);
  pc_ = program_->entry();
  call_stack_.clear();
  switch_stack_.clear();
  wait_ = WaitState::None();
  resume_value_.reset();
  blocked_pc_ = -1;
  blocked_call_index_ = -1;
  return true;
}

void LscrVm::Resume(Value value) {
  if (!wait_.active() || wait_.kind == WaitState::Kind::kEnded) return;
  wait_ = WaitState::None();
  resume_value_ = std::move(value);
}

const WaitState& LscrVm::Run(int max_statements) {
  int n = 0;
  while (!wait_.active()) {
    if (!program_) {
      wait_ = WaitState::Of(WaitState::Kind::kEnded);
      break;
    }
    Step();
    if (++n >= max_statements) {
      if (!wait_.active()) wait_ = WaitState::Of(WaitState::Kind::kFrame);
      break;
    }
  }
  return wait_;
}

VmSnapshot LscrVm::Snapshot() const {
  VmSnapshot s;
  s.script = script_name();
  s.pc = pc_;
  s.call_stack = call_stack_;
  s.switch_stack = switch_stack_;
  s.globals = globals_;
  s.locals = locals_;
  s.ended = wait_.kind == WaitState::Kind::kEnded;
  return s;
}

void LscrVm::Restore(const VmSnapshot& s) {
  program_ = host_->LoadProgram(s.script);
  pc_ = s.pc;
  call_stack_ = s.call_stack;
  switch_stack_ = s.switch_stack;
  for (size_t i = 0; i < s.globals.size() && i < globals_.size(); ++i) {
    globals_[i] = s.globals[i];
  }
  locals_ = s.locals;
  wait_ = s.ended ? WaitState::Of(WaitState::Kind::kEnded) : WaitState::None();
  resume_value_.reset();
  blocked_pc_ = -1;
  blocked_call_index_ = -1;
  cached_results_.clear();
  else_entry_ = -1;
}

int LscrVm::StatementEnd(int from) const {
  const auto& w = program_->words();
  size_t i = static_cast<size_t>(std::max(from, 0));
  while (i < w.size()) {
    switch (w[i]) {
      case 6:
        if ((i + 1 < w.size() ? w[i + 1] : 30) == 30) {
          return static_cast<int>((i + 2) * 4);
        }
        i += 2;
        break;
      case 5:
        i += 3;
        break;
      case 1:
      case 2:
      case 3:
      case 4:
        i += 2;
        break;
      case 0:
        i += ControlLengthOf(w, i);
        break;
      default:
        i += 1;
        break;
    }
  }
  return static_cast<int>(w.size() * 4);
}

bool LscrVm::IsAssignment(int from) const {
  const auto& w = program_->words();
  size_t i = static_cast<size_t>(std::max(from, 0));
  int last = -1;
  while (i < w.size()) {
    switch (w[i]) {
      case 6: {
        int op = i + 1 < w.size() ? w[i + 1] : 30;
        if (op == 30) return last >= 0 && last <= 7;
        last = op;
        i += 2;
        break;
      }
      case 5:
        last = -1;
        i += 3;
        break;
      case 1:
      case 2:
      case 3:
      case 4:
        last = -1;
        i += 2;
        break;
      case 0:
        last = -1;
        i += ControlLengthOf(w, i);
        break;
      default:
        i += 1;
        break;
    }
  }
  return false;
}

void LscrVm::CheckJump() {
  if (!program_) return;
  if (pc_ < program_->header_bytes() ||
      static_cast<size_t>(pc_) >= program_->words().size() * 4) {
    Unknown("jump-out-of-code");
  }
}

int LscrVm::ElseTarget(int t) {
  int wi = t / 4;
  if (program_->HasWord(wi) && program_->WordAt(wi) == 0) {
    int sub = program_->WordAt(wi + 1);
    if (sub == 4) return t + 8;
    if (sub == 3) {
      else_entry_ = t;
      return t;
    }
  }
  return t;
}

void LscrVm::Step() {
  std::shared_ptr<LscrProgram> p = program_;
  const auto& w = p->words();
  const int start = pc_;
  int i = start / 4;
  if (start < 0 || i < 0 || static_cast<size_t>(i) >= w.size()) {
    DoReturn();
    return;
  }
  ++statements_executed_;
  stack_.clear();
  call_index_ = 0;
  stmt_results_.clear();
  if (blocked_pc_ != start) {
    blocked_pc_ = -1;
    blocked_call_index_ = -1;
  }
  const int protect_base = IsAssignment(i) ? 1 : 0;
  bool has_cond = false;
  int cond_else = 0, cond_end = 0;
  std::vector<int32_t> switch_info;
  bool has_switch = false;
  auto word = [&](int k) { return p->WordAt(k); };
  while (static_cast<size_t>(i) < w.size()) {
    switch (w[i]) {
      case 6: {
        int op = p->HasWord(i + 1) ? w[i + 1] : 30;
        if (op == 30) {
          pc_ = (i + 2) * 4;
          return;
        }
        ApplyOp(op);
        i += 2;
        break;
      }
      case 5: {
        int sub = p->HasWord(i + 1) ? w[i + 1] : 3;
        int32_t raw = word(i + 2);
        stack_.push_back(
            sub == 4 ? Value::Float(BitsToFloat(static_cast<uint32_t>(raw)))
                     : Value::Int(raw));
        i += 3;
        break;
      }
      case 3:
        stack_.push_back(Value::Text(word(i + 1)));
        i += 2;
        break;
      case 1:
        stack_.push_back(Value::GRef(word(i + 1)));
        i += 2;
        break;
      case 2:
        stack_.push_back(Value::LArr(word(i + 1)));
        i += 2;
        break;
      case 4: {
        int op = word(i + 1);
        int next_pc = StatementEnd(i + 2);
        if (CallFunction(op, protect_base, start, next_pc) ==
            CallResult::kAbort) {
          return;
        }
        i += 2;
        break;
      }
      case 0: {
        int sub = p->HasWord(i + 1) ? w[i + 1] : -1;
        switch (sub) {
          case 0:
          case 8:
            i += 2;
            break;
          case 1:
            DoReturn();
            return;
          case 2:
            has_cond = true;
            cond_else = word(i + 2);
            cond_end = word(i + 3);
            i += 4;
            break;
          case 3: {
            int here = i * 4;
            auto it = p->else_end().find(here);
            bool has_end = it != p->else_end().end();
            if (has_end && else_entry_ != here) {
              pc_ = it->second;
              return;
            }
            else_entry_ = -1;
            int t = word(i + 2);
            has_cond = true;
            cond_else = 0;
            cond_end =
                t != 0 ? t : (has_end ? it->second : StatementEnd(i + 3));
            i += 3;
            break;
          }
          case 6:
            has_cond = true;
            cond_else = 0;
            cond_end = word(i + 2);
            i += 3;
            break;
          case 13:
          case 15: {
            bool v = ValueTruthy(Pop());
            if (!has_cond || v) {
              i += 2;
            } else {
              pc_ = ElseTarget(cond_else != 0 ? cond_else : cond_end);
              CheckJump();
              return;
            }
            break;
          }
          case 4: {
            auto it = p->else_end().find(i * 4);
            if (it != p->else_end().end()) {
              pc_ = it->second;
              return;
            }
            i += 2;
            break;
          }
          case 5:
            i += 6;
            break;
          case 14: {
            bool v = ValueTruthy(Pop());
            const ForInfo* f = nullptr;
            auto it = p->for_by_cond().find(start);
            if (it != p->for_by_cond().end()) {
              f = &it->second;
            } else {
              for (const auto& [k, info] : p->for_by_cond()) {
                if (i * 4 >= info.cond && i * 4 <= info.incr) {
                  f = &info;
                  break;
                }
              }
            }
            if (f == nullptr) {
              Unknown("for-without-frame");
              i += 2;
            } else {
              pc_ = v ? f->body : f->end;
              return;
            }
            break;
          }
          case 7: {
            int n = std::clamp<int32_t>(word(i + 2), 0, 4096);
            switch_info.clear();
            for (int k = 0; k < 2 + 2 * n; ++k)
              switch_info.push_back(word(i + 2 + k));
            has_switch = true;
            i += 4 + 2 * n;
            break;
          }
          case 16: {
            int32_t v = ValueToInt(Pop());
            if (!has_switch) {
              i += 2;
            } else {
              int n = switch_info[0];
              int def = static_cast<size_t>(1 + 2 * n) < switch_info.size()
                            ? switch_info[1 + 2 * n]
                            : pc_;
              int target = def;
              for (int k = 0; k < n; ++k) {
                if (switch_info[2 + 2 * k] == v) {
                  target = switch_info[1 + 2 * k];
                  break;
                }
              }
              switch_stack_.push_back(def);
              pc_ = target;
              return;
            }
            break;
          }
          case 10:
            if (!switch_stack_.empty()) {
              pc_ = switch_stack_.back();
              switch_stack_.pop_back();
              return;
            }
            i += 2;
            break;
          case 12:
            pc_ = word(i + 2);
            CheckJump();
            return;
          default:
            Unknown("ctl" + std::to_string(sub));
            i += p->ControlLength(i);
            break;
        }
        break;
      }
      default:
        Unknown("tag" + std::to_string(w[i]));
        i += 1;
        break;
    }
  }
  pc_ = i * 4;
}

LscrVm::CallResult LscrVm::CallFunction(int op, int protect_base,
                                        int stmt_start, int next_pc) {
  auto sit = functions_.find(op);
  const FuncSpec* spec = sit == functions_.end() ? nullptr : &sit->second;
  int avail = std::max(0, static_cast<int>(stack_.size()) - protect_base);
  int argc = spec ? spec->argc : avail;
  int take = std::min(argc, avail);
  std::vector<Value> args;
  args.reserve(static_cast<size_t>(std::max(argc, 0)));
  for (size_t k = stack_.size() - take; k < stack_.size(); ++k) {
    args.push_back(Deref(stack_[k]));
  }
  stack_.resize(stack_.size() - take);
  if (spec) {
    for (int k = take; k < argc; ++k) {
      const auto& d = static_cast<size_t>(k) < spec->defaults.size()
                          ? spec->defaults[k]
                          : std::optional<Value>();
      args.push_back(d.has_value() ? *d : Value::Int(0));
    }
  }
  auto arg_num = [&](size_t k) {
    return k < args.size() ? ValueToNum(args[k]) : 0.0;
  };
  switch (op) {
    case 0:
    case 1: {  // SLoad / SCall
      std::string name = NameOf(args.empty() ? nullptr : &args[0]);
      auto target = host_->LoadProgram(name);
      if (!target) {
        host_->Log("missing script '" + name + "'");
        stack_.push_back(Value::Int(0));
        return CallResult::kContinue;
      }
      if (op == 1) {
        call_stack_.push_back({script_name(), next_pc});
      } else {
        call_stack_.clear();
      }
      program_ = std::move(target);
      pc_ = program_->entry();
      switch_stack_.clear();
      return CallResult::kAbort;
    }
    case 2: {  // call(label)
      int label = args.empty() ? 0 : ValueToInt(args[0]);
      auto it = program_->labels().find(label);
      if (it == program_->labels().end()) {
        Unknown("label" + std::to_string(label));
        stack_.push_back(Value::Int(0));
        return CallResult::kContinue;
      }
      call_stack_.push_back({script_name(), next_pc});
      pc_ = it->second;
      return CallResult::kAbort;
    }
    case 3:
      stack_.push_back(Value::Int(0));
      return CallResult::kContinue;
    case 4:
      host_->Log("print");
      stack_.push_back(Value::Int(0));
      return CallResult::kContinue;
    case 5:
      DoReturn();
      return CallResult::kAbort;
    case 6: {
      double d = arg_num(0);
      int32_t iv = !(d == d)            ? 0
                   : d >= 2147483647.0  ? INT32_MAX
                   : d <= -2147483648.0 ? INT32_MIN
                                        : static_cast<int32_t>(d);
      stack_.push_back(Value::Int(iv));
      return CallResult::kContinue;
    }
    case 7:
      stack_.push_back(Value::Float(static_cast<float>(arg_num(0))));
      return CallResult::kContinue;
    case 8: {
      int n = args.empty() ? 0 : ValueToInt(args[0]);
      stack_.push_back(Value::Int(
          n > 0
              ? static_cast<int>(host_->NextRandom() % static_cast<uint32_t>(n))
              : 0));
      return CallResult::kContinue;
    }
    case 9:
    case 10:
    case 11:
    case 12:
    case 13:
    case 14:
    case 15:
    case 16:
    case 17: {
      double a = arg_num(0), b = arg_num(1), r = 0;
      double rad = a * kPi / 180.0;
      switch (op) {
        case 9:
          r = std::sin(rad);
          break;
        case 10:
          r = std::cos(rad);
          break;
        case 11:
          r = std::tan(rad);
          break;
        case 12:
          r = std::asin(a) * 180.0 / kPi;
          break;
        case 13:
          r = std::acos(a) * 180.0 / kPi;
          break;
        case 14:
          r = std::atan(a) * 180.0 / kPi;
          break;
        case 15:
          r = std::atan2(a, b) * 180.0 / kPi;
          break;
        case 16:
          r = std::pow(a, b);
          break;
        default:
          r = std::sqrt(a);
          break;
      }
      stack_.push_back(Value::Float(static_cast<float>(r)));
      return CallResult::kContinue;
    }
    case 18:
      stack_.push_back(
          Value::Int(static_cast<int32_t>(host_->NowMs() & 0x7FFFFFFF)));
      return CallResult::kContinue;
    default:
      break;
  }
  const int idx = call_index_++;
  const bool replaying = blocked_pc_ == stmt_start && blocked_call_index_ >= 0;
  if (replaying && idx < blocked_call_index_ &&
      static_cast<size_t>(idx) < cached_results_.size()) {
    stack_.push_back(cached_results_[idx]);
    stmt_results_.push_back(cached_results_[idx]);
    return CallResult::kContinue;
  }
  std::optional<Value> resume;
  if (replaying && idx == blocked_call_index_) resume = resume_value_;
  if (replaying && idx >= blocked_call_index_) {
    blocked_pc_ = -1;
    blocked_call_index_ = -1;
    resume_value_.reset();
  }
  CallOutcome out =
      host_->Call(*this, op, spec, args, resume ? &*resume : nullptr);
  if (!out.block) {
    stack_.push_back(out.value);
    stmt_results_.push_back(out.value);
    return CallResult::kContinue;
  }
  wait_ = out.wait;
  pc_ = stmt_start;
  blocked_pc_ = stmt_start;
  blocked_call_index_ = idx;
  cached_results_ = stmt_results_;
  return CallResult::kAbort;
}

void LscrVm::DoReturn() {
  switch_stack_.clear();
  if (call_stack_.empty()) {
    wait_ = WaitState::Of(WaitState::Kind::kEnded);
    return;
  }
  CallFrame f = call_stack_.back();
  call_stack_.pop_back();
  if (f.script != script_name()) {
    auto p = host_->LoadProgram(f.script);
    if (!p) {
      wait_ = WaitState::Of(WaitState::Kind::kEnded);
      return;
    }
    program_ = std::move(p);
  }
  pc_ = f.return_pc;
}

void LscrVm::ApplyOp(int op) {
  if (op == 27) {
    int32_t idx = ValueToInt(Deref(Pop()));
    Value arr = Pop();
    if (arr.kind == Value::Kind::kLArr) {
      stack_.push_back(Value::LRef(arr.i, idx));
    } else if (arr.kind == Value::Kind::kLRef) {
      stack_.push_back(Value::LRef(arr.i, arr.elem + idx));
    } else {
      Unknown("index-non-array");
      stack_.push_back(Value::Int(0));
    }
    return;
  }
  if (op == 23) {
    Value v = Deref(Pop());
    if (v.kind == Value::Kind::kInt) {
      stack_.push_back(
          Value::Int(static_cast<int32_t>(0u - static_cast<uint32_t>(v.i))));
    } else if (v.kind == Value::Kind::kFloat) {
      stack_.push_back(Value::Float(-v.f));
    } else {
      stack_.push_back(Value::Int(
          static_cast<int32_t>(0u - static_cast<uint32_t>(ValueToInt(v)))));
    }
    return;
  }
  if (op == 24) {
    stack_.push_back(Value::Int(ValueTruthy(Deref(Pop())) ? 0 : 1));
    return;
  }
  if (op == 25 || op == 26) {
    Value ref = Pop();
    Value old = Deref(ref);
    Assign(ref, Arith(op == 25 ? 16 : 17, old, Value::Int(1)));
    stack_.push_back(old);
    return;
  }
  if (op >= 0 && op <= 7) {
    Value b = Deref(Pop());
    Value ref = Pop();
    static constexpr int kMap[8] = {0, 16, 17, 18, 19, 20, 21, 22};
    Value v = op == 0 ? b : Arith(kMap[op], Deref(ref), b);
    Assign(ref, v);
    stack_.push_back(v);
    return;
  }
  if (op == 8 || op == 9 || op == 10 || op == 11 || op == 12 || op == 15) {
    Value b = Deref(Pop());
    Value a = Deref(Pop());
    bool r = false;
    auto eq = [](const Value& x, const Value& y) {
      if (x.kind == Value::Kind::kInt && y.kind == Value::Kind::kInt)
        return x.i == y.i;
      return std::fabs(ValueToNum(x) - ValueToNum(y)) < 1e-6;
    };
    switch (op) {
      case 8:
        r = eq(a, b);
        break;
      case 9:
        r = ValueToNum(a) < ValueToNum(b);
        break;
      case 10:
        r = ValueToNum(a) > ValueToNum(b);
        break;
      case 11:
        r = ValueToNum(a) <= ValueToNum(b);
        break;
      case 12:
        r = ValueToNum(a) >= ValueToNum(b);
        break;
      default:
        r = !eq(a, b);
        break;
    }
    stack_.push_back(Value::Int(r ? 1 : 0));
    return;
  }
  if (op == 13 || op == 14) {
    bool b = ValueTruthy(Deref(Pop()));
    bool a = ValueTruthy(Deref(Pop()));
    stack_.push_back(Value::Int((op == 13 ? (a && b) : (a || b)) ? 1 : 0));
    return;
  }
  if (op >= 16 && op <= 22) {
    Value b = Deref(Pop());
    Value a = Deref(Pop());
    stack_.push_back(Arith(op, a, b));
    return;
  }
  Unknown("op" + std::to_string(op));
}

Value LscrVm::Arith(int op, const Value& a, const Value& b) {
  if (a.kind == Value::Kind::kInt && b.kind == Value::Kind::kInt) {
    // Two's-complement wrap like the JVM (no signed-overflow UB).
    uint32_t x = static_cast<uint32_t>(a.i), y = static_cast<uint32_t>(b.i);
    int32_t xs = a.i, ys = b.i;
    uint32_t r = 0;
    switch (op) {
      case 16:
        r = x + y;
        break;
      case 17:
        r = x - y;
        break;
      case 18:
        r = x * y;
        break;
      case 19:
        if (ys == 0) return Value::Int(0);
        if (xs == INT32_MIN && ys == -1) return Value::Int(INT32_MIN);
        return Value::Int(xs / ys);
      case 20:
        if (ys == 0 || (xs == INT32_MIN && ys == -1)) return Value::Int(0);
        return Value::Int(xs % ys);
      case 21:
        r = x & y;
        break;
      default:
        r = x | y;
        break;
    }
    return Value::Int(static_cast<int32_t>(r));
  }
  double x = ValueToNum(a), y = ValueToNum(b);
  switch (op) {
    case 16:
      return Value::Float(static_cast<float>(x + y));
    case 17:
      return Value::Float(static_cast<float>(x - y));
    case 18:
      return Value::Float(static_cast<float>(x * y));
    case 19:
      return Value::Float(y == 0.0 ? 0.f : static_cast<float>(x / y));
    case 20:
      return Value::Float(y == 0.0 ? 0.f : static_cast<float>(std::fmod(x, y)));
    case 21:
      return Value::Int(ValueToInt(Value::Float(static_cast<float>(x))) &
                        ValueToInt(Value::Float(static_cast<float>(y))));
    default:
      return Value::Int(ValueToInt(Value::Float(static_cast<float>(x))) |
                        ValueToInt(Value::Float(static_cast<float>(y))));
  }
}

Value LscrVm::Deref(const Value& v) const {
  switch (v.kind) {
    case Value::Kind::kGRef:
      return v.i >= 0 && static_cast<size_t>(v.i) < globals_.size()
                 ? globals_[v.i]
                 : Value::Int(0);
    case Value::Kind::kLRef:
    case Value::Kind::kLArr: {
      auto it = locals_.find(v.i);
      if (it == locals_.end()) return Value::Int(0);
      int el = v.kind == Value::Kind::kLRef ? v.elem : 0;
      auto jt = it->second.find(el);
      return jt == it->second.end() ? Value::Int(0) : jt->second;
    }
    default:
      return v;
  }
}

void LscrVm::Assign(const Value& ref, const Value& v) {
  switch (ref.kind) {
    case Value::Kind::kGRef:
      if (ref.i >= 0 && static_cast<size_t>(ref.i) < globals_.size()) {
        globals_[ref.i] = v;
      } else {
        Unknown("gvar" + std::to_string(ref.i));
      }
      break;
    case Value::Kind::kLRef:
      locals_[ref.i][ref.elem] = v;
      break;
    case Value::Kind::kLArr:
      locals_[ref.i][0] = v;
      break;
    default:
      Unknown("assign-non-ref");
      break;
  }
}

Value LscrVm::Pop() {
  if (stack_.empty()) {
    Unknown("stack-underflow");
    return Value::Int(0);
  }
  Value v = std::move(stack_.back());
  stack_.pop_back();
  return v;
}

std::string LscrVm::NameOf(const Value* v) {
  std::string s;
  if (v != nullptr) {
    switch (v->kind) {
      case Value::Kind::kText:
        s = host_->TokenString(script_name(), v->i);
        break;
      case Value::Kind::kStr:
        s = v->s;
        break;
      case Value::Kind::kInt:
        s = std::to_string(v->i);
        break;
      default:
        break;
    }
  }
  size_t b = s.find_first_not_of(" \t\r\n");
  size_t e = s.find_last_not_of(" \t\r\n");
  return b == std::string::npos ? std::string() : s.substr(b, e - b + 1);
}

}  // namespace wa2
