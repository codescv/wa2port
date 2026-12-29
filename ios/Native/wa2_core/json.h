// Copyright 2026 Google LLC
//
// Minimal, dependency-free JSON value + parser/serializer used for save
// slots, global system data (`9999.bnr` progression flags) and AI-pack meta.

#ifndef WA2PORT_CORE_JSON_H_
#define WA2PORT_CORE_JSON_H_

#include <cstdint>
#include <map>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

namespace wa2 {

class Json {
 public:
  enum class Type { kNull, kBool, kNumber, kString, kArray, kObject };

  Json() = default;
  static Json Null() { return Json(); }
  static Json Bool(bool b);
  static Json Number(double d);
  static Json Int(int64_t v) { return Number(static_cast<double>(v)); }
  static Json String(std::string s);
  static Json Array();
  static Json Object();

  Type type() const { return type_; }
  bool is_null() const { return type_ == Type::kNull; }
  bool is_object() const { return type_ == Type::kObject; }
  bool is_array() const { return type_ == Type::kArray; }
  bool is_string() const { return type_ == Type::kString; }
  bool is_number() const { return type_ == Type::kNumber; }

  bool AsBool(bool def = false) const;
  double AsDouble(double def = 0) const;
  int64_t AsInt(int64_t def = 0) const;
  const std::string& AsString() const;  // "" when not a string

  // Arrays.
  size_t size() const;
  const Json& operator[](size_t i) const;
  Json& Push(Json v);
  const std::vector<Json>& items() const { return array_; }

  // Objects (key order preserved by std::map sort; deterministic output).
  bool Has(std::string_view key) const;
  const Json& Get(std::string_view key) const;  // Null() when absent
  Json& Set(std::string key, Json v);
  const std::map<std::string, Json>& fields() const { return object_; }

  std::string Dump() const;
  static bool Parse(std::string_view text, Json* out, std::string* error);

 private:
  void DumpTo(std::string* out) const;
  Type type_ = Type::kNull;
  bool bool_ = false;
  double number_ = 0;
  std::string string_;
  std::vector<Json> array_;
  std::map<std::string, Json> object_;
};

// Base64 (RFC 4648) for read-tracker bitsets and thumbnails.
std::string Base64Encode(const uint8_t* data, size_t size);
bool Base64Decode(std::string_view text, std::vector<uint8_t>* out);

}  // namespace wa2

#endif  // WA2PORT_CORE_JSON_H_
