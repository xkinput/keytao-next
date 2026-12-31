#!/usr/bin/env bash
# KeyTao Linux installer, checker, and uninstaller.
# Designed to run safely via: curl -fsSL https://keytao.rea.ink/install.sh | bash
set -euo pipefail

KEYTAO_RELEASE_API_URL="${KEYTAO_RELEASE_API_URL:-https://keytao.rea.ink/api/install/app-release}"
KEYTAO_CDN_INDEX_URL="${KEYTAO_CDN_INDEX_URL:-https://dl.keytao.rea.ink/releases/app/index.json}"
KEYTAO_INSTALL_SCRIPT_URL="https://keytao.rea.ink/install.sh"
KEYTAO_PKG_NAME="key-tao"
KEYTAO_ROOT="${KEYTAO_ROOT:-}"
_KEYTAO_TMP_DIR=""
_KEYTAO_LANG=""

detect_lang() {
  local loc="${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}"
  case "$loc" in
    zh*|ZH*) printf 'zh\n'; return ;;
  esac
  case "${LANGUAGE:-}" in
    zh*|ZH*) printf 'zh\n'; return ;;
  esac
  printf 'en\n'
}

msg() {
  if [[ -z "$_KEYTAO_LANG" ]]; then
    _KEYTAO_LANG="$(detect_lang)"
  fi
  if [[ "$_KEYTAO_LANG" == "zh" ]]; then
    printf '%s' "$1"
  else
    printf '%s' "$2"
  fi
}

info() {
  printf '%s\n' "$(msg "$1" "$2")"
}

die() {
  printf '%s\n' "$(msg "$1" "$2")" >&2
  exit 1
}

cleanup_tmp() {
  if [[ -n "${_KEYTAO_TMP_DIR:-}" && -d "$_KEYTAO_TMP_DIR" ]]; then
    rm -rf -- "$_KEYTAO_TMP_DIR"
  fi
}

have_cmd() {
  command -v "$1" >/dev/null 2>&1
}

print_usage() {
  if [[ "$(detect_lang)" == "zh" ]]; then
    cat <<EOF
用法: install.sh [选项]

选项:
  (默认)          安装或更新最新正式版 KeyTao
  --alpha         安装或更新最新测试版 KeyTao
  --version VER   安装指定版本
  --check         只读诊断为什么打不出字，不修改系统
  --uninstall     卸载 KeyTao 软件包（保留个人词库和方案）
  -h, --help      显示此帮助信息
EOF
  else
    cat <<EOF
Usage: install.sh [OPTIONS]

Options:
  (default)       Install or update the latest stable KeyTao release
  --alpha         Install or update the latest test (alpha) release
  --version VER   Install a specific version
  --check         Read-only check for common input issues (changes nothing)
  --uninstall     Remove the KeyTao package (keeps user dictionaries and schemes)
  -h, --help      Show this help message
EOF
  fi
}

# Compare dotted numeric versions (returns 0 if $1 < $2).
version_lt() {
  local a="$1" b="$2"
  local IFS='.'
  local -a pa pb
  read -r -a pa <<< "$a"
  read -r -a pb <<< "$b"
  local max="${#pa[@]}"
  if (( ${#pb[@]} > max )); then
    max="${#pb[@]}"
  fi
  local i va vb
  for (( i = 0; i < max; i++ )); do
    va="${pa[i]:-0}"
    vb="${pb[i]:-0}"
    va="${va%%[!0-9]*}"
    vb="${vb%%[!0-9]*}"
    va="${va:-0}"
    vb="${vb:-0}"
    if (( 10#$va < 10#$vb )); then
      return 0
    elif (( 10#$va > 10#$vb )); then
      return 1
    fi
  done
  return 1
}

# Normalize version string for equality comparison across deb/rpm/pacman.
normalize_version() {
  local v="$1"
  v="${v#v}"
  printf '%s' "${v//-/_}"
}

detect_kernel() {
  printf '%s\n' "${KEYTAO_UNAME_S:-$(uname -s)}"
}

detect_arch() {
  local raw="${KEYTAO_UNAME_M:-$(uname -m)}"
  case "$raw" in
    x86_64|amd64) printf 'x64\n' ;;
    aarch64|arm64) printf 'arm64\n' ;;
    *) printf 'unsupported:%s\n' "$raw" ;;
  esac
}

OS_ID=""
OS_ID_LIKE=""
OS_PRETTY_NAME=""

read_os_release() {
  OS_ID=""
  OS_ID_LIKE=""
  OS_PRETTY_NAME=""
  local file=""
  if [[ -r "${KEYTAO_ROOT}/etc/os-release" ]]; then
    file="${KEYTAO_ROOT}/etc/os-release"
  elif [[ -r "${KEYTAO_ROOT}/usr/lib/os-release" ]]; then
    file="${KEYTAO_ROOT}/usr/lib/os-release"
  else
    return 1
  fi
  local line key val
  while IFS= read -r line || [[ -n "$line" ]]; do
    case "$line" in
      ''|'#'*) continue ;;
    esac
    if [[ "$line" != *=* ]]; then
      continue
    fi
    key="${line%%=*}"
    val="${line#*=}"
    val="${val%$'\r'}"
    if [[ "$val" == \"*\" && "$val" == *\" ]]; then
      val="${val#\"}"
      val="${val%\"}"
    elif [[ "$val" == \'*\' && "$val" == *\' ]]; then
      val="${val#\'}"
      val="${val%\'}"
    fi
    case "$key" in
      ID) OS_ID="${val,,}" ;;
      ID_LIKE) OS_ID_LIKE="${val,,}" ;;
      PRETTY_NAME) OS_PRETTY_NAME="$val" ;;
    esac
  done < "$file"
  return 0
}

match_distro_token() {
  case "$1" in
    nixos) printf 'nixos\n' ;;
    debian|ubuntu|linuxmint|pop|elementary|zorin|kali|raspbian|neon|deepin|uos|mx|antix|devuan|pureos|trisquel|lmde|kubuntu|xubuntu|lubuntu)
      printf 'deb\n'
      ;;
    opensuse|opensuse-tumbleweed|opensuse-leap|opensuse-microos|sles|sled|suse)
      printf 'rpm-zypper\n'
      ;;
    fedora|rhel|centos|rocky|almalinux|ol|nobara|ultramarine|mageia|bazzite|silverblue|kinoite)
      printf 'rpm-dnf\n'
      ;;
    arch|archlinux|manjaro|endeavouros|garuda|cachyos|artix|arcolinux|steamos|archarm)
      printf 'arch\n'
      ;;
    alpine)
      printf 'unsupported-musl\n'
      ;;
    *)
      return 1
      ;;
  esac
}

detect_distro_family() {
  if [[ -e "${KEYTAO_ROOT}/etc/NIXOS" ]]; then
    printf 'nixos\n'
    return 0
  fi
  if ! read_os_release; then
    printf 'unknown\n'
    return 0
  fi
  local matched=""
  if [[ -n "$OS_ID" ]]; then
    matched="$(match_distro_token "$OS_ID" || true)"
  fi
  if [[ -z "$matched" && -n "$OS_ID_LIKE" ]]; then
    local tok
    for tok in $OS_ID_LIKE; do
      matched="$(match_distro_token "$tok" || true)"
      if [[ -n "$matched" ]]; then
        break
      fi
    done
  fi
  printf '%s\n' "${matched:-unknown}"
}

