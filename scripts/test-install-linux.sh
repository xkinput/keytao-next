#!/usr/bin/env bash
# Offline unit & fake-root tests for public/install.sh.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="$REPO_ROOT/public/install.sh"

PASS=0
FAIL=0
TMP_BASE="$(mktemp -d "${TMPDIR:-/tmp}/keytao-install-test.XXXXXXXXXX")"
trap 'rm -rf -- "$TMP_BASE"' EXIT

assert_eq() {
  local name="$1" expected="$2" actual="$3"
  if [[ "$expected" == "$actual" ]]; then
    PASS=$((PASS + 1))
  else
    printf 'FAIL [%s]: expected=%q actual=%q\n' "$name" "$expected" "$actual" >&2
    FAIL=$((FAIL + 1))
  fi
}

assert_contains() {
  local name="$1" haystack="$2" needle="$3"
  if [[ "$haystack" == *"$needle"* ]]; then
    PASS=$((PASS + 1))
  else
    printf 'FAIL [%s]: expected output to contain %q\n--- output ---\n%s\n--------------\n' "$name" "$needle" "$haystack" >&2
    FAIL=$((FAIL + 1))
  fi
}

assert_not_contains() {
  local name="$1" haystack="$2" needle="$3"
  if [[ "$haystack" != *"$needle"* ]]; then
    PASS=$((PASS + 1))
  else
    printf 'FAIL [%s]: expected output NOT to contain %q\n--- output ---\n%s\n--------------\n' "$name" "$needle" "$haystack" >&2
    FAIL=$((FAIL + 1))
  fi
}

# 0. Static safety checks on public/install.sh
if grep -Eq '\beval\b' "$SCRIPT"; then
  printf 'FAIL [no-eval]: public/install.sh must not use eval\n' >&2
  FAIL=$((FAIL + 1))
else
  PASS=$((PASS + 1))
fi

if grep -Eq '(3\.0\.4|4\.0\.0|2\.35|2\.36|2\.38|2\.39)' "$SCRIPT"; then
  printf 'FAIL [no-hardcoded-versions]: public/install.sh must not hardcode KeyTao or glibc versions\n' >&2
  FAIL=$((FAIL + 1))
else
  PASS=$((PASS + 1))
fi

# Source library functions for direct unit testing
export KEYTAO_INSTALL_LIB_ONLY=1
# shellcheck source=../public/install.sh disable=SC1091
source "$SCRIPT"
unset KEYTAO_INSTALL_LIB_ONLY

# 1. Distro family detection with fake roots (including ID_LIKE derivatives)
make_fake_root() {
  local name="$1" os_release="$2" extra="${3:-}"
  local root="$TMP_BASE/root-$name"
  mkdir -p "$root/etc"
  if [[ -n "$os_release" ]]; then
    printf '%s\n' "$os_release" > "$root/etc/os-release"
  fi
  if [[ "$extra" == "nixos-marker" ]]; then
    touch "$root/etc/NIXOS"
  fi
  printf '%s' "$root"
}

check_distro() {
  local name="$1" os_release="$2" expected="$3" extra="${4:-}"
  local root
  root="$(make_fake_root "$name" "$os_release" "$extra")"
  local got
  got="$(KEYTAO_ROOT="$root" detect_distro_family)"
  assert_eq "distro:$name" "$expected" "$got"
}

check_distro ubuntu 'ID=ubuntu' deb
check_distro mint $'ID=linuxmint\nID_LIKE="ubuntu debian"' deb
check_distro debian 'ID=debian' deb
check_distro fedora 'ID=fedora' rpm-dnf
check_distro nobara $'ID=nobara\nID_LIKE=fedora' rpm-dnf
check_distro tumbleweed $'ID="opensuse-tumbleweed"\nID_LIKE="opensuse suse"' rpm-zypper
check_distro arch 'ID=arch' arch
check_distro manjaro $'ID=manjaro\nID_LIKE=arch' arch
check_distro nixos-id 'ID=nixos' nixos
check_distro nixos-file '' nixos nixos-marker
check_distro alpine 'ID=alpine' unsupported-musl
check_distro unknown 'ID=slackware' unknown

