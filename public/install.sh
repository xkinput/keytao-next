#!/usr/bin/env bash
# KeyTao Linux installer, checker, and uninstaller.
# Run: curl -fsSL https://keytao.rea.ink/install.sh | bash
# Optional env: KEYTAO_BASE_URL (https:// or loopback only).
{
set -euo pipefail

KEYTAO_PKG="key-tao"
KEYTAO_ROOT="${KEYTAO_ROOT:-}"
_TMP_DIR=""
IS_ZH=0
case "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}:${LANGUAGE:-}" in
  zh*|ZH*|*:zh*|*:ZH*) IS_ZH=1 ;;
esac

msg() { if (( IS_ZH )); then printf '%s' "$1"; else printf '%s' "$2"; fi; }
info() { msg "$1" "$2"; printf '\n'; }
die() { { msg "$1" "$2"; printf '\n'; } >&2; exit 1; }
have_cmd() { command -v "$1" >/dev/null 2>&1; }
require_cmd() { have_cmd "$1" || die "缺少必需工具 $1，请先安装后重试。" "Missing required tool: $1; install it and try again."; }
require_linux() {
  local k; k="$(uname -s)"
  [[ "$k" == "Linux" ]] || die "此脚本仅支持 Linux（当前：${k}）。" "Linux only (detected: ${k})."
}

normalize_ver() {
  local v="${1#v}"
  [[ "$v" =~ ^[0-9]+:(.*)$ ]] && v="${BASH_REMATCH[1]}"
  v="${v//-/\~}"
  v="${v//_/\~}"
  [[ "$v" =~ ^([0-9]+\.[0-9]+\.[0-9]+)([A-Za-z].*)$ ]] && v="${BASH_REMATCH[1]}~${BASH_REMATCH[2]}"
  printf '%s' "$v"
}

ver_lt() {
  local a b
  a="$(normalize_ver "$1")"
  b="$(normalize_ver "$2")"
  [[ "$a" != "$b" ]] && [[ "$(printf '%s\n%s\n' "$a" "$b" | sort -V | head -n 1)" == "$a" ]]
}

resolve_base_url() {
  local raw="${KEYTAO_BASE_URL:-https://keytao.rea.ink}"
  raw="${raw%/}"
  if [[ "$raw" != *[[:cntrl:]]* ]] && {
    [[ "$raw" =~ ^https://[^[:space:]/@]+(/[^[:space:]]*)?$ ]] \
    || [[ "$raw" =~ ^http://(127\.0\.0\.1|localhost|\[::1\])(:[0-9]+)?(/[^[:space:]]*)?$ ]]
  }; then
    printf '%s\n' "$raw"
    return 0
  fi
  die "KEYTAO_BASE_URL 无效：仅允许 https:// 或本机回环地址。" "Invalid KEYTAO_BASE_URL: only https:// or loopback is accepted."
}

is_trusted_url() {
  local url="$1" lc="${1,,}"
  [[ "$url" =~ ^https://(dl\.keytao\.rea\.ink|github\.com/xkinput/keytao-app)/[A-Za-z0-9._~%+/-]+$ ]] \
    && [[ "$lc" != *".."* && "$lc" != *"%2e"* ]]
}

DISTRO_FAMILY="unknown"
OS_NAME="unknown"

detect_distro_family() {
  DISTRO_FAMILY="unknown"
  OS_NAME="unknown"
  if [[ -e "${KEYTAO_ROOT}/etc/NIXOS" ]]; then
    DISTRO_FAMILY="nixos"
    return 0
  fi
  local file="${KEYTAO_ROOT}/etc/os-release" id="" id_like="" variant_id="" line val tok
  [[ -r "$file" ]] || file="${KEYTAO_ROOT}/usr/lib/os-release"
  if [[ -r "$file" ]]; then
    while IFS= read -r line || [[ -n "$line" ]]; do
      line="${line%$'\r'}"
      val="${line#*=}"
      val="${val//[\"\']/}"
      case "$line" in
        ID=*) id="${val,,}" ;;
        ID_LIKE=*) id_like="${val,,}" ;;
        VARIANT_ID=*) variant_id="${val,,}" ;;
        PRETTY_NAME=*) OS_NAME="$val" ;;
      esac
    done < "$file"
  fi
  [[ "$OS_NAME" == "unknown" && -n "$id" ]] && OS_NAME="$id"
  OS_NAME="${OS_NAME//[[:cntrl:]]/}"
  if [[ -e "${KEYTAO_ROOT}/run/ostree-booted" ]]; then
    DISTRO_FAMILY="immutable"
    return 0
  fi
  local -a toks=()
  IFS=$' \t' read -ra toks <<< "$variant_id $id $id_like"
  for tok in "${toks[@]}"; do
    case "$tok" in
      nixos) DISTRO_FAMILY="nixos" ;;
      bazzite|silverblue|kinoite|sericea|onyx|aurora|bluefin|opensuse-microos|microos|aeon|kalpa|steamos|coreos) DISTRO_FAMILY="immutable" ;;
      debian|ubuntu|linuxmint|pop|elementary|zorin|kali|neon|deepin|uos|mx|devuan|kubuntu|xubuntu|lubuntu) DISTRO_FAMILY="deb" ;;
      opensuse|opensuse-tumbleweed|opensuse-leap|sles|sled|suse) DISTRO_FAMILY="rpm-zypper" ;;
      fedora|rhel|centos|rocky|almalinux|ol|nobara|ultramarine|mageia) DISTRO_FAMILY="rpm-dnf" ;;
      arch|archlinux|manjaro|endeavouros|garuda|cachyos|artix|arcolinux|archarm) DISTRO_FAMILY="arch" ;;
      alpine) DISTRO_FAMILY="unsupported-musl" ;;
    esac
    [[ "$DISTRO_FAMILY" != "unknown" ]] && return 0
  done
  return 0
}

