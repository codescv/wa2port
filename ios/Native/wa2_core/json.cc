// Copyright 2026 Google LLC

#include "wa2_core/json.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <utility>

#include "wa2_core/text.h"

namespace wa2 {
namespace {

const Json& NullJson() {
  static const Json* j = new Json();
  return *j;
}

const std::string& EmptyString() {
  static const std::string* s = new std::string();
  return *s;
}

void EscapeTo(const std::string& s, std::string* out) {
  out->push_back('"');
  for (unsigned char c : s) {
    switch (c) {
      case '"':
        *out += "\\\"";
        break;
      case '\\':
        *out += "\\\\";
        break;
      case '\n':
        *out += "\\n";
        break;
      case '\r':
        *out += "\\r";
        break;
      case '\t':
        *out += "\\t";
        break;
      case '\b':
        *out += "\\b";
        break;
      case '\f':
        *out += "\\f";
        break;
      default:
        if (c < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", c);
          *out += buf;
        } else {
          out->push_back(static_cast<char>(c));
        }
    }
  }
  out->push_back('"');
}

class Parser {
 public:
  explicit Parser(std::string_view t) : t_(t) {}
  bool ParseValue(Json* out, int depth) {
    if (depth > 128) return Err("nesting too deep");
    Ws();
    if (p_ >= t_.size()) return Err("unexpected end");
    char c = t_[p_];
    if (c == '{') return ParseObject(out, depth);
    if (c == '[') return ParseArray(out, depth);
    if (c == '"') {
      std::string s;
      if (!ParseString(&s)) return false;
      *out = Json::String(std::move(s));
      return true;
    }
    if (Lit("true")) {
      *out = Json::Bool(true);
      return true;
    }
    if (Lit("false")) {
      *out = Json::Bool(false);
      return true;
    }
    if (Lit("null")) {
      *out = Json::Null();
      return true;
    }
    return ParseNumber(out);
  }
  bool AtEnd() {
    Ws();
    return p_ == t_.size();
  }
  std::string error;