# 2. Architecture detection
assert_eq "arch:x86_64" "x64" "$(KEYTAO_UNAME_M=x86_64 detect_arch)"
assert_eq "arch:aarch64" "arm64" "$(KEYTAO_UNAME_M=aarch64 detect_arch)"
assert_eq "arch:armv7l" "unsupported:armv7l" "$(KEYTAO_UNAME_M=armv7l detect_arch)"

# 3. Version comparison
if version_lt "2.35" "2.38"; then PASS=$((PASS + 1)); else FAIL=$((FAIL + 1)); printf 'FAIL [ver:2.35<2.38]\n' >&2; fi
if version_lt "2.39" "2.39"; then FAIL=$((FAIL + 1)); printf 'FAIL [ver:2.39<2.39]\n' >&2; else PASS=$((PASS + 1)); fi
if version_lt "2.40" "2.38"; then FAIL=$((FAIL + 1)); printf 'FAIL [ver:2.40<2.38]\n' >&2; else PASS=$((PASS + 1)); fi
if version_lt "2.9" "2.10"; then PASS=$((PASS + 1)); else FAIL=$((FAIL + 1)); printf 'FAIL [ver:2.9<2.10]\n' >&2; fi

# 4. JSON parsing across python3, jq, and pure awk
FAKE_SHA_STABLE="$(printf 'fake-deb-stable' | compute_sha256 /dev/stdin)"
FAKE_SHA_ALPHA="$(printf 'fake-rpm-alpha' | compute_sha256 /dev/stdin)"
FAKE_SHA_OLD="$(printf 'fake-deb-old' | compute_sha256 /dev/stdin)"

API_FIXTURE="$TMP_BASE/api.json"
cat > "$API_FIXTURE" <<EOF
{
  "source": "cdn",
  "stable": {
    "tag": "v3.0.4",
    "version": "3.0.4",
    "platforms": {
      "linux": [
        {
          "id": "linux-deb-x64",
          "platform": "linux",
          "arch": "x64",
          "format": "deb",
          "sha256": "${FAKE_SHA_STABLE}",
          "url": "https://dl.keytao.rea.ink/releases/app/v3.0.4/keytao-app-3.0.4-linux-x64.deb",
          "fallbackUrl": "https://github.com/xkinput/keytao-app/releases/download/v3.0.4/keytao-app-3.0.4-linux-x64.deb"
        }
      ]
    }
  },
  "alpha": {
    "tag": "v4.0.0-alpha.4",
    "version": "4.0.0-alpha.4",
    "platforms": {
      "linux": [
        {
          "id": "linux-rpm-arm64",
          "platform": "linux",
          "arch": "arm64",
          "format": "rpm",
          "sha256": "${FAKE_SHA_ALPHA}",
          "url": "https://dl.keytao.rea.ink/releases/app/v4.0.0-alpha.4/keytao-app-4.0.0-alpha.4-linux-arm64.rpm",
          "fallbackUrl": ""
        }
      ]
    }
  }
}
EOF

INDEX_FIXTURE="$TMP_BASE/index.json"
cat > "$INDEX_FIXTURE" <<EOF
{
  "releases": [
    {
      "tag": "exact-v3.0.3",
      "runtime": "exact",
      "assets": [
        {"name": "keytao-app-3.0.3-linux-x64.deb", "sha256": "0000000000000000000000000000000000000000000000000000000000000000"}
      ]
    },
    {
      "tag": "v3.0.3",
      "runtime": "flutter",
      "assets": [
        {"name": "keytao-app-3.0.3-linux-x64.deb", "sha256": "${FAKE_SHA_OLD}"}
      ]
    }
  ]
}
EOF