detect_host_glibc() {
  if [[ -n "${KEYTAO_GLIBC_VERSION:-}" ]]; then
    printf '%s\n' "$KEYTAO_GLIBC_VERSION"
    return 0
  fi
  local out="" ver=""
  if have_cmd getconf; then
    out="$(getconf GNU_LIBC_VERSION 2>/dev/null || true)"
    if [[ "$out" =~ ([0-9]+\.[0-9]+) ]]; then
      printf '%s\n' "${BASH_REMATCH[1]}"
      return 0
    fi
  fi
  if have_cmd ldd; then
    out="$(ldd --version 2>&1 | head -n 2 || true)"
    if [[ "${out,,}" == *musl* ]]; then
      printf 'musl\n'
      return 0
    fi
    ver="$(printf '%s\n' "$out" | head -n 1 | grep -oE '[0-9]+\.[0-9]+' | tail -n 1 || true)"
    if [[ -n "$ver" ]]; then
      printf '%s\n' "$ver"
      return 0
    fi
  fi
  printf 'unknown\n'
}

print_nixos_instructions() {
  info \
    "检测到 NixOS：请将下面内容加入系统配置，然后运行 sudo nixos-rebuild switch：" \
    "NixOS detected: add the following to your system configuration, then run sudo nixos-rebuild switch:"
  cat <<'EOF'

# flake.nix (inputs):
keytao-app.url = "github:xkinput/keytao-app";

# configuration.nix:
{ inputs, ... }: {
  imports = [ inputs.keytao-app.nixosModules.default ];
  services.keytao-app.enable = true;
}
EOF
  info \
    "临时试运行可执行：nix run github:xkinput/keytao-app" \
    "To try without changing system config: nix run github:xkinput/keytao-app"
}

