#!/usr/bin/env python3
"""Deterministic Xcode project generator (objectVersion 77, stdlib only).

Reads tools/xcodeproj_spec.json and emits <AppName>.xcodeproj/.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import re
import sys

BARE_RE = re.compile(r"^[A-Za-z0-9_./$]+$")


def oid(key: str) -> str:
  return hashlib.sha256(key.encode("utf-8")).hexdigest()[:24].upper()


def q(val: str) -> str:
  if val and BARE_RE.match(val):
    return val
  escaped = val.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")
  return f'"{escaped}"'


def fmt_value(val, indent: int = 0) -> str:
  pad = "\t" * indent
  if isinstance(val, list):
    lines = ["("]
    for item in val:
      if isinstance(item, tuple):
        lines.append(f"{pad}\t{q(item[0])} /* {item[1]} */,")
      else:
        lines.append(f"{pad}\t{q(str(item))},")
    lines.append(f"{pad})")
    return "\n".join(lines)
  if isinstance(val, dict):
    lines = ["{"]
    for k, v in val.items():
      if isinstance(v, (dict, list)):
        lines.append(f"{pad}\t{q(k)} = {fmt_value(v, indent + 1)};")
      elif isinstance(v, tuple):
        lines.append(f"{pad}\t{q(k)} = {q(v[0])} /* {v[1]} */;")
      else:
        lines.append(f"{pad}\t{q(k)} = {q(str(v))};")
    lines.append(f"{pad}}}")
    return "\n".join(lines)
  if isinstance(val, tuple):
    return f"{q(val[0])} /* {val[1]} */"
  return q(str(val))


def last_known_file_type(path: str) -> str:
  if path.endswith(".c"):
    return "sourcecode.c.c"
  if path.endswith(".cc") or path.endswith(".cpp"):
    return "sourcecode.cpp.cpp"
  if path.endswith(".m"):
    return "sourcecode.c.objc"
  if path.endswith(".mm"):
    return "sourcecode.cpp.objcpp"
  if path.endswith(".h"):
    return "sourcecode.c.h"
  if path.endswith(".xcconfig"):
    return "text.xcconfig"
  if path.endswith(".plist"):
    return "text.plist.xml"
  if path.endswith(".tsv"):
    return "text.tab-separated-values"
  return "file"


def generate(ios_dir: Path) -> None:
  spec_path = ios_dir / "tools/xcodeproj_spec.json"
  spec = json.loads(spec_path.read_text(encoding="utf-8"))
  app_name: str = spec["app_name"]

  # Verify all referenced files exist on disk before generating.
  for rel in (
      [spec["xcconfig"], spec["info_plist"], spec["bridging_header"]]
      + spec["bundle_resources"]
      + [s for lib in spec["static_libs"] for s in lib["srcs"]]
  ):
    if not (ios_dir / rel).is_file():
      raise FileNotFoundError(f"Missing file referenced by spec: {ios_dir / rel}")

  sections: dict[str, list[tuple[str, str, dict]]] = {}

  def add(isa: str, key: str, comment: str, body: dict) -> str:
    obj_id = oid(key)
    entry = {"isa": isa}
    entry.update(body)
    sections.setdefault(isa, []).append((obj_id, comment, entry))
    return obj_id

  # Helper for nested PBXGroups by directory path relative to ios_dir.
  group_ids: dict[str, str] = {}
  group_children: dict[str, list[tuple[str, str]]] = {}

  def ensure_group(rel_dir: str) -> str:
    if rel_dir in group_ids:
      return group_ids[rel_dir]
    parts = Path(rel_dir).parts
    name = parts[-1]
    gid = oid(f"group:{rel_dir}")
    group_ids[rel_dir] = gid
    group_children[rel_dir] = []
    if len(parts) > 1:
      parent_rel = str(Path(*parts[:-1]))
      ensure_group(parent_rel)
      group_children[parent_rel].append((gid, name))
    return gid

  def add_file_ref(rel_path: str) -> str:
    p = Path(rel_path)
    parent_rel = str(p.parent)
    ensure_group(parent_rel)
    fid = add(
        "PBXFileReference",
        f"fileref:{rel_path}",
        p.name,
        {
            "lastKnownFileType": last_known_file_type(rel_path),
            "path": p.name,
            "sourceTree": "<group>",
        },
    )
    group_children[parent_rel].append((fid, p.name))
    return fid

  # Config files.
  xcconfig_id = add_file_ref(spec["xcconfig"])
  add_file_ref(spec["info_plist"])
  add_file_ref(spec["bridging_header"])

  # BundleResources.
  bundle_res_build_files: list[tuple[str, str]] = []
  for rel in spec["bundle_resources"]:
    fid = add_file_ref(rel)
    name = Path(rel).name
    bfid = add(
        "PBXBuildFile",
        f"buildfile:res:{rel}",
        f"{name} in Resources",
        {"fileRef": (fid, name)},
    )
    bundle_res_build_files.append((bfid, f"{name} in Resources"))

  # Synchronized root group for Swift + Assets.xcassets.
  sync_root_id = add(
      "PBXFileSystemSynchronizedRootGroup",
      f"syncroot:{app_name}",
      app_name,
      {
          "path": app_name,
          "sourceTree": "<group>",
      },
  )

  # Products group entries.
  products_children: list[tuple[str, str]] = []
  lib_product_refs: dict[str, str] = {}
  lib_target_ids: dict[str, str] = {}

  app_product_id = add(
      "PBXFileReference",
      f"product:{app_name}.app",
      f"{app_name}.app",
      {
          "explicitFileType": "wrapper.application",
          "includeInIndex": 0,
          "path": f"{app_name}.app",
          "sourceTree": "BUILT_PRODUCTS_DIR",
      },
  )
  products_children.append((app_product_id, f"{app_name}.app"))

  # Pre-allocate static lib target IDs and product refs for dependency wiring.
  for lib in spec["static_libs"]:
    lname = lib["name"]
    lib_target_ids[lname] = oid(f"target:{lname}")
    pref = add(
        "PBXFileReference",
        f"product:lib{lname}.a",
        f"lib{lname}.a",
        {
            "explicitFileType": "archive.ar",
            "includeInIndex": 0,
            "path": f"lib{lname}.a",
            "sourceTree": "BUILT_PRODUCTS_DIR",
        },
    )
    lib_product_refs[lname] = pref
    products_children.append((pref, f"lib{lname}.a"))

  # Project root object ID (needed by containerItemProxy).
  project_id = oid("project:root")

  def make_target_dep(owner_name: str, dep_name: str) -> tuple[str, str]:
    dep_tid = lib_target_ids[dep_name]
    proxy_id = add(
        "PBXContainerItemProxy",
        f"proxy:{owner_name}->{dep_name}",
        "PBXContainerItemProxy",
        {
            "containerPortal": (project_id, "Project object"),
            "proxyType": 1,
            "remoteGlobalIDString": dep_tid,
            "remoteInfo": dep_name,
        },
    )
    dep_id = add(
        "PBXTargetDependency",
        f"dep:{owner_name}->{dep_name}",
        "PBXTargetDependency",
        {
            "target": (dep_tid, dep_name),
            "targetProxy": (proxy_id, "PBXContainerItemProxy"),
        },
    )
    return (dep_id, "PBXTargetDependency")

  # Emit static library targets.
  all_target_refs: list[tuple[str, str]] = []
  target_attributes: dict[str, dict] = {}
  for lib in spec["static_libs"]:
    lname = lib["name"]
    src_build_files: list[tuple[str, str]] = []
    for rel in lib["srcs"]:
      fid = add_file_ref(rel)
      name = Path(rel).name
      bfid = add(
          "PBXBuildFile",
          f"buildfile:{lname}:{rel}",
          f"{name} in Sources",
          {"fileRef": (fid, name)},
      )
      src_build_files.append((bfid, f"{name} in Sources"))

    src_phase_id = add(
        "PBXSourcesBuildPhase",
        f"phase:sources:{lname}",
        "Sources",
        {
            "buildActionMask": 2147483647,
            "files": src_build_files,
            "runOnlyForDeploymentPostprocessing": 0,
        },
    )
    deps = [make_target_dep(lname, d) for d in lib["deps"]]

    base_settings = {
        "IPHONEOS_DEPLOYMENT_TARGET": "17.0",
        "PRODUCT_NAME": "$(TARGET_NAME)",
        "SKIP_INSTALL": "YES",
        "SUPPORTED_PLATFORMS": "iphoneos iphonesimulator",
        "SUPPORTS_MACCATALYST": "NO",
        "SUPPORTS_MAC_DESIGNED_FOR_IPHONE_IPAD": "NO",
    }
    base_settings.update(lib["build_settings"])

    dbg_settings = dict(base_settings)
    rel_settings = dict(base_settings)
    rel_settings.setdefault("GCC_OPTIMIZATION_LEVEL", "2")

    dbg_cfg = add(
        "XCBuildConfiguration",
        f"cfg:{lname}:Debug",
        "Debug",
        {"buildSettings": dbg_settings, "name": "Debug"},
    )
    rel_cfg = add(
        "XCBuildConfiguration",
        f"cfg:{lname}:Release",
        "Release",
        {"buildSettings": rel_settings, "name": "Release"},
    )
    cfg_list = add(
        "XCConfigurationList",
        f"cfglist:{lname}",
        f'Build configuration list for PBXNativeTarget "{lname}"',
        {
            "buildConfigurations": [(dbg_cfg, "Debug"), (rel_cfg, "Release")],
            "defaultConfigurationIsVisible": 0,
            "defaultConfigurationName": "Release",
        },
    )
    tid = add(
        "PBXNativeTarget",
        f"target:{lname}",
        lname,
        {
            "buildConfigurationList": (
                cfg_list,
                f'Build configuration list for PBXNativeTarget "{lname}"',
            ),
            "buildPhases": [(src_phase_id, "Sources")],
            "buildRules": [],
            "dependencies": deps,
            "name": lname,
            "productName": lname,
            "productReference": (lib_product_refs[lname], f"lib{lname}.a"),
            "productType": "com.apple.product-type.library.static",
        },
    )
    all_target_refs.append((tid, lname))
    target_attributes[tid] = {"CreatedOnToolsVersion": "16.0"}

  # App target linking all static libraries.
  app_fw_files: list[tuple[str, str]] = []
  app_deps: list[tuple[str, str]] = []
  for lib in spec["static_libs"]:
    lname = lib["name"]
    pref = lib_product_refs[lname]
    bfid = add(
        "PBXBuildFile",
        f"buildfile:link:{lname}",
        f"lib{lname}.a in Frameworks",
        {"fileRef": (pref, f"lib{lname}.a")},
    )
    app_fw_files.append((bfid, f"lib{lname}.a in Frameworks"))
    app_deps.append(make_target_dep(app_name, lname))

  check_spec = spec["check_script"]
  check_phase_id = add(
      "PBXShellScriptBuildPhase",
      f"phase:check:{app_name}",
      check_spec["name"],
      {
          "alwaysOutOfDate": 1,
          "buildActionMask": 2147483647,
          "files": [],
          "inputFileListPaths": [],
          "inputPaths": [],
          "name": check_spec["name"],
          "outputFileListPaths": [],
          "outputPaths": [],
          "runOnlyForDeploymentPostprocessing": 0,
          "shellPath": "/bin/sh",
          "shellScript": check_spec["script"],
          "showEnvVarsInLog": 0,
      },
  )
  app_src_phase_id = add(
      "PBXSourcesBuildPhase",
      f"phase:sources:{app_name}",
      "Sources",
      {
          "buildActionMask": 2147483647,
          "files": [],
          "runOnlyForDeploymentPostprocessing": 0,
      },
  )
  app_fw_phase_id = add(
      "PBXFrameworksBuildPhase",
      f"phase:frameworks:{app_name}",
      "Frameworks",
      {
          "buildActionMask": 2147483647,
          "files": app_fw_files,
          "runOnlyForDeploymentPostprocessing": 0,
      },
  )
  app_res_phase_id = add(
      "PBXResourcesBuildPhase",
      f"phase:resources:{app_name}",
      "Resources",
      {
          "buildActionMask": 2147483647,
          "files": bundle_res_build_files,
          "runOnlyForDeploymentPostprocessing": 0,
      },
  )

  other_ldflags = ["$(inherited)"] + list(spec["extra_ldflags"])
  for fw in spec["frameworks"]:
    other_ldflags.extend(["-framework", fw])

  app_settings = {
      "ASSETCATALOG_COMPILER_APPICON_NAME": "AppIcon",
      "CODE_SIGN_STYLE": "Automatic",
      "ENABLE_USER_SCRIPT_SANDBOXING": "NO",
      "GENERATE_INFOPLIST_FILE": "NO",
      "INFOPLIST_FILE": spec["info_plist"],
      "LD_RUNPATH_SEARCH_PATHS": [
          "$(inherited)",
          "@executable_path/Frameworks",
      ],
      "OTHER_LDFLAGS": other_ldflags,
      "PRODUCT_NAME": app_name,
      "SUPPORTED_PLATFORMS": "iphoneos iphonesimulator",
      "SUPPORTS_MACCATALYST": "NO",
      "SUPPORTS_MAC_DESIGNED_FOR_IPHONE_IPAD": "NO",
      "SWIFT_EMIT_LOC_STRINGS": "NO",
      "SWIFT_OBJC_BRIDGING_HEADER": spec["bridging_header"],
      "SWIFT_VERSION": spec["swift_version"],
      "TARGETED_DEVICE_FAMILY": "1,2",
  }

  app_dbg_cfg = add(
      "XCBuildConfiguration",
      f"cfg:{app_name}:Debug",
      "Debug",
      {
          "baseConfigurationReference": (
              xcconfig_id,
              Path(spec["xcconfig"]).name,
          ),
          "buildSettings": dict(app_settings),
          "name": "Debug",
      },
  )
  app_rel_cfg = add(
      "XCBuildConfiguration",
      f"cfg:{app_name}:Release",
      "Release",
      {
          "baseConfigurationReference": (
              xcconfig_id,
              Path(spec["xcconfig"]).name,
          ),
          "buildSettings": dict(app_settings),
          "name": "Release",
      },
  )
  app_cfg_list = add(
      "XCConfigurationList",
      f"cfglist:{app_name}",
      f'Build configuration list for PBXNativeTarget "{app_name}"',
      {
          "buildConfigurations": [
              (app_dbg_cfg, "Debug"),
              (app_rel_cfg, "Release"),
          ],
          "defaultConfigurationIsVisible": 0,
          "defaultConfigurationName": "Release",
      },
  )
  app_target_id = add(
      "PBXNativeTarget",
      f"target:{app_name}",
      app_name,
      {
          "buildConfigurationList": (
              app_cfg_list,
              f'Build configuration list for PBXNativeTarget "{app_name}"',
          ),
          "buildPhases": [
              (check_phase_id, check_spec["name"]),
              (app_src_phase_id, "Sources"),
              (app_fw_phase_id, "Frameworks"),
              (app_res_phase_id, "Resources"),
          ],
          "buildRules": [],
          "dependencies": app_deps,
          "fileSystemSynchronizedGroups": [(sync_root_id, app_name)],
          "name": app_name,
          "packageProductDependencies": [],
          "productName": app_name,
          "productReference": (app_product_id, f"{app_name}.app"),
          "productType": "com.apple.product-type.application",
      },
  )
  all_target_refs.insert(0, (app_target_id, app_name))
  target_attributes[app_target_id] = {"CreatedOnToolsVersion": "16.0"}

  # Emit nested PBXGroups + Products + Main group.
  top_groups = sorted(r for r in group_ids if len(Path(r).parts) == 1)
  for rel_dir in sorted(group_ids):
    add(
        "PBXGroup",
        f"group:{rel_dir}",
        Path(rel_dir).name,
        {
            "children": sorted(group_children[rel_dir], key=lambda x: x[1]),
            "path": Path(rel_dir).name,
            "sourceTree": "<group>",
        },
    )

  products_gid = add(
      "PBXGroup",
      "group:Products",
      "Products",
      {
          "children": products_children,
          "name": "Products",
          "sourceTree": "<group>",
      },
  )
  main_children = [(sync_root_id, app_name)]
  for tg in top_groups:
    main_children.append((group_ids[tg], tg))
  main_children.append((products_gid, "Products"))
  main_gid = add(
      "PBXGroup",
      "group:main",
      "",
      {
          "children": main_children,
          "sourceTree": "<group>",
      },
  )

  # Project-level build configs.
  proj_dbg = add(
      "XCBuildConfiguration",
      "cfg:project:Debug",
      "Debug",
      {
          "buildSettings": {
              "ALWAYS_SEARCH_USER_PATHS": "NO",
              "CLANG_ENABLE_MODULES": "YES",
              "CLANG_ENABLE_OBJC_ARC": "YES",
              "COPY_PHASE_STRIP": "NO",
              "DEBUG_INFORMATION_FORMAT": "dwarf",
              "ENABLE_STRICT_OBJC_MSGSEND": "YES",
              "ENABLE_TESTABILITY": "YES",
              "GCC_OPTIMIZATION_LEVEL": "0",
              "GCC_PREPROCESSOR_DEFINITIONS": ["DEBUG=1", "$(inherited)"],
              "ONLY_ACTIVE_ARCH": "YES",
              "SDKROOT": "iphoneos",
              "SWIFT_ACTIVE_COMPILATION_CONDITIONS": "DEBUG $(inherited)",
              "SWIFT_OPTIMIZATION_LEVEL": "-Onone",
          },
          "name": "Debug",
      },
  )
  proj_rel = add(
      "XCBuildConfiguration",
      "cfg:project:Release",
      "Release",
      {
          "buildSettings": {
              "ALWAYS_SEARCH_USER_PATHS": "NO",
              "CLANG_ENABLE_MODULES": "YES",
              "CLANG_ENABLE_OBJC_ARC": "YES",
              "COPY_PHASE_STRIP": "NO",
              "DEBUG_INFORMATION_FORMAT": "dwarf-with-dsym",
              "ENABLE_NS_ASSERTIONS": "NO",
              "ENABLE_STRICT_OBJC_MSGSEND": "YES",
              "SDKROOT": "iphoneos",
              "SWIFT_COMPILATION_MODE": "wholemodule",
              "VALIDATE_PRODUCT": "YES",
          },
          "name": "Release",
      },
  )
  proj_cfg_list = add(
      "XCConfigurationList",
      "cfglist:project",
      f'Build configuration list for PBXProject "{app_name}"',
      {
          "buildConfigurations": [(proj_dbg, "Debug"), (proj_rel, "Release")],
          "defaultConfigurationIsVisible": 0,
          "defaultConfigurationName": "Release",
      },
  )
  add(
      "PBXProject",
      "project:root",
      "Project object",
      {
          "attributes": {
              "BuildIndependentTargetsInParallel": 1,
              "LastSwiftUpdateCheck": 1600,
              "LastUpgradeCheck": 1600,
              "TargetAttributes": target_attributes,
          },
          "buildConfigurationList": (
              proj_cfg_list,
              f'Build configuration list for PBXProject "{app_name}"',
          ),
          "developmentRegion": spec["development_region"],
          "hasScannedForEncodings": 0,
          "knownRegions": spec["known_regions"],
          "mainGroup": main_gid,
          "minimizedProjectReferenceProxies": 1,
          "preferredProjectObjectVersion": 77,
          "productRefGroup": (products_gid, "Products"),
          "projectDirPath": "",
          "projectRoot": "",
          "targets": all_target_refs,
      },
  )

  # Serialize pbxproj.
  lines = [
      "// !$*UTF8*$!",
      "{",
      "\tarchiveVersion = 1;",
      "\tclasses = {",
      "\t};",
      "\tobjectVersion = 77;",
      "\tobjects = {",
  ]
  for isa in sorted(sections):
    lines.append("")
    lines.append(f"/* Begin {isa} section */")
    for obj_id, comment, entry in sorted(sections[isa], key=lambda x: x[0]):
      label = f"{obj_id} /* {comment} */" if comment else obj_id
      lines.append(f"\t\t{label} = {fmt_value(entry, indent=2)};")
    lines.append(f"/* End {isa} section */")
  lines.extend([
      "\t};",
      f"\trootObject = {project_id} /* Project object */;",
      "}",
      "",
  ])

  proj_dir = ios_dir / f"{app_name}.xcodeproj"
  proj_dir.mkdir(parents=True, exist_ok=True)
  (proj_dir / "project.pbxproj").write_text("\n".join(lines), encoding="utf-8")

  ws_dir = proj_dir / "project.xcworkspace"
  ws_dir.mkdir(parents=True, exist_ok=True)
  (ws_dir / "contents.xcworkspacedata").write_text(
      '<?xml version="1.0" encoding="UTF-8"?>\n'
      "<Workspace\n"
      '   version = "1.0">\n'
      "   <FileRef\n"
      '      location = "self:">\n'
      "   </FileRef>\n"
      "</Workspace>\n",
      encoding="utf-8",
  )
  ws_shared = ws_dir / "xcshareddata"
  ws_shared.mkdir(parents=True, exist_ok=True)
  (ws_shared / "IDEWorkspaceChecks.plist").write_text(
      '<?xml version="1.0" encoding="UTF-8"?>\n'
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" '
      '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
      '<plist version="1.0">\n'
      "<dict>\n"
      "\t<key>IDEDidComputeMac32BitWarning</key>\n"
      "\t<true/>\n"
      "</dict>\n"
      "</plist>\n",
      encoding="utf-8",
  )

  scheme_dir = proj_dir / "xcshareddata/xcschemes"
  scheme_dir.mkdir(parents=True, exist_ok=True)
  (scheme_dir / f"{app_name}.xcscheme").write_text(
      f"""<?xml version="1.0" encoding="UTF-8"?>