for parser in python3 jq awk; do
  if [[ "$parser" != "awk" ]] && ! command -v "$parser" >/dev/null 2>&1; then
    continue
  fi
  out_s="$(KEYTAO_JSON_PARSER="$parser" parse_release_json app-release stable x64 deb "" "$API_FIXTURE")"
  assert_eq "json-$parser:stable" \
    "3.0.4|https://dl.keytao.rea.ink/releases/app/v3.0.4/keytao-app-3.0.4-linux-x64.deb|https://github.com/xkinput/keytao-app/releases/download/v3.0.4/keytao-app-3.0.4-linux-x64.deb|${FAKE_SHA_STABLE}|" \
    "$out_s"

  out_a="$(KEYTAO_JSON_PARSER="$parser" parse_release_json app-release alpha arm64 rpm "" "$API_FIXTURE")"
  assert_eq "json-$parser:alpha-empty-fallback" \
    "4.0.0-alpha.4|https://dl.keytao.rea.ink/releases/app/v4.0.0-alpha.4/keytao-app-4.0.0-alpha.4-linux-arm64.rpm||${FAKE_SHA_ALPHA}|" \
    "$out_a"

  out_i="$(KEYTAO_JSON_PARSER="$parser" parse_release_json cdn-index version x64 deb "3.0.3" "$INDEX_FIXTURE")"
  assert_eq "json-$parser:cdn-index-skips-exact" \
    "3.0.3|https://dl.keytao.rea.ink/releases/app/v3.0.3/keytao-app-3.0.3-linux-x64.deb|https://github.com/xkinput/keytao-app/releases/download/v3.0.3/keytao-app-3.0.3-linux-x64.deb|${FAKE_SHA_OLD}|" \
    "$out_i"
done

# 5. Mocked end-to-end installer flows (no root, no network)
MOCK_BIN="$TMP_BASE/mock-bin"
MOCK_LOG="$TMP_BASE/mock.log"
FAKE_DEB_PAYLOAD="$TMP_BASE/fake.deb"
printf 'fake-deb-stable' > "$FAKE_DEB_PAYLOAD"
mkdir -p "$MOCK_BIN"

cat > "$MOCK_BIN/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
out=""
url=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
case "$url" in
  *app-release*) cp "$MOCK_API_FILE" "$out" ;;
  *index.json*) cp "$MOCK_INDEX_FILE" "$out" ;;
  *.deb|*.rpm) cp "$MOCK_PKG_FILE" "$out" ;;
  *) exit 22 ;;
esac
EOF
cat > "$MOCK_BIN/dpkg-deb" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "${MOCK_DEB_DEPENDS:-libgtk-3-0t64, libc6 (>= 2.38)}"
EOF
cat > "$MOCK_BIN/dpkg-query" <<'EOF'
#!/usr/bin/env bash
if [[ -n "${MOCK_INSTALLED_VER:-}" ]]; then
  printf 'install ok installed\t%s\n' "$MOCK_INSTALLED_VER"
  exit 0
fi
exit 1
EOF
cat > "$MOCK_BIN/sudo" <<'EOF'
#!/usr/bin/env bash
printf 'sudo %s\n' "$*" >> "$MOCK_LOG"
"$@"
EOF
cat > "$MOCK_BIN/apt-get" <<'EOF'
#!/usr/bin/env bash
printf 'apt-get %s\n' "$*" >> "$MOCK_LOG"
EOF
chmod +x "$MOCK_BIN/"*

UBU_ROOT="$(make_fake_root e2e-ubu 'ID=ubuntu')"
mkdir -p "$UBU_ROOT/var/lib/apt/lists"
touch "$UBU_ROOT/var/lib/apt/lists/archive_Packages"

# 5a. NixOS prints config and exits 0 without calling sudo
NIX_ROOT="$(make_fake_root e2e-nix 'ID=nixos')"
: > "$MOCK_LOG"
nix_out="$(LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$NIX_ROOT" KEYTAO_UNAME_S=Linux KEYTAO_UNAME_M=x86_64 bash "$SCRIPT" 2>&1)"
assert_contains "nixos:config" "$nix_out" "services.keytao-app.enable = true;"
assert_eq "nixos:no-sudo" "" "$(cat "$MOCK_LOG")"

