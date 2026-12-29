// Copyright 2026 Google LLC
//
// Reverse-engineered Leaf `LSCR` bytecode (.bnr) program model, function
// table (`LFScriptFunc*.fnc`) and re-entrant suspending VM.

#ifndef WA2PORT_CORE_SCRIPT_H_
#define WA2PORT_CORE_SCRIPT_H_

#include <cstddef>
#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace wa2 {

// A value on the LSCR stack or in a variable.
struct Value {
  enum class Kind : uint8_t {
    kInt,    // (5,3,int)
    kFloat,  // (5,4,float)
    kText,   // (3,X) .txt token reference
    kStr,    // host string
    kGRef,   // (1,X) global variable
    kLArr,   // (2,X) local array (before indexing)
    kLRef,   // (2,X) idx (6,27) local array element
  };
  Kind kind = Kind::kInt;
  int32_t i = 0;     // int value / token / variable index
  int32_t elem = 0;  // array element for kLRef
  float f = 0.f;
  std::string s;

  static Value Int(int32_t v) {
    Value x;
    x.kind = Kind::kInt;
    x.i = v;
    return x;
  }
  static Value Float(float v) {
    Value x;
    x.kind = Kind::kFloat;
    x.f = v;
    return x;
  }
  static Value Text(int32_t tok) {
    Value x;
    x.kind = Kind::kText;
    x.i = tok;
    return x;
  }
  static Value Str(std::string v) {
    Value x;
    x.kind = Kind::kStr;
    x.s = std::move(v);
    return x;
  }
  static Value GRef(int32_t idx) {
    Value x;
    x.kind = Kind::kGRef;
    x.i = idx;
    return x;
  }
  static Value LArr(int32_t idx) {
    Value x;
    x.kind = Kind::kLArr;
    x.i = idx;
    return x;
  }
  static Value LRef(int32_t idx, int32_t el) {
    Value x;
    x.kind = Kind::kLRef;
    x.i = idx;
    x.elem = el;
    return x;
  }
  bool is_ref() const {
    return kind == Kind::kGRef || kind == Kind::kLArr || kind == Kind::kLRef;
  }
  bool operator==(const Value& o) const {
    return kind == o.kind && i == o.i && elem == o.elem && f == o.f && s == o.s;
  }
};

double ValueToNum(const Value& v);
int32_t ValueToInt(const Value& v);
bool ValueTruthy(const Value& v);

// `for` loop static info `(0,5,end,cond,incr,body)` (byte offsets).
struct ForInfo {
  int end = 0, cond = 0, incr = 0, body = 0;
};

// A compiled `NNNN.bnr`: `"LSCR" u32 headerSize u32 labelCount
// {u32 labelId, u32 byteOffset}[labelCount]` then little-endian i32 words.
class LscrProgram {
 public:
  static std::shared_ptr<LscrProgram> Parse(const std::string& name,
                                            const uint8_t* data, size_t size,
                                            std::string* error);
  const std::string& name() const { return name_; }
  const std::vector<int32_t>& words() const { return words_; }
  const std::map<int, int>& labels() const { return labels_; }
  const std::map<int, int>& else_end() const { return else_end_; }
  const std::map<int, ForInfo>& for_by_cond() const { return for_by_cond_; }
  const std::map<int, int>& call_census() const { return call_census_; }
  int header_bytes() const { return header_bytes_; }
  int entry() const;
  int32_t WordAt(int i) const {
    return i >= 0 && static_cast<size_t>(i) < words_.size() ? words_[i] : 0;
  }
  bool HasWord(int i) const {
    return i >= 0 && static_cast<size_t>(i) < words_.size();
  }
  // Words occupied by the control instruction at word index `i`.
  int ControlLength(int i) const;

 private:
  std::string name_;
  std::vector<int32_t> words_;
  std::map<int, int> labels_;
  std::map<int, int> else_end_;
  std::map<int, ForInfo> for_by_cond_;
  std::map<int, int> call_census_;
  int header_bytes_ = 8;
};

// Signature of one engine function.
struct FuncSpec {
  int id = 0;
  std::string name;
  int argc = 0;
  int ret_type = 0;
  std::vector<int> types;  // 3 int, 4 float, 5 string, 6 any, 7 int/text
  std::vector<std::optional<Value>> defaults;
};

// Parses `LFScriptFunc.fnc` (0..18) / `LFScriptFuncEx.fnc` (128..238).
std::vector<FuncSpec> ParseFunctionTable(const uint8_t* data, size_t size);

// What the VM is blocked on.
struct WaitState {
  enum class Kind : uint8_t {
    kNone,
    kClick,
    kFrame,
    kUntil,
    kChoice,
    kMovie,
    kEnded
  };
  Kind kind = Kind::kNone;
  int64_t until_ms = 0;
  bool skippable = true;
  std::string movie;
  static WaitState None() { return {}; }
  static WaitState Of(Kind k) {
    WaitState w;
    w.kind = k;
    return w;
  }
  static WaitState Until(int64_t ms, bool skippable = true) {
    WaitState w;
    w.kind = Kind::kUntil;
    w.until_ms = ms;
    w.skippable = skippable;
    return w;
  }
  static WaitState Movie(std::string stem) {
    WaitState w;
    w.kind = Kind::kMovie;
    w.movie = std::move(stem);
    return w;
  }
  bool active() const { return kind != Kind::kNone; }
};
const char* WaitKindName(WaitState::Kind kind);