detect_host_glibc() {
  local out="" ver="" first_line=""
  if have_cmd getconf; then
    out="$(getconf GNU_LIBC_VERSION 2>/dev/null || true)"
    [[ "$out" =~ ([0-9]+\.[0-9]+) ]] && printf '%s\n' "${BASH_REMATCH[1]}" && return 0
  fi
  if have_cmd ldd; then
    out="$(ldd --version 2>&1 || true)"
    [[ "${out,,}" == *musl* ]] && printf 'musl\n' && return 0
    first_line="${out%%$'\n'*}"
    [[ "$first_line" =~ ([0-9]+\.[0-9]+)[^0-9]*$ ]] && ver="${BASH_REMATCH[1]}"
  fi
  printf '%s\n' "${ver:-unknown}"
}

check_min_glibc() {
  local host="$1" req="$2" ver="$3"
  if [[ "$req" =~ ^[0-9]+\.[0-9]+$ && "$host" != "unknown" ]] && ver_lt "$host" "$req"; then
    die "当前系统 glibc (${host}) 低于 KeyTao ${ver} 所需版本 (${req})，未做任何修改。" "System glibc (${host}) is older than required by KeyTao ${ver} (${req}); no changes were made."
  fi
}

print_nixos_instructions() {
  info "检测到 NixOS：请将下面内容加入系统配置，然后运行 sudo nixos-rebuild switch：" "NixOS detected: add this to your config, then run sudo nixos-rebuild switch:"
  cat <<'EOF'
# flake.nix (inputs):
keytao-app.url = "github:xkinput/keytao-app";

# configuration.nix:
{ inputs, ... }: {
  imports = [ inputs.keytao-app.nixosModules.default ];
  services.keytao-app.enable = true;
}
EOF
  info "临时试运行：nix run github:xkinput/keytao-app" "Try without changing config: nix run github:xkinput/keytao-app"
}

read_package_min_glibc() {
  local pkg_format="$1" pkg_file="$2" deps="" versions=""
  if [[ "$pkg_format" == "deb" ]]; then
    if have_cmd dpkg-deb; then
      deps="$(LC_ALL=C dpkg-deb -f "$pkg_file" Depends 2>/dev/null || true)"
    elif have_cmd bsdtar; then
      local ctrl
      ctrl="$(bsdtar -tf "$pkg_file" 2>/dev/null | grep -m 1 -E '^control\.tar' || true)"
      [[ -n "$ctrl" ]] && deps="$(bsdtar -xOf "$pkg_file" "$ctrl" 2>/dev/null | bsdtar -xOf - ./control control 2>/dev/null | grep -m 1 '^Depends:' || true)"
    fi
    versions="$(printf '%s\n' "$deps" | grep -oE 'libc6[[:space:]]*\(>=[[:space:]]*[0-9]+\.[0-9]+' | grep -oE '[0-9]+\.[0-9]+' || true)"
  elif [[ "$pkg_format" == "rpm" ]] && have_cmd rpm; then
    versions="$(LC_ALL=C rpm -qp --requires "$pkg_file" 2>/dev/null | grep -oE 'GLIBC_[0-9]+\.[0-9]+' | sed 's/^GLIBC_//' || true)"
  fi
  printf '%s\n' "$versions" | grep -E '^[0-9]+\.[0-9]+$' | sort -V | tail -n 1 || true
}

get_installed_version() {
  local out=""
  case "$1" in
    deb)
      have_cmd dpkg-query || return 0
      # shellcheck disable=SC2016
      if out="$(LC_ALL=C dpkg-query -W -f='${Status}\t${Version}\n' "$KEYTAO_PKG" 2>/dev/null)"; then
        [[ "$out" == "install ok installed"$'\t'* ]] && printf '%s\n' "${out#*$'\t'}"
      fi
      ;;
    rpm-dnf|rpm-zypper)
      have_cmd rpm || return 0
      if out="$(LC_ALL=C rpm -q --qf '%{VERSION}\n' "$KEYTAO_PKG" 2>/dev/null)"; then
        [[ -n "$out" ]] && printf '%s\n' "$out"
      fi
      ;;
    arch)
      have_cmd pacman || return 0
      if out="$(LC_ALL=C pacman -Q "$KEYTAO_PKG" 2>/dev/null)" && [[ "$out" == "$KEYTAO_PKG "* ]]; then
        out="${out#"$KEYTAO_PKG "}"
        out="${out%-*}"
        [[ "$out" =~ ^([0-9]+\.[0-9]+\.[0-9]+)([A-Za-z].*)$ ]] && out="${BASH_REMATCH[1]}-${BASH_REMATCH[2]}"
        printf '%s\n' "$out"
      fi
      ;;
  esac
  return 0
}