# 5b. Old glibc (2.35 < 2.38) refuses cleanly and does NOT invoke sudo/apt-get
: > "$MOCK_LOG"
set +e
old_glibc_out="$(
  PATH="$MOCK_BIN:$PATH" LC_ALL=zh_CN.UTF-8 \
  KEYTAO_ROOT="$UBU_ROOT" KEYTAO_UNAME_S=Linux KEYTAO_UNAME_M=x86_64 KEYTAO_GLIBC_VERSION=2.35 \
  MOCK_API_FILE="$API_FIXTURE" MOCK_INDEX_FILE="$INDEX_FIXTURE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" \
  MOCK_DEB_DEPENDS="libegl1, libc6 (>= 2.38)" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
old_glibc_rc=$?
set -e
assert_eq "old-glibc:rc" "1" "$old_glibc_rc"
assert_contains "old-glibc:msg" "$old_glibc_out" "glibc (2.35)"
assert_eq "old-glibc:no-sudo" "" "$(cat "$MOCK_LOG")"

# 5c. SHA-256 mismatch refuses cleanly and does NOT invoke sudo/apt-get
BAD_PKG="$TMP_BASE/bad.deb"
printf 'corrupted-bytes' > "$BAD_PKG"
: > "$MOCK_LOG"
set +e
bad_sha_out="$(
  PATH="$MOCK_BIN:$PATH" LC_ALL=en_US.UTF-8 \
  KEYTAO_ROOT="$UBU_ROOT" KEYTAO_UNAME_S=Linux KEYTAO_UNAME_M=x86_64 KEYTAO_GLIBC_VERSION=2.39 \
  MOCK_API_FILE="$API_FIXTURE" MOCK_INDEX_FILE="$INDEX_FIXTURE" MOCK_PKG_FILE="$BAD_PKG" \
  MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
bad_sha_rc=$?
set -e
assert_eq "bad-sha:rc" "1" "$bad_sha_rc"
assert_contains "bad-sha:en-msg" "$bad_sha_out" "SHA-256 mismatch"
assert_eq "bad-sha:no-sudo" "" "$(cat "$MOCK_LOG")"

# 5d. Valid install on glibc 2.39 succeeds and explains sudo action
: > "$MOCK_LOG"
ok_out="$(
  PATH="$MOCK_BIN:$PATH" LC_ALL=zh_CN.UTF-8 \
  KEYTAO_ROOT="$UBU_ROOT" KEYTAO_UNAME_S=Linux KEYTAO_UNAME_M=x86_64 KEYTAO_GLIBC_VERSION=2.39 \
  MOCK_API_FILE="$API_FIXTURE" MOCK_INDEX_FILE="$INDEX_FIXTURE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" \
  MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
assert_contains "install-ok:sudo-notice" "$ok_out" "即将使用 sudo"
assert_contains "install-ok:done" "$ok_out" "已安装完成"
assert_contains "install-ok:apt-called" "$(cat "$MOCK_LOG")" "apt-get install -y"

# 5e. Second run when already at latest version prints "已是最新" and skips sudo
: > "$MOCK_LOG"
dup_out="$(
  PATH="$MOCK_BIN:$PATH" LC_ALL=zh_CN.UTF-8 \
  KEYTAO_ROOT="$UBU_ROOT" KEYTAO_UNAME_S=Linux KEYTAO_UNAME_M=x86_64 KEYTAO_GLIBC_VERSION=2.39 \
  MOCK_API_FILE="$API_FIXTURE" MOCK_INDEX_FILE="$INDEX_FIXTURE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" \
  MOCK_INSTALLED_VER="3.0.4" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
assert_contains "second-run:zh" "$dup_out" "已是最新"
assert_eq "second-run:no-sudo" "" "$(cat "$MOCK_LOG")"

# 5f. English locale when LANG is not Chinese
dup_en_out="$(
  PATH="$MOCK_BIN:$PATH" LC_ALL=en_US.UTF-8 \
  KEYTAO_ROOT="$UBU_ROOT" KEYTAO_UNAME_S=Linux KEYTAO_UNAME_M=x86_64 KEYTAO_GLIBC_VERSION=2.39 \
  MOCK_API_FILE="$API_FIXTURE" MOCK_INDEX_FILE="$INDEX_FIXTURE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" \
  MOCK_INSTALLED_VER="3.0.4" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
assert_contains "second-run:en" "$dup_en_out" "already up to date"