struct CallOutcome {
  bool block = false;
  Value value;
  WaitState wait;
  static CallOutcome Ret(Value v) {
    CallOutcome o;
    o.value = std::move(v);
    return o;
  }
  static CallOutcome Ret(int v = 0) { return Ret(Value::Int(v)); }
  static CallOutcome Block(WaitState w) {
    CallOutcome o;
    o.block = true;
    o.wait = std::move(w);
    return o;
  }
};

struct CallFrame {
  std::string script;
  int return_pc = 0;
};

// Serializable VM state (pc always at the start of the statement to re-run).
struct VmSnapshot {
  std::string script;
  int pc = 0;
  std::vector<CallFrame> call_stack;
  std::vector<int> switch_stack;
  std::vector<Value> globals;
  std::map<int, std::map<int, Value>> locals;
  bool ended = false;
};

class LscrVm;

// Services the VM needs from the engine.
class VmHost {
 public:
  virtual ~VmHost() = default;
  virtual std::shared_ptr<LscrProgram> LoadProgram(const std::string& name) = 0;
  // Engine functions 128..238 and unknowns.
  virtual CallOutcome Call(LscrVm& vm, int op, const FuncSpec* spec,
                           const std::vector<Value>& args,
                           const Value* resume) = 0;
  virtual std::string TokenString(const std::string& script, int token) = 0;
  virtual int64_t NowMs() const = 0;
  virtual void Log(const std::string& /*msg*/) {}
  // Deterministic RNG for `rand(n)` (op 8); hosts may override.
  virtual uint32_t NextRandom();

 private:
  uint32_t rng_ = 0x2545F491u;
};

// Interpreter for LSCR bytecode. Expressions are postfix. Blocking engine
// calls suspend the VM at the start of the current statement; after Resume()
// the statement re-executes, earlier calls replay their cached results and
// the blocking call receives the resume value. Every suspension point is a
// clean save point.
class LscrVm {
 public:
  LscrVm(VmHost* host, std::map<int, FuncSpec> functions,
         int global_count = 64);

  bool Start(const std::string& name);
  void Resume(Value value = Value::Int(0));
  void End() { wait_ = WaitState::Of(WaitState::Kind::kEnded); }
  // Runs until blocked or `max_statements` executed (runaway = frame yield).
  const WaitState& Run(int max_statements = 200000);

  VmSnapshot Snapshot() const;
  void Restore(const VmSnapshot& s);

  const WaitState& wait() const { return wait_; }
  bool ended() const { return wait_.kind == WaitState::Kind::kEnded; }
  int pc() const { return pc_; }
  std::string script_name() const { return program_ ? program_->name() : ""; }
  const std::shared_ptr<LscrProgram>& program() const { return program_; }
  std::vector<Value>& globals() { return globals_; }
  std::map<int, std::map<int, Value>>& locals() { return locals_; }
  const std::vector<CallFrame>& call_stack() const { return call_stack_; }
  const std::map<std::string, int>& unknown_ops() const { return unknown_ops_; }
  int64_t statements_executed() const { return statements_executed_; }
  const std::map<int, FuncSpec>& functions() const { return functions_; }

  Value Deref(const Value& v) const;

 private:
  enum class CallResult { kContinue, kAbort };
  void Step();
  CallResult CallFunction(int op, int protect_base, int stmt_start,
                          int next_pc);
  void DoReturn();
  void ApplyOp(int op);
  Value Arith(int op, const Value& a, const Value& b);
  void Assign(const Value& ref, const Value& v);
  Value Pop();
  std::string NameOf(const Value* v);
  int ElseTarget(int t);
  void CheckJump();
  void Unknown(const std::string& key) { unknown_ops_[key]++; }
  int StatementEnd(int from) const;
  bool IsAssignment(int from) const;

  VmHost* host_;
  std::map<int, FuncSpec> functions_;
  std::shared_ptr<LscrProgram> program_;
  int pc_ = 0;
  WaitState wait_;
  std::vector<CallFrame> call_stack_;
  std::vector<int> switch_stack_;
  std::vector<Value> globals_;
  std::map<int, std::map<int, Value>> locals_;
  std::optional<Value> resume_value_;
  std::vector<Value> stack_;
  int call_index_ = 0;
  int blocked_call_index_ = -1;
  int blocked_pc_ = -1;
  std::vector<Value> cached_results_;
  std::vector<Value> stmt_results_;
  int else_entry_ = -1;
  std::map<std::string, int> unknown_ops_;
  int64_t statements_executed_ = 0;
};

}  // namespace wa2

#endif  // WA2PORT_CORE_SCRIPT_H_