run_privileged() {
  if [[ "${EUID:-$(id -u)}" -eq 0 ]]; then "$@"; else require_cmd sudo; sudo "$@"; fi
}

build_arch_package_from_deb() {
  local deb_file="$1" version="$2" arch="$3" out_dir="$4"
  require_cmd bsdtar
  local arch_pacman="x86_64" arch_ver="${version/-}" data_member
  arch_ver="${arch_ver//-/.}"
  [[ "$arch" == "arm64" ]] && arch_pacman="aarch64"
  data_member="$(bsdtar -tf "$deb_file" | grep -m 1 -E '^data\.tar' || true)"
  [[ -n "$data_member" ]] || die "安装包内容无效（缺少 data.tar）。" "Invalid package archive (missing data.tar)."
  local root_dir="$out_dir/arch-pkg-root" sz_line
  mkdir -p "$root_dir"
  bsdtar -xOf "$deb_file" "$data_member" | bsdtar -xf - -C "$root_dir"
  sz_line="$(du -sb "$root_dir")"
  cat > "$root_dir/.PKGINFO" <<EOF
pkgname = ${KEYTAO_PKG}
pkgbase = ${KEYTAO_PKG}
pkgver = ${arch_ver}-1
pkgdesc = KeyTao input method app
url = https://github.com/xkinput/keytao-app
builddate = $(date +%s)
packager = KeyTao Installer <hi@rea.ink>
size = ${sz_line%%[[:space:]]*}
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
  [[ -e "$root_dir/etc" ]] && entries+=("etc")
  [[ -e "$root_dir/usr" ]] && entries+=("usr")
  local pkg_out="$out_dir/${KEYTAO_PKG}-${arch_ver}-1-${arch_pacman}.pkg.tar"
  bsdtar -cf "$pkg_out" -C "$root_dir" "${entries[@]}"
  printf '%s\n' "$pkg_out"
}

install_package_file() {
  local family="$1" pkg_file="$2" version="$3" arch="$4"
  local -a cmd=()
  case "$family" in
    deb)
      require_cmd apt-get
      chmod 0755 "$(dirname "$pkg_file")"
      chmod 0644 "$pkg_file"
      cmd=(env DEBIAN_FRONTEND=noninteractive apt-get install -y --allow-downgrades "$pkg_file")
      info "即将使用 sudo 执行：apt-get install -y --allow-downgrades ${pkg_file}（自动安装所需依赖）。" "About to run with sudo: apt-get install -y --allow-downgrades ${pkg_file} (resolving dependencies)."
      local lists_dir="${KEYTAO_ROOT}/var/lib/apt/lists" has_lists=0
      [[ -d "$lists_dir" ]] && compgen -G "$lists_dir/*_Packages*" >/dev/null 2>&1 && has_lists=1
      (( ! has_lists )) && run_privileged env DEBIAN_FRONTEND=noninteractive apt-get update -qq </dev/null
      if ! run_privileged "${cmd[@]}" </dev/null; then
        (( has_lists )) || return 1
        info "软件源缓存可能过期，正在刷新 apt 索引后重试。" "APT cache may be stale; refreshing index and retrying."
        run_privileged env DEBIAN_FRONTEND=noninteractive apt-get update -qq </dev/null
        run_privileged "${cmd[@]}" </dev/null
      fi
      return 0
      ;;
    rpm-dnf)
      require_cmd dnf
      info "即将使用 sudo 执行：dnf install -y ${pkg_file}（自动安装所需依赖）。" "About to run with sudo: dnf install -y ${pkg_file} (resolving dependencies)."
      local post_ver="" dnf_rc=0
      run_privileged dnf install -y "$pkg_file" </dev/null || dnf_rc=$?
      post_ver="$(get_installed_version "$family")"
      # dnf ends with 0 and does nothing when the installed package is newer.
      if (( dnf_rc == 0 )) && [[ -n "$post_ver" && "$(normalize_ver "$post_ver")" != "$(normalize_ver "$version")" ]]; then
        info "即将使用 sudo 执行：dnf downgrade -y ${pkg_file}。" "About to run with sudo: dnf downgrade -y ${pkg_file}."
        run_privileged dnf downgrade -y "$pkg_file" </dev/null
      fi
      return "$dnf_rc"
      ;;
    rpm-zypper)
      require_cmd zypper
      cmd=(zypper --non-interactive install --allow-unsigned-rpm --oldpackage "$pkg_file")
      ;;
    arch)
      require_cmd pacman
      local arch_pkg sync_dir="${KEYTAO_ROOT}/var/lib/pacman/sync"
      arch_pkg="$(build_arch_package_from_deb "$pkg_file" "$version" "$arch" "$(dirname "$pkg_file")")"
      if ! [[ -d "$sync_dir" ]] || ! compgen -G "$sync_dir/*.db" >/dev/null 2>&1; then
        info "即将使用 sudo 同步 pacman 数据库并安装 ${arch_pkg}。" "About to sync pacman DB and install ${arch_pkg} with sudo."
        run_privileged pacman -Sy --noconfirm </dev/null
      fi
      cmd=(pacman -U --noconfirm "$arch_pkg")
      ;;
  esac
  info "即将使用 sudo 执行：${cmd[*]}（自动安装所需依赖）。" "About to run with sudo: ${cmd[*]} (resolving dependencies)."
  run_privileged "${cmd[@]}" </dev/null
}