is_trusted_url() {
  local u="$1"
  case "$u" in
    https://dl.keytao.rea.ink/*|https://github.com/xkinput/keytao-app/*)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

# Parse /api/install/app-release or CDN index.json and emit:
#   version<TAB>url<TAB>fallback_url<TAB>sha256<TAB>min_glibc
# Modes:
#   app-release <channel: stable|alpha|version> <arch: x64|arm64> <format: deb|rpm> [requested_version]
#   cdn-index   <requested_version>             <arch: x64|arm64> <format: deb|rpm>
parse_release_json() {
  local source_kind="$1"
  local selector="$2"
  local arch="$3"
  local pkg_format="$4"
  local req_ver="${5:-}"
  local json_file="$6"
  local forced="${KEYTAO_JSON_PARSER:-}"

  if [[ "$forced" != "awk" && "$forced" != "jq" ]] && have_cmd python3; then
    python3 - "$source_kind" "$selector" "$arch" "$pkg_format" "$req_ver" "$json_file" <<'PY'
import json, sys

source_kind, selector, arch, pkg_format, req_ver, json_file = sys.argv[1:7]
with open(json_file, 'r', encoding='utf-8') as f:
    data = json.load(f)

def clean(v):
    return '' if v is None else str(v).replace('\t', ' ').replace('\n', ' ').strip()

if source_kind == 'app-release':
    candidates = []
    if selector in ('stable', 'alpha'):
        rel = data.get(selector)
        if isinstance(rel, dict):
            candidates.append(rel)
    else:
        for ch in ('stable', 'alpha'):
            rel = data.get(ch)
            if isinstance(rel, dict) and clean(rel.get('version')) == req_ver:
                candidates.append(rel)
                break
    for rel in candidates:
        version = clean(rel.get('version'))
        linux_items = (rel.get('platforms') or {}).get('linux') or []
        for item in linux_items:
            if not isinstance(item, dict):
                continue
            if item.get('arch') == arch and item.get('format') == pkg_format:
                min_glibc = clean(item.get('minGlibc') or item.get('min_glibc') or rel.get('minGlibc') or rel.get('min_glibc'))
                print('|'.join([
                    version,
                    clean(item.get('url')),
                    clean(item.get('fallbackUrl')),
                    clean(item.get('sha256')),
                    min_glibc,
                ]))
                sys.exit(0)
    sys.exit(1)

if source_kind == 'cdn-index':
    tag = 'v' + req_ver
    expected_name = f'keytao-app-{req_ver}-linux-{arch}.{pkg_format}'
    cdn_base = 'https://dl.keytao.rea.ink'
    for rel in data.get('releases') or []:
        if not isinstance(rel, dict):
            continue
        if rel.get('runtime') not in (None, 'flutter'):
            continue
        if rel.get('tag') != tag:
            continue
        for asset in rel.get('assets') or []:
            if not isinstance(asset, dict):
                continue
            if asset.get('name') == expected_name:
                url = clean(asset.get('url')) or f'{cdn_base}/releases/app/{tag}/{expected_name}'
                fallback = clean(asset.get('fallbackUrl')) or f'https://github.com/xkinput/keytao-app/releases/download/{tag}/{expected_name}'
                min_glibc = clean(asset.get('minGlibc') or asset.get('min_glibc') or rel.get('minGlibc') or rel.get('min_glibc'))
                print('|'.join([req_ver, url, fallback, clean(asset.get('sha256')), min_glibc]))
                sys.exit(0)
    sys.exit(1)

sys.exit(2)
PY
    return $?
  fi

  if [[ "$forced" != "awk" ]] && have_cmd jq; then
    if [[ "$source_kind" == "app-release" ]]; then
      if [[ "$selector" == "stable" || "$selector" == "alpha" ]]; then
        jq -er --arg ch "$selector" --arg arch "$arch" --arg fmt "$pkg_format" '
          .[$ch] as $rel |
          ($rel.platforms.linux // [])[] |
          select(.arch == $arch and .format == $fmt) |
          [($rel.version // ""), (.url // ""), (.fallbackUrl // ""), (.sha256 // ""), (.minGlibc // .min_glibc // $rel.minGlibc // $rel.min_glibc // "")] |
          join("|")
        ' "$json_file" | head -n 1
      else
        jq -er --arg ver "$req_ver" --arg arch "$arch" --arg fmt "$pkg_format" '
          (.stable, .alpha) | select(. != null and .version == $ver) as $rel |
          ($rel.platforms.linux // [])[] |
          select(.arch == $arch and .format == $fmt) |
          [($rel.version // ""), (.url // ""), (.fallbackUrl // ""), (.sha256 // ""), (.minGlibc // .min_glibc // $rel.minGlibc // $rel.min_glibc // "")] |
          join("|")
        ' "$json_file" | head -n 1
      fi
      return $?
    elif [[ "$source_kind" == "cdn-index" ]]; then
      local tag="v${req_ver}"
      local expected_name="keytao-app-${req_ver}-linux-${arch}.${pkg_format}"
      jq -er --arg tag "$tag" --arg ver "$req_ver" --arg name "$expected_name" '
        (.releases // [])[] |
        select((.runtime == null or .runtime == "flutter") and .tag == $tag) as $rel |
        ($rel.assets // [])[] |
        select(.name == $name) |
        [
          $ver,
          (.url // ("https://dl.keytao.rea.ink/releases/app/" + $tag + "/" + $name)),
          (.fallbackUrl // ("https://github.com/xkinput/keytao-app/releases/download/" + $tag + "/" + $name)),
          (.sha256 // ""),
          (.minGlibc // .min_glibc // $rel.minGlibc // $rel.min_glibc // "")
        ] |
        join("|")
      ' "$json_file" | head -n 1
      return $?
    fi
  fi

  # Pure awk fallback (works in minimal containers without python3 or jq).
  awk -v source_kind="$source_kind" \
      -v selector="$selector" \
      -v arch="$arch" \
      -v fmt="$pkg_format" \
      -v req_ver="$req_ver" '
    function get_str(obj, key,    pat, rest, pos) {
      pat = "\"" key "\"[[:space:]]*:[[:space:]]*\""
      if (match(obj, pat)) {
        rest = substr(obj, RSTART + RLENGTH)
        pos = index(rest, "\"")
        if (pos > 0) return substr(rest, 1, pos - 1)
      }
      return ""
    }
    BEGIN {
      content = ""
    }
    { content = content $0 " " }
    END {
      if (source_kind == "app-release") {
        # Split stable and alpha sections if present
        s_pos = index(content, "\"stable\"")
        a_pos = index(content, "\"alpha\"")
        n_sec = 0
        if (selector == "stable" && s_pos > 0) {
          sec[++n_sec] = (a_pos > s_pos) ? substr(content, s_pos, a_pos - s_pos) : substr(content, s_pos)
        } else if (selector == "alpha" && a_pos > 0) {
          sec[++n_sec] = (s_pos > a_pos) ? substr(content, a_pos, s_pos - a_pos) : substr(content, a_pos)
        } else if (selector == "version") {
          if (s_pos > 0) sec[++n_sec] = (a_pos > s_pos) ? substr(content, s_pos, a_pos - s_pos) : substr(content, s_pos)
          if (a_pos > 0) sec[++n_sec] = (s_pos > a_pos) ? substr(content, a_pos, s_pos - a_pos) : substr(content, a_pos)
        }
        for (si = 1; si <= n_sec; si++) {
          chunk = sec[si]
          ver = get_str(chunk, "version")
          if (selector == "version" && ver != req_ver) continue
          rel_glibc = get_str(chunk, "minGlibc")
          if (rel_glibc == "") rel_glibc = get_str(chunk, "min_glibc")
          l_pos = index(chunk, "\"linux\"")
          if (l_pos == 0) continue
          l_chunk = substr(chunk, l_pos)
          n = split(l_chunk, parts, "{")
          for (i = 2; i <= n; i++) {
            obj = parts[i]
            endp = index(obj, "}")
            if (endp > 0) obj = substr(obj, 1, endp - 1)
            if (get_str(obj, "platform") != "linux") continue
            if (get_str(obj, "arch") == arch && get_str(obj, "format") == fmt) {
              mg = get_str(obj, "minGlibc")
              if (mg == "") mg = get_str(obj, "min_glibc")
              if (mg == "") mg = rel_glibc
              printf "%s|%s|%s|%s|%s\n", ver, get_str(obj, "url"), get_str(obj, "fallbackUrl"), get_str(obj, "sha256"), mg
              exit 0
            }
          }
        }
        exit 1
      } else if (source_kind == "cdn-index") {
        target_tag = "v" req_ver
        expected_name = "keytao-app-" req_ver "-linux-" arch "." fmt
        n = split(content, rels, "\"tag\"")
        for (i = 2; i <= n; i++) {
          chunk = "\"tag\"" rels[i]
          if (get_str(chunk, "tag") != target_tag) continue
          rt = get_str(chunk, "runtime")
          if (rt != "" && rt != "flutter") continue
          rel_glibc = get_str(chunk, "minGlibc")
          if (rel_glibc == "") rel_glibc = get_str(chunk, "min_glibc")
          m = split(chunk, objs, "{")
          for (j = 2; j <= m; j++) {
            obj = objs[j]
            endp = index(obj, "}")
            if (endp > 0) obj = substr(obj, 1, endp - 1)
            if (get_str(obj, "name") == expected_name) {
              u = get_str(obj, "url")
              if (u == "") u = "https://dl.keytao.rea.ink/releases/app/" target_tag "/" expected_name
              fb = get_str(obj, "fallbackUrl")
              if (fb == "") fb = "https://github.com/xkinput/keytao-app/releases/download/" target_tag "/" expected_name
              mg = get_str(obj, "minGlibc")
              if (mg == "") mg = get_str(obj, "min_glibc")
              if (mg == "") mg = rel_glibc
              printf "%s|%s|%s|%s|%s\n", req_ver, u, fb, get_str(obj, "sha256"), mg
              exit 0
            }
          }
        }
        exit 1
      }
      exit 2
    }
  ' "$json_file"
}

compute_sha256() {
  local file="$1"
  if have_cmd sha256sum; then
    sha256sum -- "$file" | awk '{print tolower($1)}'
  elif have_cmd shasum; then
    shasum -a 256 -- "$file" | awk '{print tolower($1)}'
  else
    die \
      "缺少 sha256sum 或 shasum，无法校验安装包完整性。" \
      "Missing sha256sum or shasum; cannot verify package integrity."
  fi
}

extract_max_glibc_from_text() {
  local text="$1"
  local max="" ver
  while IFS= read -r ver; do
    [[ -n "$ver" ]] || continue
    if [[ -z "$max" ]] || version_lt "$max" "$ver"; then
      max="$ver"
    fi
  done <<< "$text"
  printf '%s' "$max"
}

read_package_min_glibc() {
  local pkg_format="$1"
  local pkg_file="$2"
  local deps="" versions=""

  if [[ "$pkg_format" == "deb" ]]; then
    if have_cmd dpkg-deb; then
      deps="$(dpkg-deb -f "$pkg_file" Depends 2>/dev/null || true)"
    elif have_cmd bsdtar; then
      local control_member=""
      control_member="$(bsdtar -tf "$pkg_file" 2>/dev/null | grep -E '^control\.tar' | head -n 1 || true)"
      if [[ -n "$control_member" ]]; then
        deps="$(bsdtar -xOf "$pkg_file" "$control_member" 2>/dev/null \
          | bsdtar -xOf - ./control control 2>/dev/null \
          | awk '/^Depends:/ {sub(/^Depends:[[:space:]]*/, ""); print; exit}' || true)"
      fi
    fi
    if [[ -n "$deps" ]]; then
      versions="$(printf '%s\n' "$deps" | grep -oE 'libc6[[:space:]]*\(>=[[:space:]]*[0-9]+\.[0-9]+' | grep -oE '[0-9]+\.[0-9]+' || true)"
      extract_max_glibc_from_text "$versions"
    fi
  elif [[ "$pkg_format" == "rpm" ]]; then
    if have_cmd rpm; then
      deps="$(rpm -qp --requires "$pkg_file" 2>/dev/null || true)"
      versions="$(printf '%s\n' "$deps" | grep -oE 'GLIBC_[0-9]+\.[0-9]+' | sed 's/^GLIBC_//' || true)"
      extract_max_glibc_from_text "$versions"
    fi
  fi
}

get_installed_version() {
  local family="$1"
  local out=""
  case "$family" in
    deb)
      if have_cmd dpkg-query; then
        # shellcheck disable=SC2016
        out="$(dpkg-query -W -f='${Status}\t${Version}\n' "$KEYTAO_PKG_NAME" 2>/dev/null || true)"
        if [[ "$out" == "install ok installed"$'\t'* ]]; then
          printf '%s\n' "${out#*$'\t'}"
          return 0
        fi
      fi
      ;;
    rpm-dnf|rpm-zypper)
      if have_cmd rpm; then
        out="$(rpm -q --qf '%{VERSION}\n' "$KEYTAO_PKG_NAME" 2>/dev/null || true)"
        if [[ -n "$out" && "$out" != *"not installed"* ]]; then
          printf '%s\n' "$out"
          return 0
        fi
      fi
      ;;
    arch)
      if have_cmd pacman; then
        out="$(pacman -Q "$KEYTAO_PKG_NAME" 2>/dev/null || true)"
        if [[ "$out" == "$KEYTAO_PKG_NAME "* ]]; then
          out="${out#"$KEYTAO_PKG_NAME "}"
          printf '%s\n' "${out%-*}"
          return 0
        fi
      fi
      ;;
  esac
  return 0
}

run_privileged() {
  if [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
    "$@"
  elif have_cmd sudo; then
    sudo "$@"
  else
    die \
      "需要 root 权限或 sudo 才能执行软件包操作。" \
      "Root privileges or sudo are required to manage system packages."
  fi
}

build_arch_package_from_deb() {
  local deb_file="$1"
  local version="$2"
  local arch="$3"
  local out_dir="$4"

  have_cmd bsdtar || die \
    "缺少 bsdtar（libarchive），无法为 Arch 打包。" \
    "Missing bsdtar (libarchive); cannot prepare Arch package."

  local arch_pacman="x86_64"
  if [[ "$arch" == "arm64" ]]; then
    arch_pacman="aarch64"
  fi
  local arch_ver="${version//-/_}"
  local data_member=""
  data_member="$(bsdtar -tf "$deb_file" | grep -E '^data\.tar' | head -n 1 || true)"
  [[ -n "$data_member" ]] || die \
    "安装包内容无效（缺少 data.tar）。" \
    "Invalid package archive (missing data.tar)."

  local root_dir="$out_dir/arch-pkg-root"
  mkdir -p "$root_dir"
  bsdtar -xOf "$deb_file" "$data_member" | bsdtar -xf - -C "$root_dir"

  local installed_size=""
  installed_size="$(du -sb "$root_dir" 2>/dev/null | awk '{print $1}' || true)"
  if [[ -z "$installed_size" ]]; then
    installed_size="$(du -sk "$root_dir" | awk '{print $1 * 1024}')"
  fi

  cat > "$root_dir/.PKGINFO" <<EOF
pkgname = ${KEYTAO_PKG_NAME}
pkgbase = ${KEYTAO_PKG_NAME}
pkgver = ${arch_ver}-1
pkgdesc = KeyTao input method app
url = https://github.com/xkinput/keytao-app
builddate = $(date +%s)
packager = KeyTao Installer <hi@rea.ink>
size = ${installed_size}
arch = ${arch_pacman}
license = MIT
depend = gtk3
depend = libglvnd
depend = procps-ng
depend = snappy
depend = libxkbcommon
depend = libxkbcommon-x11
depend = libxcb
depend = dbus
depend = wayland
optdepend = libpulse: voice input support
EOF

  local -a entries=(".PKGINFO")
  local top
  for top in etc usr; do
    if [[ -e "$root_dir/$top" ]]; then
      entries+=("$top")
    fi
  done

  local pkg_out="$out_dir/${KEYTAO_PKG_NAME}-${arch_ver}-1-${arch_pacman}.pkg.tar"
  bsdtar -cf "$pkg_out" -C "$root_dir" "${entries[@]}"
  printf '%s\n' "$pkg_out"
}

is_downgrade() {
  local installed="$1"
  local target="$2"
  [[ -n "$installed" ]] || return 1
  local a b
  a="$(normalize_version "$target")"
  b="$(normalize_version "$installed")"
  [[ "$a" != "$b" ]] || return 1
  version_lt "$a" "$b"
}

install_package_file() {
  local family="$1"
  local pkg_file="$2"
  local version="$3"
  local arch="$4"
  local installed_ver="$5"
  local downgrade=0
  if is_downgrade "$installed_ver" "$version"; then
    downgrade=1
  fi

  case "$family" in
    deb)
      have_cmd apt-get || die \
        "未找到 apt-get，无法在此系统上自动安装 deb 包。" \
        "apt-get not found; cannot install the deb package automatically."
      chmod 0755 "$(dirname "$pkg_file")"
      chmod 0644 "$pkg_file"
      local -a apt_args=(install -y)
      if (( downgrade )); then
        apt_args+=(--allow-downgrades)
      fi
      apt_args+=("$pkg_file")
      info \
        "即将使用 sudo 执行：apt-get ${apt_args[*]}（自动安装所需依赖）。" \
        "About to run with sudo: apt-get ${apt_args[*]} (resolving dependencies automatically)."
      local lists_dir="${KEYTAO_ROOT}/var/lib/apt/lists"
      local has_lists=0
      if [[ -d "$lists_dir" ]] && compgen -G "$lists_dir/*_Packages*" >/dev/null 2>&1; then
        has_lists=1
      fi
      if (( ! has_lists )); then
        run_privileged env DEBIAN_FRONTEND=noninteractive apt-get update -qq </dev/null
      fi
      if ! run_privileged env DEBIAN_FRONTEND=noninteractive apt-get "${apt_args[@]}" </dev/null; then
        if (( has_lists )); then
          info \
            "软件源缓存可能过期，正在刷新 apt 索引后重试。" \
            "APT cache may be stale; refreshing index and retrying."
          run_privileged env DEBIAN_FRONTEND=noninteractive apt-get update -qq </dev/null
          run_privileged env DEBIAN_FRONTEND=noninteractive apt-get "${apt_args[@]}" </dev/null
        else
          return 1
        fi
      fi
      ;;
    rpm-dnf)
      local rpm_pm=""
      if have_cmd dnf; then
        rpm_pm="dnf"
      elif have_cmd yum; then
        rpm_pm="yum"
      else
        die \
          "当前系统未找到 dnf（若是不可变系统如 Silverblue/Bazzite，请参考详细文档）。" \
          "dnf not found on this system (for immutable Fedora variants, see the full docs)."
      fi
      local -a dnf_args=(install -y "$pkg_file")
      if (( downgrade )); then
        dnf_args=(downgrade -y "$pkg_file")
      fi
      info \
        "即将使用 sudo 执行：${rpm_pm} ${dnf_args[*]}（自动安装所需依赖）。" \
        "About to run with sudo: ${rpm_pm} ${dnf_args[*]} (resolving dependencies automatically)."
      run_privileged "$rpm_pm" "${dnf_args[@]}" </dev/null
      ;;
    rpm-zypper)
      have_cmd zypper || die \
        "未找到 zypper，无法在此系统上自动安装 rpm 包。" \
        "zypper not found; cannot install the rpm package automatically."
      local -a zyp_args=(--non-interactive install --allow-unsigned-rpm)
      if (( downgrade )); then
        zyp_args+=(--oldpackage)
      fi
      zyp_args+=("$pkg_file")
      info \
        "即将使用 sudo 执行：zypper ${zyp_args[*]}（自动安装所需依赖）。" \
        "About to run with sudo: zypper ${zyp_args[*]} (resolving dependencies automatically)."
      run_privileged zypper "${zyp_args[@]}" </dev/null
      ;;
    arch)
      have_cmd pacman || die \
        "未找到 pacman，无法在 Arch 系统上安装。" \
        "pacman not found; cannot install on this Arch-based system."
      local arch_pkg=""
      arch_pkg="$(build_arch_package_from_deb "$pkg_file" "$version" "$arch" "$(dirname "$pkg_file")")"
      local sync_dir="${KEYTAO_ROOT}/var/lib/pacman/sync"
      local need_sync=0
      if ! [[ -d "$sync_dir" ]] || ! compgen -G "$sync_dir/*.db" >/dev/null 2>&1; then
        need_sync=1
      fi
      info \
        "即将使用 sudo 执行：pacman -U --noconfirm ${arch_pkg}（由已校验的官方 deb 打包并自动安装依赖）。" \
        "About to run with sudo: pacman -U --noconfirm ${arch_pkg} (repackaged from verified official deb)."
      if (( need_sync )); then
        run_privileged pacman -Sy --noconfirm </dev/null
      fi
      run_privileged pacman -U --noconfirm "$arch_pkg" </dev/null
      ;;
    *)
      die \
        "当前系统暂不支持自动安装。" \
        "Automatic installation is not supported on this distribution."
      ;;
  esac
}

do_uninstall() {
  local kernel family
  kernel="$(detect_kernel)"
  if [[ "$kernel" != "Linux" ]]; then
    die \
      "此脚本仅支持 Linux（当前系统：${kernel}）。" \
      "This script only supports Linux (detected: ${kernel})."
  fi
  family="$(detect_distro_family)"
  if [[ "$family" == "nixos" ]]; then
    info \
      "NixOS 请从配置中移除 services.keytao-app.enable = true; 并运行 sudo nixos-rebuild switch。" \
      "On NixOS, remove services.keytao-app.enable = true; from your config and run sudo nixos-rebuild switch."
    return 0
  fi

  local installed_ver=""
  installed_ver="$(get_installed_version "$family")"
  local data_dir="${XDG_DATA_HOME:-${KEYTAO_HOME:-$HOME}/.local/share}/keytao"

  if [[ -z "$installed_ver" ]]; then
    info \
      "未检测到已安装的 KeyTao 软件包。" \
      "KeyTao package is not installed."
    if [[ -d "$data_dir" ]]; then
      info \
        "你的词库和方案仍在：${data_dir}" \
        "Your dictionaries and schemes remain at: ${data_dir}"
    fi
    return 0
  fi

  case "$family" in
    deb)
      info \
        "即将使用 sudo 卸载 ${KEYTAO_PKG_NAME}（${installed_ver}）：apt-get purge -y ${KEYTAO_PKG_NAME}。不会删除你的个人词库。" \
        "About to remove ${KEYTAO_PKG_NAME} (${installed_ver}) with sudo: apt-get purge -y ${KEYTAO_PKG_NAME}. Your personal words will be kept."
      run_privileged env DEBIAN_FRONTEND=noninteractive apt-get purge -y "$KEYTAO_PKG_NAME" </dev/null
      ;;
    rpm-dnf)
      local rpm_pm="dnf"
      if ! have_cmd dnf && have_cmd yum; then
        rpm_pm="yum"
      fi
      info \
        "即将使用 sudo 卸载 ${KEYTAO_PKG_NAME}（${installed_ver}）：${rpm_pm} remove -y ${KEYTAO_PKG_NAME}。不会删除你的个人词库。" \
        "About to remove ${KEYTAO_PKG_NAME} (${installed_ver}) with sudo: ${rpm_pm} remove -y ${KEYTAO_PKG_NAME}. Your personal words will be kept."
      run_privileged "$rpm_pm" remove -y "$KEYTAO_PKG_NAME" </dev/null
      ;;
    rpm-zypper)
      info \
        "即将使用 sudo 卸载 ${KEYTAO_PKG_NAME}（${installed_ver}）：zypper --non-interactive remove ${KEYTAO_PKG_NAME}。不会删除你的个人词库。" \
        "About to remove ${KEYTAO_PKG_NAME} (${installed_ver}) with sudo: zypper --non-interactive remove ${KEYTAO_PKG_NAME}. Your personal words will be kept."
      run_privileged zypper --non-interactive remove "$KEYTAO_PKG_NAME" </dev/null
      ;;
    arch)
      info \
        "即将使用 sudo 卸载 ${KEYTAO_PKG_NAME}（${installed_ver}）：pacman -R --noconfirm ${KEYTAO_PKG_NAME}。不会删除你的个人词库。" \
        "About to remove ${KEYTAO_PKG_NAME} (${installed_ver}) with sudo: pacman -R --noconfirm ${KEYTAO_PKG_NAME}. Your personal words will be kept."
      run_privileged pacman -R --noconfirm "$KEYTAO_PKG_NAME" </dev/null
      ;;
    *)
      die \
        "无法识别当前系统的包管理器，请手动卸载 ${KEYTAO_PKG_NAME}。" \
        "Unknown package manager; please remove ${KEYTAO_PKG_NAME} manually."
      ;;
  esac

  info \
    "已卸载 KeyTao。你的词库和方案已保留在：${data_dir}" \
    "KeyTao has been uninstalled. Your dictionaries and schemes are kept at: ${data_dir}"
}

check_process_running() {
  local proc_name="$1"
  if [[ -n "${KEYTAO_CHECK_RUNNING_PROCS+x}" ]]; then
    case ",${KEYTAO_CHECK_RUNNING_PROCS}," in
      *",${proc_name},"*) return 0 ;;
      *) return 1 ;;
    esac
  fi
  if have_cmd pgrep; then
    pgrep -u "$(id -u)" -x "$proc_name" >/dev/null 2>&1
    return $?
  fi
  return 1
}