# 5g. --uninstall keeps user words and prints their location
FAKE_HOME="$TMP_BASE/home"
mkdir -p "$FAKE_HOME/.local/share/keytao"
printf 'custom-word\n' > "$FAKE_HOME/.local/share/keytao/user.dict.yaml"
: > "$MOCK_LOG"
uninst_out="$(
  PATH="$MOCK_BIN:$PATH" LC_ALL=zh_CN.UTF-8 \
  KEYTAO_ROOT="$UBU_ROOT" KEYTAO_HOME="$FAKE_HOME" XDG_DATA_HOME="" \
  KEYTAO_UNAME_S=Linux MOCK_INSTALLED_VER="3.0.4" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" --uninstall 2>&1
)"
assert_contains "uninstall:apt-purge" "$(cat "$MOCK_LOG")" "apt-get purge -y key-tao"
assert_contains "uninstall:keeps-words-msg" "$uninst_out" "$FAKE_HOME/.local/share/keytao"
if [[ -f "$FAKE_HOME/.local/share/keytao/user.dict.yaml" ]]; then
  PASS=$((PASS + 1))
else
  printf 'FAIL [uninstall:data-kept]\n' >&2
  FAIL=$((FAIL + 1))
fi

# 6. --check scenarios (read-only)
INSTALLED_ROOT="$TMP_BASE/root-installed"
mkdir -p "$INSTALLED_ROOT/usr/bin" \
  "$INSTALLED_ROOT/usr/share/applications" \
  "$INSTALLED_ROOT/usr/share/ibus/component" \
  "$INSTALLED_ROOT/etc/xdg/autostart"
touch "$INSTALLED_ROOT/usr/bin/keytao-app" "$INSTALLED_ROOT/usr/bin/keytao-ime"
chmod +x "$INSTALLED_ROOT/usr/bin/keytao-app" "$INSTALLED_ROOT/usr/bin/keytao-ime"
touch "$INSTALLED_ROOT/usr/share/applications/KeyTao.desktop" \
  "$INSTALLED_ROOT/usr/share/applications/keytao-wayland-launcher.desktop" \
  "$INSTALLED_ROOT/usr/share/ibus/component/keytao.xml" \
  "$INSTALLED_ROOT/etc/xdg/autostart/keytao-ime.desktop"

# 6a. Headless container (no graphical session) -> exits 0, sensible message
headless_out="$(
  env -u DISPLAY -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE \
  LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:headless" "$headless_out" "没有图形桌面会话"

# 6b. Missing package -> exits 1 and suggests install command
EMPTY_ROOT="$TMP_BASE/root-empty"
mkdir -p "$EMPTY_ROOT"
set +e
missing_out="$(
  env -u DISPLAY -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE \
  LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$EMPTY_ROOT" \
  bash "$SCRIPT" --check 2>&1
)"
missing_rc=$?
set -e
assert_eq "check:missing-rc" "1" "$missing_rc"
assert_contains "check:missing-fix" "$missing_out" "https://keytao.rea.ink/install.sh"

# 6c. GNOME with missing IBus engine, missing input source, old session, daemon stopped, conflicting env
set +e
gnome_out="$(
  LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" \
  XDG_CURRENT_DESKTOP=ubuntu:GNOME XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=fcitx IBUS_ADDRESS=unix:path=/tmp/bad \
  KEYTAO_CHECK_RUNNING_PROCS="fcitx5" \
  KEYTAO_CHECK_OLD_SESSION=1 \
  KEYTAO_CHECK_IBUS_ENGINES="xkb:us::eng" \
  KEYTAO_CHECK_GNOME_SOURCES="[('xkb', 'us')]" \
  bash "$SCRIPT" --check 2>&1
)"
gnome_rc=$?
set -e
assert_eq "check:gnome-rc" "1" "$gnome_rc"
assert_contains "check:gnome-old-session" "$gnome_out" "旧登录会话"
assert_contains "check:gnome-daemon" "$gnome_out" "keytao-ime"
assert_contains "check:gnome-env" "$gnome_out" "XMODIFIERS=@im=fcitx"
assert_contains "check:gnome-fcitx" "$gnome_out" "fcitx"
assert_contains "check:gnome-ibus" "$gnome_out" "ibus restart"
assert_contains "check:gnome-source" "$gnome_out" "GNOME 输入源"