do_uninstall() {
  require_linux
  detect_distro_family
  local family="$DISTRO_FAMILY"
  case "$family" in
    nixos) info "NixOS 请从配置中移除 services.keytao-app.enable = true; 并运行 sudo nixos-rebuild switch。" "On NixOS, remove services.keytao-app.enable = true; and run sudo nixos-rebuild switch."; return 0 ;;
    deb|rpm-dnf|rpm-zypper|arch) ;;
    *) die "无法识别包管理器，请手动卸载 ${KEYTAO_PKG}。" "Unknown package manager; remove ${KEYTAO_PKG} manually." ;;
  esac
  local installed_ver data_dir="${XDG_DATA_HOME:-$HOME/.local/share}/keytao"
  installed_ver="$(get_installed_version "$family")"
  if [[ -z "$installed_ver" ]]; then
    info "未检测到已安装的 KeyTao 软件包。" "KeyTao package is not installed."
    [[ -d "$data_dir" ]] && info "你的词库和方案仍在：${data_dir}" "Your dictionaries and schemes remain at: ${data_dir}"
    return 0
  fi
  local -a rm_cmd=()
  case "$family" in
    deb) require_cmd apt-get; rm_cmd=(env DEBIAN_FRONTEND=noninteractive apt-get purge -y "$KEYTAO_PKG") ;;
    rpm-dnf) require_cmd dnf; rm_cmd=(dnf remove -y "$KEYTAO_PKG") ;;
    rpm-zypper) require_cmd zypper; rm_cmd=(zypper --non-interactive remove "$KEYTAO_PKG") ;;
    arch) require_cmd pacman; rm_cmd=(pacman -R --noconfirm "$KEYTAO_PKG") ;;
  esac
  info "即将使用 sudo 卸载 ${KEYTAO_PKG}（${installed_ver}）：${rm_cmd[*]}。不会删除个人词库。" "About to remove ${KEYTAO_PKG} (${installed_ver}) with sudo: ${rm_cmd[*]}. Personal words will be kept."
  run_privileged "${rm_cmd[@]}" </dev/null
  info "已卸载 KeyTao。你的词库和方案已保留在：${data_dir}" "KeyTao has been uninstalled. Your dictionaries and schemes are kept at: ${data_dir}"
}

proc_running() { have_cmd pgrep && pgrep -u "$(id -u)" -x "$1" >/dev/null 2>&1; }

check_old_session() {
  local ime_running="$1" pid exe
  (( ime_running )) && have_cmd pgrep || return 1
  while IFS= read -r pid; do
    [[ -n "$pid" ]] || continue
    exe="$(readlink "/proc/${pid}/exe" 2>/dev/null || true)"
    [[ "$exe" == *" (deleted)" ]] && return 0
  done < <(pgrep -u "$(id -u)" -x keytao-ime 2>/dev/null || true)
  return 1
}

check_wm_autostart() {
  local main_file="$1" extra_dir="$2" pat='^[[:space:]]*(exec|exec-once)[[:space:]]*=?[[:space:]]*.*keytao-ime([[:space:]]|$)'
  [[ -f "$main_file" && -r "$main_file" ]] && grep -Eq "$pat" "$main_file" 2>/dev/null && return 0
  local -a inc=()
  [[ -n "${3:-}" ]] && inc=(--include="$3")
  [[ -d "$extra_dir" ]] && grep -rqE "${inc[@]}" "$pat" "$extra_dir" 2>/dev/null && return 0
  return 1
}