 private:
  bool Err(const char* m) {
    error = std::string(m) + " at " + std::to_string(p_);
    return false;
  }
  void Ws() {
    while (p_ < t_.size() && (t_[p_] == ' ' || t_[p_] == '\n' ||
                              t_[p_] == '\r' || t_[p_] == '\t')) {
      ++p_;
    }
  }
  bool Lit(std::string_view s) {
    if (t_.substr(p_, s.size()) == s) {
      p_ += s.size();
      return true;
    }
    return false;
  }
  bool ParseNumber(Json* out) {
    size_t start = p_;
    if (p_ < t_.size() && (t_[p_] == '-' || t_[p_] == '+')) ++p_;
    while (p_ < t_.size() &&
           ((t_[p_] >= '0' && t_[p_] <= '9') || t_[p_] == '.' ||
            t_[p_] == 'e' || t_[p_] == 'E' || t_[p_] == '-' || t_[p_] == '+')) {
      ++p_;
    }
    if (p_ == start) return Err("bad token");
    std::string num(t_.substr(start, p_ - start));
    char* end = nullptr;
    double d = std::strtod(num.c_str(), &end);
    if (end == num.c_str()) return Err("bad number");
    *out = Json::Number(d);
    return true;
  }
  bool Hex4(uint32_t* v) {
    if (p_ + 4 > t_.size()) return Err("bad escape");
    uint32_t r = 0;
    for (int k = 0; k < 4; ++k) {
      char c = t_[p_++];
      r <<= 4;
      if (c >= '0' && c <= '9')
        r |= c - '0';
      else if (c >= 'a' && c <= 'f')
        r |= c - 'a' + 10;
      else if (c >= 'A' && c <= 'F')
        r |= c - 'A' + 10;
      else
        return Err("bad hex");
    }
    *v = r;
    return true;
  }
  bool ParseString(std::string* s) {
    ++p_;  // opening quote
    while (p_ < t_.size()) {
      char c = t_[p_++];
      if (c == '"') return true;
      if (c != '\\') {
        s->push_back(c);
        continue;
      }
      if (p_ >= t_.size()) break;
      char e = t_[p_++];
      switch (e) {
        case '"':
          s->push_back('"');
          break;
        case '\\':
          s->push_back('\\');
          break;
        case '/':
          s->push_back('/');
          break;
        case 'b':
          s->push_back('\b');
          break;
        case 'f':
          s->push_back('\f');
          break;
        case 'n':
          s->push_back('\n');
          break;
        case 'r':
          s->push_back('\r');
          break;
        case 't':
          s->push_back('\t');
          break;
        case 'u': {
          uint32_t cp;
          if (!Hex4(&cp)) return false;
          if (cp >= 0xD800 && cp <= 0xDBFF && p_ + 1 < t_.size() &&
              t_[p_] == '\\' && t_[p_ + 1] == 'u') {
            p_ += 2;
            uint32_t lo;
            if (!Hex4(&lo)) return false;
            if (lo >= 0xDC00 && lo <= 0xDFFF) {
              cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
            } else {
              *s += CodepointToUtf8(0xFFFD);
              cp = lo;
            }
          }
          if (cp >= 0xD800 && cp <= 0xDFFF) cp = 0xFFFD;
          *s += CodepointToUtf8(cp);
          break;
        }
        default:
          return Err("bad escape");
      }
    }
    return Err("unterminated string");
  }
  bool ParseArray(Json* out, int depth) {
    ++p_;
    *out = Json::Array();
    Ws();
    if (p_ < t_.size() && t_[p_] == ']') {
      ++p_;
      return true;
    }
    while (true) {
      Json v;
      if (!ParseValue(&v, depth + 1)) return false;
      out->Push(std::move(v));
      Ws();
      if (p_ >= t_.size()) return Err("unterminated array");
      if (t_[p_] == ',') {
        ++p_;
        continue;
      }
      if (t_[p_] == ']') {
        ++p_;
        return true;
      }
      return Err("expected , or ]");
    }
  }
  bool ParseObject(Json* out, int depth) {
    ++p_;
    *out = Json::Object();
    Ws();
    if (p_ < t_.size() && t_[p_] == '}') {
      ++p_;
      return true;
    }
    while (true) {
      Ws();
      if (p_ >= t_.size() || t_[p_] != '"') return Err("expected key");
      std::string key;
      if (!ParseString(&key)) return false;
      Ws();
      if (p_ >= t_.size() || t_[p_] != ':') return Err("expected :");
      ++p_;
      Json v;
      if (!ParseValue(&v, depth + 1)) return false;
      out->Set(std::move(key), std::move(v));
      Ws();
      if (p_ >= t_.size()) return Err("unterminated object");
      if (t_[p_] == ',') {
        ++p_;
        continue;
      }
      if (t_[p_] == '}') {
        ++p_;
        return true;
      }
      return Err("expected , or }");
    }
  }