<Scheme
   LastUpgradeVersion = "1600"
   version = "1.7">
   <BuildAction
      parallelizeBuildables = "YES"
      buildImplicitDependencies = "YES">
      <BuildActionEntries>
         <BuildActionEntry
            buildForTesting = "YES"
            buildForRunning = "YES"
            buildForProfiling = "YES"
            buildForArchiving = "YES"
            buildForAnalyzing = "YES">
            <BuildableReference
               BuildableIdentifier = "primary"
               BlueprintIdentifier = "{app_target_id}"
               BuildableName = "{app_name}.app"
               BlueprintName = "{app_name}"
               ReferencedContainer = "container:{app_name}.xcodeproj">
            </BuildableReference>
         </BuildActionEntry>
      </BuildActionEntries>
   </BuildAction>
   <TestAction
      buildConfiguration = "Debug"
      selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB"
      shouldUseLaunchSchemeArgsEnv = "YES">
   </TestAction>
   <LaunchAction
      buildConfiguration = "Debug"
      selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB"
      launchStyle = "0"
      useCustomWorkingDirectory = "NO"
      ignoresPersistentStateOnLaunch = "NO"
      debugDocumentVersioning = "YES"
      debugServiceExtension = "internal"
      allowLocationSimulation = "YES">
      <BuildableProductRunnable
         runnableDebuggingMode = "0">
         <BuildableReference
            BuildableIdentifier = "primary"
            BlueprintIdentifier = "{app_target_id}"
            BuildableName = "{app_name}.app"
            BlueprintName = "{app_name}"
            ReferencedContainer = "container:{app_name}.xcodeproj">
         </BuildableReference>
      </BuildableProductRunnable>
   </LaunchAction>
   <ProfileAction
      buildConfiguration = "Release"
      shouldUseLaunchSchemeArgsEnv = "YES"
      savedToolIdentifier = ""
      useCustomWorkingDirectory = "NO"
      debugDocumentVersioning = "YES">
      <BuildableProductRunnable
         runnableDebuggingMode = "0">
         <BuildableReference
            BuildableIdentifier = "primary"
            BlueprintIdentifier = "{app_target_id}"
            BuildableName = "{app_name}.app"
            BlueprintName = "{app_name}"
            ReferencedContainer = "container:{app_name}.xcodeproj">
         </BuildableReference>
      </BuildableProductRunnable>
   </ProfileAction>
   <AnalyzeAction
      buildConfiguration = "Debug">
   </AnalyzeAction>
   <ArchiveAction
      buildConfiguration = "Release"
      revealArchiveInOrganizer = "YES">
   </ArchiveAction>
</Scheme>
""",
      encoding="utf-8",
  )
  print(f"Generated {proj_dir} ({sum(len(v) for v in sections.values())} objects)")


if __name__ == "__main__":
  root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent.parent
  generate(root)