do_check() {
  detect_distro_family
  [[ "$DISTRO_FAMILY" == "nixos" ]] && { print_nixos_instructions; return 0; }
  local issues=0 config_dir="${XDG_CONFIG_HOME:-$HOME/.config}"
  local install_cmd="curl -fsSL https://keytao.rea.ink/install.sh | bash"
  report_issue() {
    issues=$((issues + 1))
    printf '%s %s -> %s %s\n' "$(msg "[问题]" "[ISSUE]")" "$(msg "$1" "$2")" "$(msg "修复:" "Fix:")" "$3"
  }

  # 1. Package & desktop files
  if [[ ! -x "${KEYTAO_ROOT}/usr/bin/keytao-app" || ! -x "${KEYTAO_ROOT}/usr/bin/keytao-ime" ]]; then
    report_issue "未安装 KeyTao 软件包（缺少 keytao-app 或 keytao-ime）" "KeyTao package is not installed (missing keytao-app or keytao-ime)" "$install_cmd"
  else
    local -a missing=()
    local f
    for f in /usr/share/applications/KeyTao.desktop /usr/share/applications/keytao-wayland-launcher.desktop \
      /usr/share/ibus/component/keytao.xml /etc/xdg/autostart/keytao-ime.desktop; do
      [[ -f "${KEYTAO_ROOT}${f}" ]] || missing+=("$f")
    done
    (( ${#missing[@]} > 0 )) && report_issue "缺少桌面集成文件：${missing[*]}" "Missing desktop integration files: ${missing[*]}" "$install_cmd"
  fi
  # 2. SSH / root / graphical session
  if [[ -n "${SSH_CONNECTION:-}" || "$(id -u)" -eq 0 ]]; then
    info "[信息] 请以普通用户在图形桌面终端中运行 --check，当前仅检查软件包。" "[INFO] Run --check as the normal user in a desktop terminal; checking the package only."
    (( issues == 0 )) || return 1
    return 0
  fi
  local session_type="${XDG_SESSION_TYPE:-}"
  if [[ -z "${DISPLAY:-}" && -z "${WAYLAND_DISPLAY:-}" && "$session_type" != "wayland" && "$session_type" != "x11" ]]; then
    info "[信息] 当前没有图形桌面会话，跳过桌面和进程检查（请在图形桌面终端中运行 --check）。" "[INFO] No graphical session detected; skipping desktop and process checks (run --check inside a desktop terminal)."
    (( issues == 0 )) || return 1
    return 0
  fi
  local desktop_lc="${XDG_CURRENT_DESKTOP:-}"
  desktop_lc="${desktop_lc,,}"
  local is_gnome=0 is_ibus=0 is_kde=0 is_sway=0 is_hypr=0 is_wayland=0 ime_running=0
  [[ "$session_type" == "wayland" || -n "${WAYLAND_DISPLAY:-}" ]] && is_wayland=1
  case "$desktop_lc" in
    *gnome*) is_gnome=1; is_ibus=1 ;;
    *unity*|*budgie*|*pantheon*|*cinnamon*) have_cmd ibus && is_ibus=1 ;;
  esac
  [[ "$desktop_lc" == *kde* || "$desktop_lc" == *plasma* ]] && is_kde=1
  [[ "$desktop_lc" == *sway* || -n "${SWAYSOCK:-}" ]] && is_sway=1
  [[ "$desktop_lc" == *hyprland* || -n "${HYPRLAND_INSTANCE_SIGNATURE:-}" ]] && is_hypr=1
  proc_running keytao-ime && ime_running=1
  # 3. Old session & daemon
  if check_old_session "$ime_running"; then
    local session_fix="注销并重新登录 (log out and log back in)"
    (( is_gnome )) && session_fix="ibus restart   # 或注销重登 / or log out and back in"
    report_issue "当前仍是安装或更新前的旧登录会话" "Still in the old login session from before install/update" "$session_fix"
  fi
  if (( ! ime_running && ! is_gnome )); then
    report_issue "keytao-ime 守护进程未运行" "keytao-ime daemon is not running" "nohup keytao-ime >/dev/null 2>&1 &"
  fi
  # 4. Environment variables & conflicting IMEs
  local -a conflicts=()
  local var val val_lc
  for var in XMODIFIERS GTK_IM_MODULE QT_IM_MODULE SDL_IM_MODULE INPUT_METHOD GLFW_IM_MODULE; do
    val="${!var:-}"
    [[ -n "$val" ]] || continue
    val_lc="${val,,}"
    if [[ "$val_lc" == *fcitx* || "$val_lc" == *uim* || "$val_lc" == *scim* || "$val_lc" == *gcin* || "$val_lc" == *hime* ]] \
      || [[ "$var" == "XMODIFIERS" && "$is_ibus" == "0" && "$val" != "@im=keytao" ]] \
      || [[ "$is_gnome" == "1" && "$var" == "GTK_IM_MODULE" && "$val_lc" != "ibus" && "$val_lc" != "wayland" ]] \
      || [[ "$is_gnome" == "1" && "$var" == "QT_IM_MODULE" && "$val_lc" != *wayland* && "$val_lc" != *ibus* ]]; then
      conflicts+=("${var}=${val}")
    fi
  done
  (( is_gnome )) && [[ -n "${IBUS_ADDRESS:-}" ]] && conflicts+=("IBUS_ADDRESS=${IBUS_ADDRESS}")
  if (( ${#conflicts[@]} > 0 )); then
    report_issue "环境变量设置了其他输入法：${conflicts[*]}" "Environment variables point to another input method: ${conflicts[*]}" \
      "grep -rnE 'XMODIFIERS|GTK_IM_MODULE|QT_IM_MODULE|SDL_IM_MODULE|INPUT_METHOD|GLFW_IM_MODULE|IBUS_ADDRESS|fcitx|uim|scim|gcin|hime' /etc/environment ~/.config/environment.d ~/.profile ~/.xprofile ~/.bashrc ~/.zshrc 2>/dev/null"
  fi
  if (( ! is_ibus && ! is_wayland )) && [[ -z "${XMODIFIERS:-}" ]]; then
    local xmod_fix="printf '\\nexport XMODIFIERS=\"@im=keytao\"\\n' >> ~/.profile"
    (( is_kde )) && xmod_fix="mkdir -p \"\${XDG_CONFIG_HOME:-\$HOME/.config}/environment.d\" && printf 'XMODIFIERS=@im=keytao\\n' > \"\${XDG_CONFIG_HOME:-\$HOME/.config}/environment.d/keytao.conf\""
    report_issue "X11 会话未设置 XMODIFIERS=@im=keytao" "XMODIFIERS=@im=keytao is not set in this X11 session" "$xmod_fix"
  fi
  if proc_running fcitx5 || proc_running fcitx; then
    report_issue "检测到 fcitx/fcitx5 正在运行，可能与 KeyTao 冲突" "fcitx/fcitx5 is running and may conflict with KeyTao" "pkill fcitx5 || pkill fcitx"
  fi
  # 5. Desktop-specific checks
  if (( is_ibus )); then
    local engines=""
    have_cmd ibus && engines="$(ibus list-engine 2>/dev/null || true)"
    [[ "${engines,,}" == *keytao* ]] || report_issue "IBus 尚未注册 keytao 引擎" "KeyTao engine is not registered in IBus" "ibus restart && ibus list-engine | grep -i keytao"
    if (( is_gnome )); then
      local sources=""
      have_cmd gsettings && sources="$(gsettings get org.gnome.desktop.input-sources sources 2>/dev/null || true)"
      if [[ -n "$sources" && "$sources" != *keytao* ]]; then
        local gnome_fix="gnome-control-center keyboard"
        ! have_cmd gnome-control-center && have_cmd ibus-setup && gnome_fix="ibus-setup"
        report_issue "GNOME 输入源中未添加 KeyTao" "KeyTao is not added to GNOME input sources" "$gnome_fix"
      fi
    fi
  fi
  if (( is_kde && is_wayland )); then
    local kw_im="" kw_cmd="kwriteconfig6" kwinrc="${config_dir}/kwinrc"
    if [[ -r "$kwinrc" ]]; then
      local in_wl=0 kline
      while IFS= read -r kline || [[ -n "$kline" ]]; do
        kline="${kline%$'\r'}"; kline="${kline#"${kline%%[![:space:]]*}"}"; kline="${kline%"${kline##*[![:space:]]}"}"
        case "$kline" in
          "[Wayland]") in_wl=1 ;;
          "["*) in_wl=0 ;;
          *) (( in_wl )) && [[ "$kline" =~ ^InputMethod(\[[^]]*\])?[[:space:]]*=[[:space:]]*(.+)$ ]] && { kw_im="${BASH_REMATCH[2]}"; break; } ;;
        esac
      done < "$kwinrc"
    fi
    ! have_cmd kwriteconfig6 && have_cmd kwriteconfig5 && kw_cmd="kwriteconfig5"
    local kw_fix="${kw_cmd} --notify --file \"\${XDG_CONFIG_HOME:-\$HOME/.config}/kwinrc\" --group Wayland --key InputMethod /usr/share/applications/keytao-wayland-launcher.desktop"
    if [[ "$kw_im" != "keytao-wayland-launcher.desktop" && "$kw_im" != */keytao-wayland-launcher.desktop ]]; then
      if [[ -n "$kw_im" ]]; then
        report_issue "KDE 虚拟键盘已配置为其他输入法（${kw_im}），KeyTao 不会自动覆盖" "KDE virtual keyboard is set to another input method (${kw_im}); KeyTao will not overwrite it" "$kw_fix"
      else
        report_issue "KDE 虚拟键盘尚未选择 KeyTao" "KDE virtual keyboard is not set to KeyTao" "$kw_fix"
      fi
    fi
  fi
  if (( is_sway )) && ! check_wm_autostart "${config_dir}/sway/config" "${config_dir}/sway/config.d"; then
    report_issue "Sway 配置中缺少 keytao-ime 开机启动" "Sway config is missing keytao-ime autostart" \
      "d=\"\${XDG_CONFIG_HOME:-\$HOME/.config}/sway\"; mkdir -p \"\$d\" && { [ -f \"\$d/config\" ] || [ ! -f /etc/sway/config ] || cp /etc/sway/config \"\$d/config\"; } && printf '\\nexec keytao-ime\\n' >> \"\$d/config\" && swaymsg reload"
  fi
  if (( is_hypr )) && ! check_wm_autostart "${config_dir}/hypr/hyprland.conf" "${config_dir}/hypr" "*.conf"; then
    report_issue "Hyprland 配置中缺少 keytao-ime 开机启动" "Hyprland config is missing keytao-ime autostart" \
      "d=\"\${XDG_CONFIG_HOME:-\$HOME/.config}/hypr\"; mkdir -p \"\$d\" && { [ -f \"\$d/hyprland.conf\" ] || [ ! -f /usr/share/hypr/hyprland.conf ] || cp /usr/share/hypr/hyprland.conf \"\$d/hyprland.conf\"; } && printf '\\nexec-once = keytao-ime\\n' >> \"\$d/hyprland.conf\" && hyprctl reload"
  fi
  (( issues == 0 )) || return 1
  info "[正常] 未发现问题。" "[OK] No issues found."
}

do_install() {
  local channel="$1" req_ver="$2"
  require_linux
  detect_distro_family
  local family="$DISTRO_FAMILY"
  case "$family" in
    nixos) print_nixos_instructions; return 0 ;;
    immutable) die "暂不支持不可变/事务型系统（${OS_NAME}），未做任何修改。" "Immutable/transactional systems (${OS_NAME}) are not supported; no changes were made." ;;
    unsupported-musl) die "暂不支持 musl libc 系统（${OS_NAME}），KeyTao 安装包需要 glibc。" "musl libc systems (${OS_NAME}) are not supported; KeyTao requires glibc." ;;
    unknown) die "暂不支持当前发行版（${OS_NAME}），未做任何修改。" "Unsupported Linux distribution (${OS_NAME}); no changes were made." ;;
  esac
  local raw_arch arch
  raw_arch="$(uname -m)"
  case "$raw_arch" in
    x86_64|amd64) arch="x64" ;;
    aarch64|arm64) arch="arm64" ;;
    *) die "暂不支持当前 CPU 架构（${raw_arch}），仅支持 x86_64 和 aarch64。" "Unsupported CPU architecture (${raw_arch}); only x86_64 and aarch64 are supported." ;;
  esac
  local host_glibc base_url pkg_format="deb"
  host_glibc="$(detect_host_glibc)"
  [[ "$host_glibc" == "musl" ]] && die "暂不支持 musl libc 系统，KeyTao 安装包需要 glibc。" "musl libc systems are not supported; KeyTao requires glibc."
  base_url="$(resolve_base_url)"
  require_cmd curl
  [[ "$family" == rpm-* ]] && pkg_format="rpm"

  _TMP_DIR="$(mktemp -d /tmp/keytao-install.XXXXXXXXXX)"
  trap '[[ -n "${_TMP_DIR:-}" ]] && rm -rf -- "$_TMP_DIR"' EXIT

  local query="arch=${arch}&format=${pkg_format}&channel=${channel}"
  [[ -n "$req_ver" ]] && query="arch=${arch}&format=${pkg_format}&version=${req_ver}"
  local meta_url="${base_url}/api/install/linux-package?${query}" meta_file="$_TMP_DIR/linux-package.txt" http_code
  http_code="$(curl -sS --retry 2 --connect-timeout 15 -o "$meta_file" -w '%{http_code}' "$meta_url")" \
    || die "获取版本信息失败：${meta_url}" "Failed to fetch release metadata from ${meta_url}."
  [[ "$http_code" == "404" ]] && die "未找到可用的 Linux (${arch}/${pkg_format}) 安装包。" "No Linux (${arch}/${pkg_format}) package found."
  [[ "$http_code" == "200" ]] || die "获取版本信息失败（HTTP ${http_code}）：${meta_url}" "Failed to fetch release metadata (HTTP ${http_code}): ${meta_url}."

  local line="" pipes="" target_ver="" pkg_url="" fallback_url="" expected_sha=""
  IFS= read -r line < "$meta_file" || true
  line="${line%$'\r'}"
  pipes="${line//[^|]/}"
  [[ "${#pipes}" -eq 3 ]] || die "发布数据格式无效。" "Invalid release metadata format."
  IFS='|' read -r target_ver pkg_url fallback_url expected_sha <<< "$line"
  [[ "$target_ver" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || die "发布数据中的版本号格式无效。" "Invalid version string in release metadata."
  [[ "$expected_sha" =~ ^[0-9a-fA-F]{64}$ ]] || die "发布数据缺少有效的 SHA-256 校验值，已中止安装。" "Release metadata is missing a valid SHA-256 checksum; aborting."
  is_trusted_url "$pkg_url" || die "下载地址不在受信任域名范围内，已中止安装。" "Download URL is not on a trusted host; aborting."

  local installed_ver
  installed_ver="$(get_installed_version "$family")"
  if [[ -n "$installed_ver" ]]; then
    if [[ "$(normalize_ver "$installed_ver")" == "$(normalize_ver "$target_ver")" ]]; then
      info "KeyTao ${target_ver} 已是最新。" "KeyTao ${target_ver} is already up to date."
      return 0
    fi
    if [[ -z "$req_ver" ]] && ver_lt "$target_ver" "$installed_ver"; then
      info "已安装更新的 KeyTao ${installed_ver}（当前通道版本为 ${target_ver}），未做任何修改。" "Newer KeyTao ${installed_ver} is already installed (channel has ${target_ver}); no changes were made."
      [[ "$channel" == "alpha" ]] || info "继续使用测试版请加 --alpha。" "Use --alpha to stay on test versions."
      info "如需回退，请运行 --version ${target_ver}。" "Use --version ${target_ver} to downgrade."
      return 0
    fi
  fi
  info "准备安装 KeyTao ${target_ver}（${arch}/${pkg_format}）。" "Preparing to install KeyTao ${target_ver} (${arch}/${pkg_format})."

  local pkg_file="$_TMP_DIR/keytao-app-${target_ver}-linux-${arch}.${pkg_format}"
  info "正在下载：${pkg_url}" "Downloading: ${pkg_url}"
  if ! curl -fSL --proto '=https' --proto-redir '=https' --retry 2 --connect-timeout 15 -o "$pkg_file" "$pkg_url"; then
    if [[ -z "$fallback_url" ]] || ! is_trusted_url "$fallback_url"; then
      die "安装包下载失败。" "Failed to download package."
    fi
    info "主线路下载失败，尝试备用地址：${fallback_url}" "Primary download failed; trying fallback: ${fallback_url}"
    curl -fSL --proto '=https' --proto-redir '=https' --retry 2 --connect-timeout 15 -o "$pkg_file" "$fallback_url" || die "安装包下载失败。" "Failed to download package."
  fi

  require_cmd sha256sum
  local actual_sha
  actual_sha="$(sha256sum -- "$pkg_file")"
  actual_sha="${actual_sha%%[[:space:]]*}"
  [[ "${actual_sha,,}" == "${expected_sha,,}" ]] || die "安装包 SHA-256 校验不匹配（期望 ${expected_sha,,}，实际 ${actual_sha,,}），已中止安装。" "Package SHA-256 mismatch (expected ${expected_sha,,}, got ${actual_sha,,}); aborting."

  check_min_glibc "$host_glibc" "$(read_package_min_glibc "$pkg_format" "$pkg_file")" "$target_ver"
  [[ "$family" != "rpm-zypper" ]] || ! LC_ALL=C rpm -qp --requires "$pkg_file" 2>/dev/null | grep -x 'procps-ng' >/dev/null \
    || die "KeyTao ${target_ver} 的安装包不支持 openSUSE，未做任何修改。想用预览版，在命令后面加 -s -- --alpha" "The KeyTao ${target_ver} package does not support openSUSE; no changes were made. For the preview, append -s -- --alpha to the command."
  install_package_file "$family" "$pkg_file" "$target_ver" "$arch"
  local final_ver
  final_ver="$(get_installed_version "$family")"
  if [[ -z "$final_ver" || "$(normalize_ver "$final_ver")" != "$(normalize_ver "$target_ver")" ]]; then
    die "安装后检测到的版本（${final_ver:-未安装}）与目标版本（${target_ver}）不一致，请检查包管理器输出。" "Installed version (${final_ver:-none}) does not match target (${target_ver}); check package manager output."
  fi
  info "KeyTao ${target_ver} 已安装完成。请注销并重新登录，然后打开 KeyTao 安装方案。" "KeyTao ${target_ver} is installed. Log out and back in, then open KeyTao to install a scheme."
}

main() {
  local mode="install" channel="stable" req_ver=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --alpha) channel="alpha" ;;
      --version|--version=*)
        if [[ "$1" == "--version" ]]; then shift; req_ver="${1:-}"; else req_ver="${1#--version=}"; fi
        req_ver="${req_ver#v}"
        [[ -n "$req_ver" ]] || die "选项 --version 需要指定版本号。" "Option --version requires a version value."
        ;;
      --check) mode="check" ;;
      --uninstall) mode="uninstall" ;;
      -h|--help) info "用法: install.sh [--alpha | --version VER | --check | --uninstall | -h]" "Usage: install.sh [--alpha | --version VER | --check | --uninstall | -h]"; return 0 ;;
      *) die "未知参数：$1（使用 --help 查看用法）" "Unknown option: $1 (use --help for usage)" ;;
    esac
    shift
  done
  [[ -z "$req_ver" || "$req_ver" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || die "版本号格式无效：${req_ver}" "Invalid version format: ${req_ver}"
  case "$mode" in
    install) do_install "$channel" "$req_ver" ;;
    check) do_check ;;
    uninstall) do_uninstall ;;
  esac
}

main "$@"
}