  std::string_view t_;
  size_t p_ = 0;
};

}  // namespace

Json Json::Bool(bool b) {
  Json j;
  j.type_ = Type::kBool;
  j.bool_ = b;
  return j;
}
Json Json::Number(double d) {
  Json j;
  j.type_ = Type::kNumber;
  j.number_ = d;
  return j;
}
Json Json::String(std::string s) {
  Json j;
  j.type_ = Type::kString;
  j.string_ = std::move(s);
  return j;
}
Json Json::Array() {
  Json j;
  j.type_ = Type::kArray;
  return j;
}
Json Json::Object() {
  Json j;
  j.type_ = Type::kObject;
  return j;
}

bool Json::AsBool(bool def) const {
  if (type_ == Type::kBool) return bool_;
  if (type_ == Type::kNumber) return number_ != 0;
  return def;
}
double Json::AsDouble(double def) const {
  return type_ == Type::kNumber ? number_ : def;
}
int64_t Json::AsInt(int64_t def) const {
  if (type_ != Type::kNumber || !std::isfinite(number_)) return def;
  if (number_ >= 9.2e18) return INT64_MAX;
  if (number_ <= -9.2e18) return INT64_MIN;
  return static_cast<int64_t>(number_);
}
const std::string& Json::AsString() const {
  return type_ == Type::kString ? string_ : EmptyString();
}
size_t Json::size() const {
  if (type_ == Type::kArray) return array_.size();
  if (type_ == Type::kObject) return object_.size();
  return 0;
}
const Json& Json::operator[](size_t i) const {
  return (type_ == Type::kArray && i < array_.size()) ? array_[i] : NullJson();
}
Json& Json::Push(Json v) {
  if (type_ != Type::kArray) *this = Array();
  array_.push_back(std::move(v));
  return array_.back();
}
bool Json::Has(std::string_view key) const {
  return type_ == Type::kObject && object_.count(std::string(key)) > 0;
}
const Json& Json::Get(std::string_view key) const {
  if (type_ != Type::kObject) return NullJson();
  auto it = object_.find(std::string(key));
  return it == object_.end() ? NullJson() : it->second;
}
Json& Json::Set(std::string key, Json v) {
  if (type_ != Type::kObject) *this = Object();
  Json& slot = object_[std::move(key)];
  slot = std::move(v);
  return slot;
}

std::string Json::Dump() const {
  std::string out;
  DumpTo(&out);
  return out;
}

void Json::DumpTo(std::string* out) const {
  switch (type_) {
    case Type::kNull:
      *out += "null";
      break;
    case Type::kBool:
      *out += bool_ ? "true" : "false";
      break;
    case Type::kNumber: {
      if (!std::isfinite(number_)) {
        *out += "0";
      } else if (number_ == std::floor(number_) &&
                 std::fabs(number_) < 9.0e15) {
        *out += std::to_string(static_cast<int64_t>(number_));
      } else {
        char buf[32];
        std::snprintf(buf, sizeof(buf), "%.9g", number_);
        *out += buf;
      }
      break;
    }
    case Type::kString:
      EscapeTo(string_, out);
      break;
    case Type::kArray: {
      out->push_back('[');
      bool first = true;
      for (const Json& v : array_) {
        if (!first) out->push_back(',');
        first = false;
        v.DumpTo(out);
      }
      out->push_back(']');
      break;
    }
    case Type::kObject: {
      out->push_back('{');
      bool first = true;
      for (const auto& [k, v] : object_) {
        if (!first) out->push_back(',');
        first = false;
        EscapeTo(k, out);
        out->push_back(':');
        v.DumpTo(out);
      }
      out->push_back('}');
      break;
    }
  }
}

bool Json::Parse(std::string_view text, Json* out, std::string* error) {
  Parser p(text);
  Json v;
  if (!p.ParseValue(&v, 0)) {
    if (error) *error = p.error;
    return false;
  }
  if (!p.AtEnd()) {
    if (error) *error = "trailing characters";
    return false;
  }
  *out = std::move(v);
  return true;
}

std::string Base64Encode(const uint8_t* data, size_t size) {
  static constexpr char kTab[] =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve((size + 2) / 3 * 4);
  size_t i = 0;
  for (; i + 2 < size; i += 3) {
    uint32_t v = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    out.push_back(kTab[(v >> 18) & 63]);
    out.push_back(kTab[(v >> 12) & 63]);
    out.push_back(kTab[(v >> 6) & 63]);
    out.push_back(kTab[v & 63]);
  }
  if (i < size) {
    uint32_t v = data[i] << 16;
    if (i + 1 < size) v |= data[i + 1] << 8;
    out.push_back(kTab[(v >> 18) & 63]);
    out.push_back(kTab[(v >> 12) & 63]);
    out.push_back(i + 1 < size ? kTab[(v >> 6) & 63] : '=');
    out.push_back('=');
  }
  return out;
}

bool Base64Decode(std::string_view text, std::vector<uint8_t>* out) {
  out->clear();
  uint32_t acc = 0;
  int bits = 0;
  for (char c : text) {
    int v;
    if (c >= 'A' && c <= 'Z')
      v = c - 'A';
    else if (c >= 'a' && c <= 'z')
      v = c - 'a' + 26;
    else if (c >= '0' && c <= '9')
      v = c - '0' + 52;
    else if (c == '+' || c == '-')
      v = 62;
    else if (c == '/' || c == '_')
      v = 63;
    else if (c == '=' || c == '\n' || c == '\r' || c == ' ')
      continue;
    else
      return false;
    acc = (acc << 6) | static_cast<uint32_t>(v);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out->push_back(static_cast<uint8_t>((acc >> bits) & 0xFF));
    }
  }
  return true;
}

}  // namespace wa2