check_old_session() {
  local is_gnome="$1"
  local ime_running="$2"

  if [[ "${KEYTAO_CHECK_OLD_SESSION:-0}" == "1" ]]; then
    return 0
  fi
  if [[ -n "${KEYTAO_CHECK_OLD_SESSION+x}" ]]; then
    return 1
  fi

  # 1. Running keytao-ime points to a deleted binary (upgraded while running).
  if [[ "$ime_running" == "1" ]] && have_cmd pgrep; then
    local pid exe
    while IFS= read -r pid; do
      [[ -n "$pid" ]] || continue
      exe="$(readlink "/proc/${pid}/exe" 2>/dev/null || true)"
      if [[ "$exe" == *" (deleted)" ]]; then
        return 0
      fi
    done < <(pgrep -u "$(id -u)" -x keytao-ime 2>/dev/null || true)
  fi

  # 2. GNOME/IBus: ibus.xml was installed after ibus-daemon started.
  local xml_path="${KEYTAO_ROOT}/usr/share/ibus/component/keytao.xml"
  if [[ "$is_gnome" == "1" && -f "$xml_path" ]] && have_cmd pgrep && have_cmd stat; then
    local ibus_pid=""
    ibus_pid="$(pgrep -u "$(id -u)" -x ibus-daemon 2>/dev/null | head -n 1 || true)"
    if [[ -n "$ibus_pid" && -d "/proc/${ibus_pid}" ]]; then
      local xml_mtime ibus_start
      xml_mtime="$(stat -c %Y "$xml_path" 2>/dev/null || printf '0')"
      ibus_start="$(stat -c %Y "/proc/${ibus_pid}" 2>/dev/null || printf '0')"
      if (( xml_mtime > ibus_start )); then
        return 0
      fi
    fi
  fi

  # 3. Package binary is newer than the current login runtime dir and daemon is not running.
  local bin_path="${KEYTAO_ROOT}/usr/lib/KeyTao/keytao-ime"
  if [[ "$ime_running" == "0" && -f "$bin_path" && -n "${XDG_RUNTIME_DIR:-}" && -d "$XDG_RUNTIME_DIR" ]] && have_cmd stat; then
    local bin_mtime rt_mtime
    bin_mtime="$(stat -c %Y "$bin_path" 2>/dev/null || printf '0')"
    rt_mtime="$(stat -c %Y "$XDG_RUNTIME_DIR" 2>/dev/null || printf '0')"
    if (( bin_mtime > rt_mtime )); then
      return 0
    fi
  fi

  return 1
}