# 6d. KDE Wayland missing kwinrc InputMethod vs configured
KDE_HOME="$TMP_BASE/kde-home"
mkdir -p "$KDE_HOME/.config"
set +e
kde_bad="$(
  LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" KEYTAO_HOME="$KDE_HOME" XDG_CONFIG_HOME="$KDE_HOME/.config" \
  XDG_CURRENT_DESKTOP=KDE XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao KEYTAO_CHECK_RUNNING_PROCS="keytao-ime" KEYTAO_CHECK_OLD_SESSION=0 \
  bash "$SCRIPT" --check 2>&1
)"
kde_bad_rc=$?
set -e
assert_eq "check:kde-missing-rc" "1" "$kde_bad_rc"
assert_contains "check:kde-missing-fix" "$kde_bad" "keytao-wayland-launcher.desktop"

cat > "$KDE_HOME/.config/kwinrc" <<'EOF'
[Wayland]
InputMethod=keytao-wayland-launcher.desktop
EOF
kde_ok="$(
  LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" KEYTAO_HOME="$KDE_HOME" XDG_CONFIG_HOME="$KDE_HOME/.config" \
  XDG_CURRENT_DESKTOP=KDE XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao KEYTAO_CHECK_RUNNING_PROCS="keytao-ime" KEYTAO_CHECK_OLD_SESSION=0 \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:kde-ok" "$kde_ok" "未发现问题"

# 6e. Sway & Hyprland missing autostart vs configured
SWAY_HOME="$TMP_BASE/sway-home"
mkdir -p "$SWAY_HOME/.config/sway" "$SWAY_HOME/.config/hypr"
touch "$SWAY_HOME/.config/sway/config" "$SWAY_HOME/.config/hypr/hyprland.conf"

set +e
sway_bad="$(
  LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" KEYTAO_HOME="$SWAY_HOME" XDG_CONFIG_HOME="$SWAY_HOME/.config" \
  XDG_CURRENT_DESKTOP=sway XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao KEYTAO_CHECK_RUNNING_PROCS="keytao-ime" KEYTAO_CHECK_OLD_SESSION=0 \
  bash "$SCRIPT" --check 2>&1
)"
set -e
assert_contains "check:sway-missing" "$sway_bad" "exec keytao-ime"

printf 'exec keytao-ime\n' > "$SWAY_HOME/.config/sway/config"
sway_ok="$(
  LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" KEYTAO_HOME="$SWAY_HOME" XDG_CONFIG_HOME="$SWAY_HOME/.config" \
  XDG_CURRENT_DESKTOP=sway XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao KEYTAO_CHECK_RUNNING_PROCS="keytao-ime" KEYTAO_CHECK_OLD_SESSION=0 \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:sway-ok" "$sway_ok" "未发现问题"

set +e
hypr_bad="$(
  LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" KEYTAO_HOME="$SWAY_HOME" XDG_CONFIG_HOME="$SWAY_HOME/.config" \
  XDG_CURRENT_DESKTOP=Hyprland XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao KEYTAO_CHECK_RUNNING_PROCS="keytao-ime" KEYTAO_CHECK_OLD_SESSION=0 \
  bash "$SCRIPT" --check 2>&1
)"
set -e
assert_contains "check:hypr-missing" "$hypr_bad" "exec-once = keytao-ime"

printf 'exec-once = keytao-ime\n' > "$SWAY_HOME/.config/hypr/hyprland.conf"
hypr_ok="$(
  LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" KEYTAO_HOME="$SWAY_HOME" XDG_CONFIG_HOME="$SWAY_HOME/.config" \
  XDG_CURRENT_DESKTOP=Hyprland XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao KEYTAO_CHECK_RUNNING_PROCS="keytao-ime" KEYTAO_CHECK_OLD_SESSION=0 \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:hypr-ok" "$hypr_ok" "未发现问题"

printf 'Summary: %d passed, %d failed\n' "$PASS" "$FAIL"
(( FAIL == 0 ))