check_kwinrc_has_keytao() {
  local kwinrc="$1"
  [[ -r "$kwinrc" ]] || return 1
  awk '
    /^\[/ { in_wayland = ($0 ~ /^\[Wayland\][[:space:]]*$/) }
    in_wayland && /^[[:space:]]*InputMethod[[:space:]]*=/ {
      if ($0 ~ /keytao-wayland-launcher\.desktop/) { found = 1; exit }
    }
    END { exit !found }
  ' "$kwinrc"
}

check_config_contains_keytao_ime() {
  local path
  for path in "$@"; do
    [[ -r "$path" ]] || continue
    if grep -Eq '^[[:space:]]*(exec|exec-once)[[:space:]]*=?[[:space:]]*.*keytao-ime([[:space:]]|$)' "$path" 2>/dev/null; then
      return 0
    fi
  done
  return 1
}

do_check() {
  local issues=0
  local home_dir="${KEYTAO_HOME:-$HOME}"
  local config_dir="${XDG_CONFIG_HOME:-$home_dir/.config}"
  local install_cmd="curl -fsSL ${KEYTAO_INSTALL_SCRIPT_URL} | bash"

  report_issue() {
    local zh_desc="$1" en_desc="$2" fix_cmd="$3"
    issues=$((issues + 1))
    printf '%s %s -> %s %s\n' \
      "$(msg "[问题]" "[ISSUE]")" \
      "$(msg "$zh_desc" "$en_desc")" \
      "$(msg "修复:" "Fix:")" \
      "$fix_cmd"
  }

  # 1. Package / binaries / desktop integration files
  if [[ ! -x "${KEYTAO_ROOT}/usr/bin/keytao-app" || ! -x "${KEYTAO_ROOT}/usr/bin/keytao-ime" ]]; then
    report_issue \
      "未安装 KeyTao 软件包（缺少 keytao-app 或 keytao-ime）" \
      "KeyTao package is not installed (missing keytao-app or keytao-ime)" \
      "$install_cmd"
  else
    local -a missing_files=()
    local f
    for f in \
      "/usr/share/applications/KeyTao.desktop" \
      "/usr/share/applications/keytao-wayland-launcher.desktop" \
      "/usr/share/ibus/component/keytao.xml" \
      "/etc/xdg/autostart/keytao-ime.desktop"; do
      if [[ ! -f "${KEYTAO_ROOT}${f}" ]]; then
        missing_files+=("$f")
      fi
    done
    if (( ${#missing_files[@]} > 0 )); then
      report_issue \
        "缺少桌面集成文件：${missing_files[*]}" \
        "Missing desktop integration files: ${missing_files[*]}" \
        "$install_cmd"
    fi
  fi

  # 2. Graphical session presence (containers / SSH / TTY)
  local session_type="${XDG_SESSION_TYPE:-}"
  local has_session=0
  if [[ -n "${DISPLAY:-}" || -n "${WAYLAND_DISPLAY:-}" || "$session_type" == "wayland" || "$session_type" == "x11" ]]; then
    has_session=1
  fi
  if (( ! has_session )); then
    info \
      "[信息] 当前没有图形桌面会话，跳过桌面和进程检查（请在图形桌面终端中运行 --check）。" \
      "[INFO] No graphical session detected; skipping desktop and process checks (run --check inside a desktop terminal)."
    if (( issues == 0 )); then
      return 0
    fi
    return 1
  fi

  local desktop_raw="${XDG_CURRENT_DESKTOP:-}"
  local desktop_lc="${desktop_raw,,}"
  local is_gnome=0 is_ibus_desktop=0 is_kde=0 is_sway=0 is_hyprland=0 is_wayland=0

  if [[ "$session_type" == "wayland" || -n "${WAYLAND_DISPLAY:-}" ]]; then
    is_wayland=1
  fi
  case "$desktop_lc" in
    *gnome*) is_gnome=1; is_ibus_desktop=1 ;;
    *unity*|*budgie*|*pantheon*|*cinnamon*) is_ibus_desktop=1 ;;
  esac
  if [[ "$desktop_lc" == *kde* || "$desktop_lc" == *plasma* ]]; then
    is_kde=1
  fi
  if [[ "$desktop_lc" == *sway* || -n "${SWAYSOCK:-}" ]]; then
    is_sway=1
  fi
  if [[ "$desktop_lc" == *hyprland* || -n "${HYPRLAND_INSTANCE_SIGNATURE:-}" ]]; then
    is_hyprland=1
  fi

  local ime_running=0
  if check_process_running keytao-ime; then
    ime_running=1
  fi

  # 3. Old session
  if check_old_session "$is_gnome" "$ime_running"; then
    if (( is_gnome )); then
      report_issue \
        "当前仍是安装或更新前的旧登录会话" \
        "Still in the old login session from before install/update" \
        "ibus restart   # 或注销并重新登录 / or log out and back in"
    else
      report_issue \
        "当前仍是安装或更新前的旧登录会话" \
        "Still in the old login session from before install/update" \
        "注销并重新登录 (log out and log back in)"
    fi
  fi

  # 4. Daemon not running
  if (( ! ime_running )); then
    if (( is_gnome )); then
      report_issue \
        "keytao-ime 进程未运行（GNOME 在切换到键道后由系统 IBus 启动）" \
        "keytao-ime is not running (GNOME starts it via IBus when KeyTao is selected)" \
        "ibus restart"
    elif (( is_kde && is_wayland )); then
      report_issue \
        "keytao-ime 守护进程未运行" \
        "keytao-ime daemon is not running" \
        "nohup keytao-ime >/dev/null 2>&1 &   # 并确认已选 KDE 虚拟键盘后注销重登"
    else
      report_issue \
        "keytao-ime 守护进程未运行" \
        "keytao-ime daemon is not running" \
        "nohup keytao-ime >/dev/null 2>&1 &"
    fi
  fi

  # 5. Conflicting input method environment variables / running IME
  local -a conflicts=()
  local var val val_lc
  for var in XMODIFIERS GTK_IM_MODULE QT_IM_MODULE SDL_IM_MODULE INPUT_METHOD GLFW_IM_MODULE; do
    val="${!var:-}"
    [[ -n "$val" ]] || continue
    val_lc="${val,,}"
    if [[ "$val_lc" == *fcitx* || "$val_lc" == *uim* || "$val_lc" == *scim* || "$val_lc" == *gcin* || "$val_lc" == *hime* ]]; then
      conflicts+=("${var}=${val}")
    elif [[ "$var" == "XMODIFIERS" && "$is_ibus_desktop" == "0" && "$val" != "@im=keytao" ]]; then
      conflicts+=("${var}=${val}")
    elif [[ "$is_gnome" == "1" && ( "$var" == "GTK_IM_MODULE" || "$var" == "QT_IM_MODULE" ) && "$val_lc" != "ibus" && "$val_lc" != "wayland" ]]; then
      conflicts+=("${var}=${val}")
    fi
  done
  if (( is_gnome )) && [[ -n "${IBUS_ADDRESS:-}" ]]; then
    conflicts+=("IBUS_ADDRESS=${IBUS_ADDRESS}")
  fi
  if (( ${#conflicts[@]} > 0 )); then
    report_issue \
      "环境变量设置了其他输入法：${conflicts[*]}" \
      "Environment variables point to another input method: ${conflicts[*]}" \
      "grep -rnE 'XMODIFIERS|GTK_IM_MODULE|QT_IM_MODULE|IBUS_ADDRESS|fcitx' ~/.config/environment.d ~/.profile ~/.xprofile ~/.bashrc ~/.zshrc 2>/dev/null"
  fi
  if check_process_running fcitx5 || check_process_running fcitx; then
    report_issue \
      "检测到 fcitx/fcitx5 正在运行，可能与 KeyTao 冲突" \
      "fcitx/fcitx5 is running and may conflict with KeyTao" \
      "pkill fcitx5 || pkill fcitx"
  fi

  # 6. GNOME / IBus engine registration & input source selection
  if (( is_ibus_desktop )); then
    local engines=""
    if [[ -n "${KEYTAO_CHECK_IBUS_ENGINES+x}" ]]; then
      engines="$KEYTAO_CHECK_IBUS_ENGINES"
    elif have_cmd ibus; then
      engines="$(ibus list-engine 2>/dev/null || true)"
    fi
    if ! printf '%s\n' "$engines" | grep -qi 'keytao'; then
      report_issue \
        "IBus 尚未注册 keytao 引擎" \
        "KeyTao engine is not registered in IBus" \
        "ibus restart && ibus list-engine | grep -i keytao"
    fi

    if (( is_gnome )); then
      local sources=""
      if [[ -n "${KEYTAO_CHECK_GNOME_SOURCES+x}" ]]; then
        sources="$KEYTAO_CHECK_GNOME_SOURCES"
      elif have_cmd gsettings; then
        sources="$(gsettings get org.gnome.desktop.input-sources sources 2>/dev/null || true)"
      fi
      if [[ -n "$sources" ]] && [[ "$sources" != *keytao* ]]; then
        local gnome_fix="gnome-control-center keyboard"
        if ! have_cmd gnome-control-center && have_cmd ibus-setup; then
          gnome_fix="ibus-setup"
        fi
        report_issue \
          "GNOME 输入源中未选择 KeyTao" \
          "KeyTao is not added to GNOME input sources" \
          "$gnome_fix"
      fi
    fi
  fi

  # 7. KDE Plasma Wayland virtual keyboard
  if (( is_kde && is_wayland )); then
    local kwinrc="${config_dir}/kwinrc"
    if ! check_kwinrc_has_keytao "$kwinrc"; then
      local kw_cmd="kwriteconfig6"
      if ! have_cmd kwriteconfig6 && have_cmd kwriteconfig5; then
        kw_cmd="kwriteconfig5"
      fi
      report_issue \
        "KDE 虚拟键盘尚未选择 KeyTao" \
        "KDE virtual keyboard is not set to KeyTao" \
        "${kw_cmd} --file \"\$HOME/.config/kwinrc\" --group Wayland --key InputMethod keytao-wayland-launcher.desktop"
    fi
  fi

  # 8. Sway / Hyprland autostart
  if (( is_sway )); then
    local -a sway_files=("${config_dir}/sway/config")
    if [[ -d "${config_dir}/sway/config.d" ]]; then
      local sf
      for sf in "${config_dir}/sway/config.d"/*; do
        [[ -f "$sf" ]] && sway_files+=("$sf")
      done
    fi
    if ! check_config_contains_keytao_ime "${sway_files[@]}"; then
      report_issue \
        "Sway 配置中缺少 keytao-ime 开机启动" \
        "Sway config is missing keytao-ime autostart" \
        "printf '\\nexec keytao-ime\\n' >> \"\${XDG_CONFIG_HOME:-\$HOME/.config}/sway/config\" && swaymsg reload"
    fi
  fi

  if (( is_hyprland )); then
    local -a hypr_files=("${config_dir}/hypr/hyprland.conf")
    if [[ -d "${config_dir}/hypr" ]]; then
      local hf
      for hf in "${config_dir}/hypr"/*.conf; do
        [[ -f "$hf" && "$hf" != "${config_dir}/hypr/hyprland.conf" ]] && hypr_files+=("$hf")
      done
    fi
    if ! check_config_contains_keytao_ime "${hypr_files[@]}"; then
      report_issue \
        "Hyprland 配置中缺少 keytao-ime 开机启动" \
        "Hyprland config is missing keytao-ime autostart" \
        "printf '\\nexec-once = keytao-ime\\n' >> \"\${XDG_CONFIG_HOME:-\$HOME/.config}/hypr/hyprland.conf\" && hyprctl reload"
    fi
  fi

  if (( issues == 0 )); then
    info "[正常] 未发现问题。" "[OK] No issues found."
    return 0
  fi
  return 1
}

do_install() {
  local channel="$1"
  local req_ver="$2"

  local kernel arch family host_glibc
  kernel="$(detect_kernel)"
  if [[ "$kernel" != "Linux" ]]; then
    die \
      "此脚本仅支持 Linux（当前系统：${kernel}）。" \
      "This script only supports Linux (detected: ${kernel})."
  fi

  family="$(detect_distro_family)"
  if [[ "$family" == "nixos" ]]; then
    print_nixos_instructions
    return 0
  fi
  if [[ "$family" == "unsupported-musl" ]]; then
    die \
      "暂不支持 musl libc 系统（${OS_PRETTY_NAME:-$OS_ID}），KeyTao Linux 安装包需要 glibc。" \
      "musl libc systems (${OS_PRETTY_NAME:-$OS_ID}) are not supported; KeyTao Linux packages require glibc."
  fi
  if [[ "$family" == "unknown" ]]; then
    die \
      "暂不支持当前发行版（${OS_PRETTY_NAME:-${OS_ID:-unknown}}），未做任何修改。" \
      "Unsupported Linux distribution (${OS_PRETTY_NAME:-${OS_ID:-unknown}}); no changes were made."
  fi

  arch="$(detect_arch)"
  case "$arch" in
    x64|arm64) ;;
    *)
      die \
        "暂不支持当前 CPU 架构（${arch#unsupported:}），仅支持 x86_64 和 aarch64。" \
        "Unsupported CPU architecture (${arch#unsupported:}); only x86_64 and aarch64 are supported."
      ;;
  esac

  host_glibc="$(detect_host_glibc)"
  if [[ "$host_glibc" == "musl" ]]; then
    die \
      "暂不支持 musl libc 系统，KeyTao Linux 安装包需要 glibc。" \
      "musl libc systems are not supported; KeyTao Linux packages require glibc."
  fi

  have_cmd curl || die \
    "缺少 curl，无法下载安装包。" \
    "curl is required to download KeyTao."

  local pkg_format=""
  case "$family" in
    deb|arch) pkg_format="deb" ;;
    rpm-dnf|rpm-zypper) pkg_format="rpm" ;;
  esac

  _KEYTAO_TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/keytao-install.XXXXXXXXXX")"
  trap cleanup_tmp EXIT

  local api_json="$_KEYTAO_TMP_DIR/app-release.json"
  curl -fsSL --retry 2 --connect-timeout 15 -o "$api_json" "$KEYTAO_RELEASE_API_URL" \
    || die \
      "获取版本信息失败：${KEYTAO_RELEASE_API_URL}" \
      "Failed to fetch release metadata from ${KEYTAO_RELEASE_API_URL}."

  local parsed=""
  if [[ -n "$req_ver" ]]; then
    parsed="$(parse_release_json "app-release" "version" "$arch" "$pkg_format" "$req_ver" "$api_json" || true)"
    if [[ -z "$parsed" ]]; then
      local index_json="$_KEYTAO_TMP_DIR/index.json"
      curl -fsSL --retry 2 --connect-timeout 15 -o "$index_json" "$KEYTAO_CDN_INDEX_URL" \
        || die \
          "获取历史版本列表失败：${KEYTAO_CDN_INDEX_URL}" \
          "Failed to fetch release index from ${KEYTAO_CDN_INDEX_URL}."
      parsed="$(parse_release_json "cdn-index" "version" "$arch" "$pkg_format" "$req_ver" "$index_json" || true)"
    fi
  else
    parsed="$(parse_release_json "app-release" "$channel" "$arch" "$pkg_format" "" "$api_json" || true)"
  fi

  if [[ -z "$parsed" ]]; then
    if [[ -n "$req_ver" ]]; then
      die \
        "未找到版本 ${req_ver} 的 Linux (${arch}/${pkg_format}) 安装包。" \
        "No Linux (${arch}/${pkg_format}) package found for version ${req_ver}."
    else
      die \
        "发布数据中没有找到可用的 Linux (${arch}/${pkg_format}) 安装包。" \
        "No Linux (${arch}/${pkg_format}) package found in release metadata."
    fi
  fi

  local target_ver="" pkg_url="" fallback_url="" expected_sha="" meta_glibc=""
  IFS='|' read -r target_ver pkg_url fallback_url expected_sha meta_glibc <<< "$parsed"

  if ! [[ "$target_ver" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
    die \
      "发布数据中的版本号格式无效。" \
      "Invalid version string in release metadata."
  fi
  if ! [[ "$expected_sha" =~ ^[0-9a-fA-F]{64}$ ]]; then
    die \
      "发布数据缺少有效的 SHA-256 校验值，已中止安装。" \
      "Release metadata is missing a valid SHA-256 checksum; aborting."
  fi
  if ! is_trusted_url "$pkg_url"; then
    die \
      "下载地址不在受信任域名范围内，已中止安装。" \
      "Download URL is not on a trusted host; aborting."
  fi

  local installed_ver=""
  installed_ver="$(get_installed_version "$family")"
  if [[ -n "$installed_ver" && "$(normalize_version "$installed_ver")" == "$(normalize_version "$target_ver")" ]]; then
    info \
      "KeyTao ${target_ver} 已是最新。" \
      "KeyTao ${target_ver} is already up to date."
    return 0
  fi

  if [[ -n "$meta_glibc" && "$host_glibc" != "unknown" ]] && version_lt "$host_glibc" "$meta_glibc"; then
    die \
      "当前系统 glibc (${host_glibc}) 低于 KeyTao ${target_ver} 所需版本 (${meta_glibc})，未做任何修改。" \
      "System glibc (${host_glibc}) is older than required by KeyTao ${target_ver} (${meta_glibc}); no changes were made."
  fi

  if [[ -n "$installed_ver" ]]; then
    info \
      "准备将 KeyTao 从 ${installed_ver} 更新到 ${target_ver}（${arch}/${pkg_format}）。" \
      "Preparing to update KeyTao from ${installed_ver} to ${target_ver} (${arch}/${pkg_format})."
  else
    info \
      "准备安装 KeyTao ${target_ver}（${arch}/${pkg_format}）。" \
      "Preparing to install KeyTao ${target_ver} (${arch}/${pkg_format})."
  fi

  local pkg_file="$_KEYTAO_TMP_DIR/keytao-app-${target_ver}-linux-${arch}.${pkg_format}"
  info \
    "正在下载：${pkg_url}" \
    "Downloading: ${pkg_url}"
  if ! curl -fSL --retry 2 --connect-timeout 15 -o "$pkg_file" "$pkg_url"; then
    if [[ -n "$fallback_url" ]] && is_trusted_url "$fallback_url"; then
      info \
        "主线路下载失败，正在尝试备用地址：${fallback_url}" \
        "Primary download failed; trying fallback: ${fallback_url}"
      curl -fSL --retry 2 --connect-timeout 15 -o "$pkg_file" "$fallback_url" \
        || die \
          "安装包下载失败。" \
          "Failed to download package."
    else
      die \
        "安装包下载失败。" \
        "Failed to download package."
    fi
  fi

  local actual_sha=""
  actual_sha="$(compute_sha256 "$pkg_file")"
  if [[ "$actual_sha" != "${expected_sha,,}" ]]; then
    die \
      "安装包 SHA-256 校验不匹配（期望 ${expected_sha,,}，实际 ${actual_sha}），已中止安装。" \
      "Package SHA-256 mismatch (expected ${expected_sha,,}, got ${actual_sha}); aborting."
  fi

  local pkg_glibc=""
  pkg_glibc="$(read_package_min_glibc "$pkg_format" "$pkg_file")"
  if [[ -n "$pkg_glibc" && "$host_glibc" != "unknown" ]] && version_lt "$host_glibc" "$pkg_glibc"; then
    die \
      "当前系统 glibc (${host_glibc}) 低于 KeyTao ${target_ver} 安装包所需版本 (${pkg_glibc})，未做任何修改。" \
      "System glibc (${host_glibc}) is older than required by KeyTao ${target_ver} (${pkg_glibc}); no changes were made."
  fi

  install_package_file "$family" "$pkg_file" "$target_ver" "$arch" "$installed_ver"

  info \
    "KeyTao ${target_ver} 已安装完成。请注销并重新登录，然后打开 KeyTao 安装方案。" \
    "KeyTao ${target_ver} is installed. Log out and back in, then open KeyTao to install a scheme."
}

main() {
  local mode="install"
  local channel="stable"
  local req_ver=""

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --alpha)
        channel="alpha"
        shift
        ;;
      --version)
        [[ $# -ge 2 && -n "$2" ]] || die "选项 --version 需要指定版本号。" "Option --version requires a version value."
        req_ver="${2#v}"
        shift 2
        ;;
      --version=*)
        req_ver="${1#--version=}"
        req_ver="${req_ver#v}"
        [[ -n "$req_ver" ]] || die "选项 --version 需要指定版本号。" "Option --version requires a version value."
        shift
        ;;
      --check)
        mode="check"
        shift
        ;;
      --uninstall)
        mode="uninstall"
        shift
        ;;
      -h|--help)
        print_usage
        return 0
        ;;
      *)
        die "未知参数：$1（使用 --help 查看用法）" "Unknown option: $1 (use --help for usage)"
        ;;
    esac
  done

  case "$mode" in
    install) do_install "$channel" "$req_ver" ;;
    check) do_check ;;
    uninstall) do_uninstall ;;
  esac
}

if [[ "${KEYTAO_INSTALL_LIB_ONLY:-0}" != "1" ]]; then
  main "$@"
fi
