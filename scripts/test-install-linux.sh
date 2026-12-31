#!/usr/bin/env bash
# Offline fake-root & restricted-PATH tests for public/install.sh.
# Runs public/install.sh with a PATH containing ONLY bash, coreutils, grep, sed,
# and mocked curl / package managers — no awk, python3, jq, or perl.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="${SCRIPT:-$REPO_ROOT/public/install.sh}"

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

# 0. Static safety & constraint checks on public/install.sh
if grep -Eq '\b(eval|awk|python|python3|jq|perl)\b' "$SCRIPT"; then
  printf 'FAIL [no-banned-tools]: public/install.sh must not reference eval/awk/python/jq/perl\n' >&2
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

if grep -Eq '(KEYTAO_CHECK_|KEYTAO_JSON_PARSER|KEYTAO_INSTALL_LIB_ONLY|KEYTAO_UNAME_|KEYTAO_GLIBC_VERSION|KEYTAO_HOME)' "$SCRIPT"; then
  printf 'FAIL [no-test-switches]: public/install.sh must not contain test-only env switches\n' >&2
  FAIL=$((FAIL + 1))
else
  PASS=$((PASS + 1))
fi

line_count="$(wc -l < "$SCRIPT")"
if (( line_count <= 600 )); then
  PASS=$((PASS + 1))
else
  printf 'FAIL [line-count]: public/install.sh has %d lines (must be <= 600)\n' "$line_count" >&2
  FAIL=$((FAIL + 1))
fi

# 1. Build a minimal allowed PATH (bash + coreutils + grep + sed only; no awk/python/jq/perl)
SAFE_BIN="$TMP_BASE/safe-bin"
mkdir -p "$SAFE_BIN"
for tool in bash cat chmod cp date dirname du env grep head id mkdir mktemp printf readlink rm sed sha256sum sort stat tail tr touch wc; do
  resolved="$(command -v "$tool" 2>/dev/null || true)"
  if [[ -z "$resolved" ]]; then
    printf 'FAIL [setup]: required test tool %s not found on host\n' "$tool" >&2
    exit 1
  fi
  ln -s "$resolved" "$SAFE_BIN/$tool"
done

for forbidden in awk python python3 jq perl; do
  if PATH="$SAFE_BIN" command -v "$forbidden" >/dev/null 2>&1; then
    printf 'FAIL [restricted-path]: %s must not exist in SAFE_BIN\n' "$forbidden" >&2
    FAIL=$((FAIL + 1))
  else
    PASS=$((PASS + 1))
  fi
done

# 2. Build mocked commands (replaces system commands via PATH instead of env switches)
MOCK_BIN="$TMP_BASE/mock-bin"
MOCK_LOG="$TMP_BASE/mock.log"
MOCK_CURL_LOG="$TMP_BASE/curl.log"
MOCK_CURL_ARGS="$TMP_BASE/curl-args.log"
MOCK_STATE_VER="$TMP_BASE/installed-ver.state"
MOCK_PKGINFO="$TMP_BASE/pkginfo.out"
MOCK_LOCALE_LOG="$TMP_BASE/locale.log"
mkdir -p "$MOCK_BIN"

cat > "$MOCK_BIN/uname" <<'EOF'
#!/usr/bin/env bash
[[ -n "${MOCK_UNAME_LOG:-}" ]] && printf 'uname %s\n' "$*" >> "$MOCK_UNAME_LOG"
case "${1:--s}" in
  -s) printf '%s\n' "${MOCK_UNAME_S:-Linux}" ;;
  -m) printf '%s\n' "${MOCK_UNAME_M:-x86_64}" ;;
  *) printf '%s\n' "${MOCK_UNAME_S:-Linux}" ;;
esac
EOF

cat > "$MOCK_BIN/getconf" <<'EOF'
#!/usr/bin/env bash
if [[ "${MOCK_GLIBC:-2.39}" == "none" ]]; then
  exit 1
fi
printf 'glibc %s\n' "${MOCK_GLIBC:-2.39}"
EOF

cat > "$MOCK_BIN/ldd" <<'EOF'
#!/usr/bin/env bash
if [[ "${MOCK_LDD_MUSL:-0}" == "1" ]]; then
  printf 'musl libc (x86_64)\nVersion 1.2.5\n'
else
  printf 'ldd (GNU libc) %s\n' "${MOCK_LDD_VER:-2.39}"
fi
EOF

cat > "$MOCK_BIN/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ -n "${MOCK_CURL_ARGS:-}" ]] && printf '%s\n' "$*" >> "$MOCK_CURL_ARGS"
out=""
write_fmt=""
url=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -w) write_fmt="$2"; shift 2 ;;
    --retry|--connect-timeout|--proto|--proto-redir) shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
if [[ -n "${MOCK_CURL_LOG:-}" ]]; then
  printf '%s\n' "$url" >> "$MOCK_CURL_LOG"
fi
case "$url" in
  */api/install/linux-package*)
    code="${MOCK_META_CODE:-200}"
    if [[ "$code" == "200" ]]; then
      printf '%s\n' "${MOCK_META_LINE:-}" > "$out"
    else
      : > "$out"
    fi
    if [[ -n "$write_fmt" ]]; then
      printf '%s' "$code"
    fi
    ;;
  *.deb|*.rpm)
    if [[ "${MOCK_FAIL_PRIMARY:-0}" == "1" && "$url" == https://dl.keytao.rea.ink/* ]]; then
      exit 22
    fi
    cp "$MOCK_PKG_FILE" "$out"
    ;;
  *)
    exit 22
    ;;
esac
EOF

cat > "$MOCK_BIN/dpkg-deb" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "${MOCK_DEB_DEPENDS:-libgtk-3-0t64, libc6 (>= 2.38)}"
EOF

cat > "$MOCK_BIN/dpkg-query" <<'EOF'
#!/usr/bin/env bash
[[ -n "${MOCK_LOCALE_LOG:-}" ]] && printf 'dpkg-query:%s\n' "${LC_ALL:-}" >> "$MOCK_LOCALE_LOG"
ver=""
if [[ -n "${MOCK_STATE_VER:-}" && -r "$MOCK_STATE_VER" ]]; then
  ver="$(cat "$MOCK_STATE_VER")"
else
  ver="${MOCK_INSTALLED_VER:-}"
fi
if [[ -n "$ver" ]]; then
  printf 'install ok installed\t%s\n' "$ver"
  exit 0
fi
exit 1
EOF

cat > "$MOCK_BIN/rpm" <<'EOF'
#!/usr/bin/env bash
case "${1:-}" in
  -qp)
    printf '%s\n' "${MOCK_RPM_REQUIRES:-libc.so.6(GLIBC_2.38)(64bit)}"
    ;;
  -q)
    [[ -n "${MOCK_LOCALE_LOG:-}" ]] && printf 'rpm:%s\n' "${LC_ALL:-}" >> "$MOCK_LOCALE_LOG"
    ver=""
    if [[ -n "${MOCK_STATE_VER:-}" && -r "$MOCK_STATE_VER" ]]; then
      ver="$(cat "$MOCK_STATE_VER")"
    else
      ver="${MOCK_INSTALLED_VER:-}"
    fi
    if [[ -n "$ver" ]]; then
      printf '%s\n' "$ver"
      exit 0
    fi
    if [[ "${MOCK_RPM_LOCALIZED:-0}" == "1" || "${LC_ALL:-}" != "C" ]]; then
      printf '未安装软件包 key-tao\n'
    else
      printf 'package key-tao is not installed\n'
    fi
    exit 1
    ;;
esac
EOF

cat > "$MOCK_BIN/pacman" <<'EOF'
#!/usr/bin/env bash
if [[ "${1:-}" == "-Q" ]]; then
  [[ -n "${MOCK_LOCALE_LOG:-}" ]] && printf 'pacman:%s\n' "${LC_ALL:-}" >> "$MOCK_LOCALE_LOG"
  ver=""
  if [[ -n "${MOCK_STATE_VER:-}" && -r "$MOCK_STATE_VER" ]]; then
    ver="$(cat "$MOCK_STATE_VER")"
  else
    ver="${MOCK_INSTALLED_VER:-}"
  fi
  if [[ -n "$ver" ]]; then
    printf 'key-tao %s-1\n' "$ver"
    exit 0
  fi
  exit 1
fi
printf 'pacman %s\n' "$*" >> "$MOCK_LOG"
if [[ "${1:-}" == "-U" && "${MOCK_PM_NOOP:-0}" != "1" && -n "${MOCK_STATE_VER:-}" ]]; then
  pkg="${@: -1}"
  base="${pkg##*/}"
  base="${base#key-tao-}"
  printf '%s' "${base%%-1-*}" > "$MOCK_STATE_VER"
elif [[ "${1:-}" == "-R" && -n "${MOCK_STATE_VER:-}" ]]; then
  : > "$MOCK_STATE_VER"
fi
EOF

cat > "$MOCK_BIN/bsdtar" <<'EOF'
#!/usr/bin/env bash
case "${1:-}" in
  -tf)
    printf 'debian-binary\ncontrol.tar.zst\ndata.tar.zst\n'
    ;;
  -xOf)
    if [[ "${2:-}" == "-" ]]; then
      printf 'Package: key-tao\nDepends: %s\n' "${MOCK_DEB_DEPENDS:-libc6 (>= 2.38)}"
    else
      printf 'fake-tar-stream\n'
    fi
    ;;
  -xf)
    mkdir -p "$4/usr/bin" "$4/etc/xdg/autostart"
    printf '#!/bin/sh\n' > "$4/usr/bin/keytao-ime"
    ;;
  -cf)
    if [[ -n "${MOCK_PKGINFO:-}" && -f "$4/.PKGINFO" ]]; then
      cp "$4/.PKGINFO" "$MOCK_PKGINFO"
    fi
    printf 'fake-pkg-tar\n' > "$2"
    ;;
esac
EOF

cat > "$MOCK_BIN/sudo" <<'EOF'
#!/usr/bin/env bash
printf 'sudo %s\n' "$*" >> "$MOCK_LOG"
"$@"
EOF

cat > "$MOCK_BIN/apt-get" <<'EOF'
#!/usr/bin/env bash
printf 'apt-get %s\n' "$*" >> "$MOCK_LOG"
if [[ " $* " == *" install "* && "${MOCK_PM_NOOP:-0}" != "1" && -n "${MOCK_STATE_VER:-}" ]]; then
  if [[ -n "${MOCK_NEXT_VER:-}" ]]; then
    printf '%s' "$MOCK_NEXT_VER" > "$MOCK_STATE_VER"
  else
    pkg="${@: -1}"
    base="${pkg##*/}"
    base="${base#keytao-app-}"
    printf '%s' "${base%-linux-*}" > "$MOCK_STATE_VER"
  fi
elif [[ " $* " == *" purge "* && -n "${MOCK_STATE_VER:-}" ]]; then
  : > "$MOCK_STATE_VER"
fi
EOF

cat > "$MOCK_BIN/dnf" <<'EOF'
#!/usr/bin/env bash
printf 'dnf %s\n' "$*" >> "$MOCK_LOG"
if [[ "${1:-}" == "install" && "${MOCK_DNF_REJECT_INSTALL:-0}" == "1" ]]; then
  exit "${MOCK_DNF_INSTALL_RC:-0}"
fi
if [[ ( "${1:-}" == "install" || "${1:-}" == "downgrade" ) && "${MOCK_PM_NOOP:-0}" != "1" && -n "${MOCK_STATE_VER:-}" ]]; then
  if [[ -n "${MOCK_NEXT_VER:-}" ]]; then
    printf '%s' "$MOCK_NEXT_VER" > "$MOCK_STATE_VER"
  else
    pkg="${@: -1}"
    base="${pkg##*/}"
    base="${base#keytao-app-}"
    printf '%s' "${base%-linux-*}" > "$MOCK_STATE_VER"
  fi
elif [[ "${1:-}" == "remove" && -n "${MOCK_STATE_VER:-}" ]]; then
  : > "$MOCK_STATE_VER"
fi
EOF

cat > "$MOCK_BIN/zypper" <<'EOF'
#!/usr/bin/env bash
printf 'zypper %s\n' "$*" >> "$MOCK_LOG"
if [[ " $* " == *" install "* && "${MOCK_PM_NOOP:-0}" != "1" && -n "${MOCK_STATE_VER:-}" ]]; then
  if [[ -n "${MOCK_NEXT_VER:-}" ]]; then
    printf '%s' "$MOCK_NEXT_VER" > "$MOCK_STATE_VER"
  else
    pkg="${@: -1}"
    base="${pkg##*/}"
    base="${base#keytao-app-}"
    printf '%s' "${base%-linux-*}" > "$MOCK_STATE_VER"
  fi
elif [[ "$*" == *" remove "* && -n "${MOCK_STATE_VER:-}" ]]; then
  : > "$MOCK_STATE_VER"
fi
EOF

cat > "$MOCK_BIN/pgrep" <<'EOF'
#!/usr/bin/env bash
target="${@: -1}"
case ",${MOCK_RUNNING_PROCS:-}," in
  *",${target},"*) printf '12345\n'; exit 0 ;;
  *) exit 1 ;;
esac
EOF

cat > "$MOCK_BIN/readlink" <<'EOF'
#!/usr/bin/env bash
if [[ -n "${MOCK_READLINK_OUT:-}" ]]; then
  printf '%s\n' "$MOCK_READLINK_OUT"
  exit 0
fi
exec /bin/readlink "$@" 2>/dev/null || exit 1
EOF

cat > "$MOCK_BIN/ibus" <<'EOF'
#!/usr/bin/env bash
if [[ "${MOCK_IBUS_LARGE:-0}" == "1" ]]; then
  printf 'language: Chinese\n  keytao - 键道\n'
  local_i=0
  while (( local_i < 3500 )); do
    local_i=$((local_i + 1))
    printf 'language: Other%05d\n  xkb:layout%05d::eng - Layout Description Padding Line %05d\n' "$local_i" "$local_i" "$local_i"
  done
  exit 0
fi
printf '%s\n' "${MOCK_IBUS_ENGINES:-keytao}"
EOF

cat > "$MOCK_BIN/gsettings" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "${MOCK_GNOME_SOURCES:-[('xkb', 'us'), ('ibus', 'keytao')]}"
EOF

cat > "$MOCK_BIN/kwriteconfig6" <<'EOF'
#!/usr/bin/env bash
file="" group="" key="" val=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --file) file="$2"; shift 2 ;;
    --group) group="$2"; shift 2 ;;
    --key) key="$2"; val="$3"; shift 3 ;;
    *) shift ;;
  esac
done
if [[ -n "$file" ]]; then
  mkdir -p "$(dirname "$file")"
  printf '[%s]\n%s=%s\n' "$group" "$key" "$val" > "$file"
fi
EOF

cat > "$MOCK_BIN/swaymsg" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF

cat > "$MOCK_BIN/hyprctl" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF

cat > "$MOCK_BIN/gnome-control-center" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF

chmod +x "$MOCK_BIN/"*

TEST_PATH="$MOCK_BIN:$SAFE_BIN"

reset_state() {
  : > "$MOCK_LOG"
  : > "$MOCK_CURL_LOG"
  : > "$MOCK_CURL_ARGS"
  : > "$MOCK_LOCALE_LOG"
  rm -f "$MOCK_PKGINFO"
  printf '%s' "${1:-}" > "$MOCK_STATE_VER"
}

make_fake_root() {
  local name="$1" os_release="$2" extra="${3:-}"
  local root="$TMP_BASE/root-$name"
  mkdir -p "$root/etc"
  if [[ -n "$os_release" ]]; then
    printf '%s\n' "$os_release" > "$root/etc/os-release"
  fi
  if [[ "$extra" == "nixos-marker" ]]; then
    touch "$root/etc/NIXOS"
  elif [[ "$extra" == "ostree-marker" ]]; then
    mkdir -p "$root/run"
    touch "$root/run/ostree-booted"
  fi
  printf '%s' "$root"
}

FAKE_DEB_PAYLOAD="$TMP_BASE/fake.deb"
printf 'fake-deb-stable' > "$FAKE_DEB_PAYLOAD"
FAKE_SHA="$(sha256sum -- "$FAKE_DEB_PAYLOAD")"
FAKE_SHA="${FAKE_SHA%% *}"

STABLE_LINE="3.0.4|https://dl.keytao.rea.ink/releases/app/v3.0.4/keytao-app-3.0.4-linux-x64.deb|https://github.com/xkinput/keytao-app/releases/download/v3.0.4/keytao-app-3.0.4-linux-x64.deb|${FAKE_SHA}"
RPM_LINE="3.0.4|https://dl.keytao.rea.ink/releases/app/v3.0.4/keytao-app-3.0.4-linux-x64.rpm|https://github.com/xkinput/keytao-app/releases/download/v3.0.4/keytao-app-3.0.4-linux-x64.rpm|${FAKE_SHA}"
ALPHA_ARM_LINE="4.0.0-alpha.4|https://dl.keytao.rea.ink/releases/app/v4.0.0-alpha.4/keytao-app-4.0.0-alpha.4-linux-arm64.rpm||${FAKE_SHA}"
ALPHA5_DEB_LINE="4.0.0-alpha.5|https://dl.keytao.rea.ink/releases/app/v4.0.0-alpha.5/keytao-app-4.0.0-alpha.5-linux-x64.deb||${FAKE_SHA}"
V4_DEB_LINE="4.0.0|https://dl.keytao.rea.ink/releases/app/v4.0.0/keytao-app-4.0.0-linux-x64.deb||${FAKE_SHA}"
V4_RPM_LINE="4.0.0|https://dl.keytao.rea.ink/releases/app/v4.0.0/keytao-app-4.0.0-linux-x64.rpm||${FAKE_SHA}"
OLD_VER_LINE="3.0.3|https://dl.keytao.rea.ink/releases/app/v3.0.3/keytao-app-3.0.3-linux-x64.deb||${FAKE_SHA}"

UBU_ROOT="$(make_fake_root ubu $'ID=ubuntu\nPRETTY_NAME="Ubuntu 24.04"')"
mkdir -p "$UBU_ROOT/var/lib/apt/lists"
touch "$UBU_ROOT/var/lib/apt/lists/archive_Packages"

MINT_ROOT="$(make_fake_root mint $'ID=linuxmint\nID_LIKE="ubuntu debian"')"
mkdir -p "$MINT_ROOT/var/lib/apt/lists"
touch "$MINT_ROOT/var/lib/apt/lists/archive_Packages"

FEDORA_ROOT="$(make_fake_root fedora 'ID=fedora')"
NOBARA_ROOT="$(make_fake_root nobara $'ID=nobara\nID_LIKE=fedora')"
SUSE_ROOT="$(make_fake_root suse $'ID="opensuse-tumbleweed"\nID_LIKE="opensuse suse"')"
ARCH_ROOT="$(make_fake_root arch 'ID=arch')"
mkdir -p "$ARCH_ROOT/var/lib/pacman/sync"
touch "$ARCH_ROOT/var/lib/pacman/sync/core.db"
MANJARO_ROOT="$(make_fake_root manjaro $'ID=manjaro\nID_LIKE=arch')"
mkdir -p "$MANJARO_ROOT/var/lib/pacman/sync"
touch "$MANJARO_ROOT/var/lib/pacman/sync/core.db"
NIX_ID_ROOT="$(make_fake_root nix-id 'ID=nixos')"
NIX_FILE_ROOT="$(make_fake_root nix-file '' nixos-marker)"
ALPINE_ROOT="$(make_fake_root alpine $'ID=alpine\nPRETTY_NAME="Alpine Linux"')"
UNKNOWN_ROOT="$(make_fake_root unknown $'ID=slackware\nPRETTY_NAME="Slackware 15"')"
OSTREE_ROOT="$(make_fake_root ostree $'ID=fedora\nPRETTY_NAME="Fedora Silverblue"' ostree-marker)"
SILVERBLUE_ROOT="$(make_fake_root silverblue $'ID=fedora\nVARIANT_ID=silverblue\nPRETTY_NAME="Fedora Silverblue"')"
MICROOS_ROOT="$(make_fake_root microos $'ID=opensuse-microos\nID_LIKE="opensuse suse"\nPRETTY_NAME="openSUSE MicroOS"')"
STEAMOS_ROOT="$(make_fake_root steamos $'ID=steamos\nID_LIKE=arch\nPRETTY_NAME="SteamOS"')"
BAZZITE_ROOT="$(make_fake_root bazzite $'ID=bazzite\nID_LIKE=fedora\nPRETTY_NAME="Bazzite"')"

# 3. KEYTAO_BASE_URL validation (https:// and loopback only, no control chars - Finding 15)
for bad_base in "http://evil.example" "http://127.0.0.1.evil.example" "file:///etc/passwd" "ftp://keytao.rea.ink" $'https://keytao.rea.ink/\x1b[31m'; do
  reset_state ""
  set +e
  out="$(
    PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" \
    KEYTAO_BASE_URL="$bad_base" MOCK_CURL_LOG="$MOCK_CURL_LOG" \
    bash "$SCRIPT" 2>&1
  )"
  rc=$?
  set -e
  assert_eq "bad-base-url:rc" "1" "$rc"
  assert_contains "bad-base-url:msg" "$out" "KEYTAO_BASE_URL"
  assert_eq "bad-base-url:no-curl" "" "$(cat "$MOCK_CURL_LOG")"
done

for good_base in "http://127.0.0.1:8787" "http://localhost:8787" "http://[::1]:8787" "https://keytao.rea.ink/"; do
  reset_state "3.0.4"
  out="$(
    PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$UBU_ROOT" \
    KEYTAO_BASE_URL="$good_base" MOCK_CURL_LOG="$MOCK_CURL_LOG" \
    MOCK_META_LINE="$STABLE_LINE" MOCK_STATE_VER="$MOCK_STATE_VER" \
    bash "$SCRIPT" 2>&1
  )"
  assert_contains "good-base-url:$good_base" "$out" "已是最新"
done

# 4. Distro family routing & immutable systems (Finding 22) & os-release safety (Findings 15, 16)
reset_state ""
nix1="$(PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$NIX_ID_ROOT" MOCK_LOG="$MOCK_LOG" bash "$SCRIPT" 2>&1)"
assert_contains "nixos-id:config" "$nix1" "services.keytao-app.enable = true;"
assert_eq "nixos-id:no-sudo" "" "$(cat "$MOCK_LOG")"

nix2="$(PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$NIX_FILE_ROOT" MOCK_LOG="$MOCK_LOG" bash "$SCRIPT" 2>&1)"
assert_contains "nixos-file:config" "$nix2" "services.keytao-app.enable = true;"

for imm_root in "$OSTREE_ROOT" "$SILVERBLUE_ROOT" "$MICROOS_ROOT" "$STEAMOS_ROOT" "$BAZZITE_ROOT"; do
  reset_state ""
  set +e
  imm_out="$(PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$imm_root" MOCK_CURL_LOG="$MOCK_CURL_LOG" MOCK_LOG="$MOCK_LOG" bash "$SCRIPT" 2>&1)"
  imm_rc=$?
  set -e
  assert_eq "immutable:rc:$(basename "$imm_root")" "1" "$imm_rc"
  assert_contains "immutable:msg:$(basename "$imm_root")" "$imm_out" "Immutable/transactional"
  assert_eq "immutable:no-curl:$(basename "$imm_root")" "" "$(cat "$MOCK_CURL_LOG")"
  assert_eq "immutable:no-sudo:$(basename "$imm_root")" "" "$(cat "$MOCK_LOG")"
done

# Finding 16: no globbing of os-release values
GLOB_ROOT="$(make_fake_root glob $'ID=bogus\nID_LIKE=*\nPRETTY_NAME="GlobOS"')"
GLOB_CWD="$TMP_BASE/glob-cwd"
mkdir -p "$GLOB_CWD"
touch "$GLOB_CWD/ubuntu"
reset_state ""
set +e
glob_out="$(cd "$GLOB_CWD" && PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$GLOB_ROOT" MOCK_CURL_LOG="$MOCK_CURL_LOG" bash "$SCRIPT" 2>&1)"
glob_rc=$?
set -e
assert_eq "os-release-no-glob:rc" "1" "$glob_rc"
assert_contains "os-release-no-glob:msg" "$glob_out" "Unsupported Linux distribution"
assert_eq "os-release-no-glob:no-curl" "" "$(cat "$MOCK_CURL_LOG")"

# Finding 15: os-release text printed without control characters
CTRL_ROOT="$(make_fake_root ctrl $'ID=bogus\nPRETTY_NAME="Bad\x1b]52;c;abc\x07OS"')"
set +e
ctrl_out="$(PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$CTRL_ROOT" bash "$SCRIPT" 2>&1)"
ctrl_rc=$?
set -e
assert_eq "os-release-no-ctrl:rc" "1" "$ctrl_rc"
assert_not_contains "os-release-no-ctrl:no-esc" "$ctrl_out" $'\x1b'
assert_not_contains "os-release-no-ctrl:no-bel" "$ctrl_out" $'\x07'

set +e
alp_out="$(PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$ALPINE_ROOT" bash "$SCRIPT" 2>&1)"
alp_rc=$?
set -e
assert_eq "alpine:rc" "1" "$alp_rc"
assert_contains "alpine:msg" "$alp_out" "Alpine Linux"

set +e
musl_out="$(PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_GLIBC=none MOCK_LDD_MUSL=1 bash "$SCRIPT" 2>&1)"
musl_rc=$?
set -e
assert_eq "musl:rc" "1" "$musl_rc"
assert_contains "musl:msg" "$musl_out" "musl"

set +e
unk_out="$(PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UNKNOWN_ROOT" bash "$SCRIPT" 2>&1)"
unk_rc=$?
set -e
assert_eq "unknown-distro:rc" "1" "$unk_rc"
assert_contains "unknown-distro:msg" "$unk_out" "Slackware 15"

set +e
arm7_out="$(PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_UNAME_M=armv7l bash "$SCRIPT" 2>&1)"
arm7_rc=$?
set -e
assert_eq "unsupported-arch:rc" "1" "$arm7_rc"
assert_contains "unsupported-arch:msg" "$arm7_out" "armv7l"

# Mint (ID_LIKE=ubuntu) -> apt-get with --allow-downgrades
reset_state ""
PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$MINT_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_META_LINE="$STABLE_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" >/dev/null 2>&1
assert_contains "mint:apt-allow-downgrades" "$(cat "$MOCK_LOG")" "apt-get install -y --allow-downgrades"

# Finding 1: non-English Fedora (zh_CN.UTF-8) with localized rpm -q stdout on exit 1
reset_state ""
fed_zh_out="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$FEDORA_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_RPM_LOCALIZED=1 MOCK_LOCALE_LOG="$MOCK_LOCALE_LOG" \
  MOCK_META_LINE="$RPM_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
assert_contains "fedora-zh:installed" "$fed_zh_out" "已安装完成"
assert_contains "fedora-zh:dnf-install" "$(cat "$MOCK_LOG")" "dnf install -y"
assert_not_contains "fedora-zh:no-dnf-downgrade" "$(cat "$MOCK_LOG")" "dnf downgrade"
assert_contains "fedora-zh:rpm-lc-all-c" "$(cat "$MOCK_LOCALE_LOG")" "rpm:C"

# Finding 1: --uninstall on non-English Fedora when NOT installed does NOT call dnf remove
reset_state ""
fed_uninst_out="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$FEDORA_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_RPM_LOCALIZED=1 MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" --uninstall 2>&1
)"
assert_contains "fedora-zh-uninstall:not-installed" "$fed_uninst_out" "未检测到已安装"
assert_eq "fedora-zh-uninstall:no-sudo" "" "$(cat "$MOCK_LOG")"

# Nobara (ID_LIKE=fedora) -> dnf
reset_state ""
PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$NOBARA_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_META_LINE="$RPM_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" >/dev/null 2>&1
assert_contains "nobara:dnf" "$(cat "$MOCK_LOG")" "dnf install -y"

# openSUSE Tumbleweed -> zypper --allow-unsigned-rpm --oldpackage
reset_state ""
suse_out="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$SUSE_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_RPM_REQUIRES="(procps-ng or procps)" MOCK_META_LINE="$RPM_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
assert_contains "opensuse:zypper-oldpackage" "$(cat "$MOCK_LOG")" "zypper --non-interactive install --allow-unsigned-rpm --oldpackage"
assert_contains "opensuse:done" "$suse_out" "已安装完成"

reset_state ""
set +e
suse_old_out="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$SUSE_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_RPM_REQUIRES="procps-ng" MOCK_META_LINE="$RPM_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
suse_old_rc=$?
set -e
assert_eq "opensuse-old-rpm:rc" "1" "$suse_old_rc"
assert_contains "opensuse-old-rpm:msg" "$suse_old_out" "不支持 openSUSE"
assert_eq "opensuse-old-rpm:untouched" "" "$(cat "$MOCK_LOG")"

# Arch & Manjaro -> bsdtar repackage + pacman -U + Arch pkgver without separator before prerelease (Finding 4)
reset_state ""
PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$MANJARO_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_PKGINFO="$MOCK_PKGINFO" MOCK_META_LINE="$ALPHA5_DEB_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" --alpha >/dev/null 2>&1
assert_contains "arch-alpha5:pacman" "$(cat "$MOCK_LOG")" "key-tao-4.0.0alpha.5-1-x86_64.pkg.tar"
assert_contains "arch-alpha5:pkginfo-pkgver" "$(cat "$MOCK_PKGINFO")" "pkgver = 4.0.0alpha.5-1"
assert_eq "arch-alpha5:state-ver" "4.0.0alpha.5" "$(cat "$MOCK_STATE_VER")"
# Reading it back must match target (second run reports up to date)
: > "$MOCK_LOG"
arch_dup="$(
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$MANJARO_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_META_LINE="$ALPHA5_DEB_LINE" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" --alpha 2>&1
)"
assert_contains "arch-alpha5:readback-uptodate" "$arch_dup" "already up to date"
assert_eq "arch-alpha5:readback-no-sudo" "" "$(cat "$MOCK_LOG")"

# 5. Findings 4 & 5: epoch versions, alpha -> 4.0.0 upgrade, plain/alpha refuse newer, --version allows downgrade, post-install mismatch
# 5a. Epoch 1:4.0.0~alpha.5 installed == 4.0.0-alpha.5 target
reset_state "1:4.0.0~alpha.5"
ep_same="$(
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_META_LINE="$ALPHA5_DEB_LINE" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" --alpha 2>&1
)"
assert_contains "epoch-same:uptodate" "$ep_same" "already up to date"
assert_eq "epoch-same:no-sudo" "" "$(cat "$MOCK_LOG")"

# 5b. 4.0.0_alpha.4 -> 4.0.0 on dnf: dnf install leaves old version -> falls back to dnf downgrade
reset_state "4.0.0_alpha.4"
dnf_up_out="$(
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$FEDORA_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_DNF_REJECT_INSTALL=1 MOCK_META_LINE="$V4_RPM_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
assert_contains "dnf-alpha4-to-4:install-tried" "$(cat "$MOCK_LOG")" "dnf install -y"
assert_contains "dnf-alpha4-to-4:downgrade-fallback" "$(cat "$MOCK_LOG")" "dnf downgrade -y"
assert_contains "dnf-alpha4-to-4:done" "$dnf_up_out" "is installed"

# 5b2. A failed dnf install (sudo cancelled, missing dependency) must not try a downgrade
reset_state "3.0.4"
set +e
dnf_fail_out="$(
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$FEDORA_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_DNF_REJECT_INSTALL=1 MOCK_DNF_INSTALL_RC=1 MOCK_META_LINE="$V4_RPM_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
dnf_fail_rc=$?
set -e
assert_eq "dnf-install-failed:rc" "1" "$dnf_fail_rc"
assert_not_contains "dnf-install-failed:no-downgrade" "$(cat "$MOCK_LOG")" "dnf downgrade"
assert_not_contains "dnf-install-failed:not-done" "$dnf_fail_out" "is installed."

# 5c. 4.0.0-alpha.4 -> 4.0.0 on deb: always --allow-downgrades and preview shows it
reset_state "4.0.0-alpha.4"
deb_up_out="$(
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_META_LINE="$V4_DEB_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
assert_contains "deb-alpha4-to-4:preview" "$deb_up_out" "--allow-downgrades"
assert_contains "deb-alpha4-to-4:apt-flag" "$(cat "$MOCK_LOG")" "apt-get install -y --allow-downgrades"

# 5d. Plain command while newer version (1:4.0.0~alpha.5) is installed: change nothing, exit 0, explain --alpha & --version
reset_state "1:4.0.0~alpha.5"
keep_newer_out="$(
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_META_LINE="$STABLE_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
assert_contains "newer-installed:shows-ver" "$keep_newer_out" "1:4.0.0~alpha.5"
assert_contains "newer-installed:mentions-alpha" "$keep_newer_out" "--alpha"
assert_contains "newer-installed:mentions-version" "$keep_newer_out" "--version 3.0.4"
assert_eq "newer-installed:no-sudo" "" "$(cat "$MOCK_LOG")"

# 5e. --alpha while newer 4.0.0 is installed: also changes nothing, exit 0
reset_state "1:4.0.0"
keep_v4_out="$(
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_META_LINE="$ALPHA5_DEB_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" --alpha 2>&1
)"
assert_contains "newer-v4-alpha:mentions-version" "$keep_v4_out" "--version 4.0.0-alpha.5"
assert_not_contains "newer-v4-alpha:no-alpha-hint" "$keep_v4_out" "--alpha"
assert_eq "newer-v4-alpha:no-sudo" "" "$(cat "$MOCK_LOG")"

# 5f. Explicit --version 3.0.4 DOES go back from 1:4.0.0~alpha.5
reset_state "1:4.0.0~alpha.5"
down_ok="$(
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_META_LINE="$STABLE_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" --version 3.0.4 2>&1
)"
assert_contains "explicit-downgrade:done" "$down_ok" "KeyTao 3.0.4 is installed"
assert_eq "explicit-downgrade:state" "3.0.4" "$(cat "$MOCK_STATE_VER")"

# 5g. Post-install version verification catches silent no-op for all families
reset_state "3.0.3"
set +e
noop_out="$(
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_PM_NOOP=1 MOCK_META_LINE="$STABLE_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
noop_rc=$?
set -e
assert_eq "post-install-verify:rc" "1" "$noop_rc"
assert_contains "post-install-verify:msg" "$noop_out" "does not match target (3.0.4)"

# 6. Missing required tool named in one sentence
NO_CURL_BIN="$TMP_BASE/no-curl-bin"
mkdir -p "$NO_CURL_BIN"
for f in "$MOCK_BIN"/*; do
  [[ "$(basename "$f")" == "curl" ]] && continue
  ln -s "$f" "$NO_CURL_BIN/$(basename "$f")"
done
set +e
no_curl_out="$(PATH="$NO_CURL_BIN:$SAFE_BIN" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" bash "$SCRIPT" 2>&1)"
no_curl_rc=$?
set -e
assert_eq "missing-curl:rc" "1" "$no_curl_rc"
assert_contains "missing-curl:msg" "$no_curl_out" "Missing required tool: curl"

# 7. Channel/version query, URL validation (Finding 2 + 15), 4-field format, --proto, TMPDIR (Finding 14)
reset_state ""
PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$FEDORA_ROOT" MOCK_UNAME_M=aarch64 MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_META_LINE="$ALPHA_ARM_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" \
  MOCK_LOG="$MOCK_LOG" MOCK_CURL_LOG="$MOCK_CURL_LOG" MOCK_CURL_ARGS="$MOCK_CURL_ARGS" \
  bash "$SCRIPT" --alpha >/dev/null 2>&1
assert_contains "alpha-arm64:query" "$(cat "$MOCK_CURL_LOG")" "arch=arm64&format=rpm&channel=alpha"
assert_contains "curl-proto:primary" "$(cat "$MOCK_CURL_ARGS")" "--proto =https --proto-redir =https"

reset_state ""
PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_META_LINE="$OLD_VER_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" \
  MOCK_LOG="$MOCK_LOG" MOCK_CURL_LOG="$MOCK_CURL_LOG" \
  bash "$SCRIPT" --version 3.0.3 >/dev/null 2>&1
assert_contains "version:query" "$(cat "$MOCK_CURL_LOG")" "arch=x64&format=deb&version=3.0.3"

# 404 from route
set +e
notfound_out="$(
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_META_CODE=404 \
  bash "$SCRIPT" --version 9.9.9 2>&1
)"
notfound_rc=$?
set -e
assert_eq "meta-404:rc" "1" "$notfound_rc"
assert_contains "meta-404:msg" "$notfound_out" "No Linux (x64/deb) package found"

# Finding 2 & 15: strict URL rejection (path traversal, %2e, %2E, control chars, evil host)
for bad_url in \
  "https://evil.example/keytao.deb" \
  "https://github.com/xkinput/keytao-app/../../attacker/evil/releases/download/v1/evil.deb" \
  "https://github.com/xkinput/keytao-app/%2e%2e/attacker/evil.deb" \
  "https://github.com/xkinput/keytao-app/%2E%2E/attacker/evil.deb" \
  "https://dl.keytao.rea.ink/a b.deb" \
  $'https://dl.keytao.rea.ink/x\x1b]52;c;abc\x07/keytao.deb'; do
  reset_state ""
  set +e
  bad_url_out="$(
    PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
    MOCK_META_LINE="3.0.4|${bad_url}||${FAKE_SHA}" MOCK_LOG="$MOCK_LOG" \
    bash "$SCRIPT" 2>&1
  )"
  bad_url_rc=$?
  set -e
  assert_eq "bad-pkg-url:rc" "1" "$bad_url_rc"
  assert_contains "bad-pkg-url:msg" "$bad_url_out" "trusted host"
  assert_not_contains "bad-pkg-url:no-esc" "$bad_url_out" $'\x1b'
  assert_eq "bad-pkg-url:no-sudo" "" "$(cat "$MOCK_LOG")"
done

# Finding 15 + Item 14: exact 4-field server line (reject 3 fields or 5 fields)
for bad_line in \
  "3.0.4|https://dl.keytao.rea.ink/a.deb|${FAKE_SHA}" \
  "3.0.4|https://dl.keytao.rea.ink/a.deb||${FAKE_SHA}|" \
  "3.0.4|https://dl.keytao.rea.ink/a.deb||${FAKE_SHA}|2.39"; do
  reset_state ""
  set +e
  bad_f_out="$(
    PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
    MOCK_META_LINE="$bad_line" MOCK_LOG="$MOCK_LOG" \
    bash "$SCRIPT" 2>&1
  )"
  bad_f_rc=$?
  set -e
  assert_eq "bad-field-count:rc" "1" "$bad_f_rc"
  assert_contains "bad-field-count:msg" "$bad_f_out" "Invalid release metadata format"
done

# Invalid sha256 rejected
set +e
nosha_out="$(
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" \
  MOCK_META_LINE="3.0.4|https://dl.keytao.rea.ink/releases/app/v3.0.4/keytao-app-3.0.4-linux-x64.deb||shortsha" \
  bash "$SCRIPT" 2>&1
)"
nosha_rc=$?
set -e
assert_eq "invalid-sha:rc" "1" "$nosha_rc"
assert_contains "invalid-sha:msg" "$nosha_out" "SHA-256"

# Fallback download URL used when primary fails (with --proto '=https' --proto-redir '=https')
reset_state ""
PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_FAIL_PRIMARY=1 MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_META_LINE="$STABLE_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" \
  MOCK_LOG="$MOCK_LOG" MOCK_CURL_LOG="$MOCK_CURL_LOG" MOCK_CURL_ARGS="$MOCK_CURL_ARGS" \
  bash "$SCRIPT" >/dev/null 2>&1
assert_contains "fallback:used" "$(cat "$MOCK_CURL_LOG")" "https://github.com/xkinput/keytao-app/"
assert_contains "fallback:proto-https" "$(grep 'github.com/xkinput' "$MOCK_CURL_ARGS")" "--proto =https --proto-redir =https"

# Finding 14: ignore relative or dash-prefixed TMPDIR; always /tmp/keytao-install.*
for weird_tmp in "reltmp" "-dashtmp"; do
  reset_state ""
  PATH="$TEST_PATH" TMPDIR="$weird_tmp" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
    MOCK_META_LINE="$STABLE_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
    bash "$SCRIPT" >/dev/null 2>&1
  assert_contains "ignore-tmpdir:$weird_tmp" "$(cat "$MOCK_LOG")" "/tmp/keytao-install."
done

# 8. Package glibc check & SHA-256 mismatch
reset_state ""
set +e
pkg_glibc_out="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_GLIBC=2.35 MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_META_LINE="$STABLE_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" \
  MOCK_DEB_DEPENDS="libegl1, libc6 (>= 2.38)" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
pkg_glibc_rc=$?
set -e
assert_eq "pkg-glibc:rc" "1" "$pkg_glibc_rc"
assert_contains "pkg-glibc:msg" "$pkg_glibc_out" "glibc (2.35)"
assert_eq "pkg-glibc:no-sudo" "" "$(cat "$MOCK_LOG")"

BAD_PKG="$TMP_BASE/bad.deb"
printf 'corrupted-bytes' > "$BAD_PKG"
reset_state ""
set +e
bad_sha_out="$(
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_META_LINE="$STABLE_LINE" MOCK_PKG_FILE="$BAD_PKG" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
bad_sha_rc=$?
set -e
assert_eq "bad-sha:rc" "1" "$bad_sha_rc"
assert_contains "bad-sha:msg" "$bad_sha_out" "SHA-256 mismatch"
assert_eq "bad-sha:no-sudo" "" "$(cat "$MOCK_LOG")"

# 9. Valid install, second run (zh + en), --uninstall, and unknown-distro --uninstall (Finding 19)
reset_state ""
ok_out="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_META_LINE="$STABLE_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
assert_contains "install-ok:sudo-notice" "$ok_out" "即将使用 sudo"
assert_contains "install-ok:done" "$ok_out" "已安装完成"
assert_contains "install-ok:apt-called" "$(cat "$MOCK_LOG")" "apt-get install -y --allow-downgrades"

reset_state "3.0.4"
dup_en="$(
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_STATE_VER="$MOCK_STATE_VER" \
  MOCK_META_LINE="$STABLE_LINE" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
assert_contains "second-run:en" "$dup_en" "already up to date"
assert_eq "second-run:no-sudo" "" "$(cat "$MOCK_LOG")"

FAKE_HOME="$TMP_BASE/home"
mkdir -p "$FAKE_HOME/.local/share/keytao"
printf 'custom-word\n' > "$FAKE_HOME/.local/share/keytao/user.dict.yaml"
reset_state "3.0.4"
uninst_out="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$UBU_ROOT" HOME="$FAKE_HOME" XDG_DATA_HOME="" \
  MOCK_STATE_VER="$MOCK_STATE_VER" MOCK_LOG="$MOCK_LOG" \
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

# Finding 19: --uninstall on unknown distro exits 1 with clear error
set +e
unk_uninst_out="$(
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UNKNOWN_ROOT" HOME="$FAKE_HOME" \
  bash "$SCRIPT" --uninstall 2>&1
)"
unk_uninst_rc=$?
set -e
assert_eq "uninstall-unknown:rc" "1" "$unk_uninst_rc"
assert_contains "uninstall-unknown:msg" "$unk_uninst_out" "Unknown package manager"

# 10. Finding 3: cut-off download runs nothing at all (every byte of last 300 + sample of the rest)
script_size="$(wc -c < "$SCRIPT")"
script_size="${script_size// /}"
CUT_LOG="$TMP_BASE/cut-uname.log"
cut_failures=0
test_cut_offset() {
  local cut="$1"
  : > "$CUT_LOG"
  set +e
  local cut_out
  cut_out="$(head -c "$cut" "$SCRIPT" | PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_UNAME_LOG="$CUT_LOG" MOCK_CURL_LOG="$CUT_LOG" bash -s -- --check 2>&1)"
  local cut_rc=$?
  set -e
  if [[ -s "$CUT_LOG" ]]; then
    printf 'FAIL [truncation:%d]: executed commands: %s\n' "$cut" "$(cat "$CUT_LOG")" >&2
    cut_failures=$((cut_failures + 1))
    return
  fi
  # Past the opening '{' (byte ~220), any cut before full script must fail with syntax error (rc != 0)
  if (( cut > 220 && cut < script_size && cut_rc == 0 )); then
    printf 'FAIL [truncation:%d]: exited 0 on incomplete script (out=%q)\n' "$cut" "$cut_out" >&2
    cut_failures=$((cut_failures + 1))
  fi
}

# Sample of the body (every 400 bytes + around byte 476 where 'info' used to live)
for (( off = 225; off < script_size - 300; off += 400 )); do
  test_cut_offset "$off"
done
test_cut_offset 476
# Every single byte of the last 300 bytes (strictly before full size)
for (( off = script_size - 300; off < script_size; off++ )); do
  test_cut_offset "$off"
done
assert_eq "truncation:zero-failures" "0" "$cut_failures"

# 11. --check scenarios (Findings 6, 7, 8, 9, 12, 13, 17, 18, 20)
INSTALLED_ROOT="$TMP_BASE/root-installed"
mkdir -p "$INSTALLED_ROOT/usr/bin" \
  "$INSTALLED_ROOT/usr/lib/KeyTao" \
  "$INSTALLED_ROOT/usr/share/applications" \
  "$INSTALLED_ROOT/usr/share/ibus/component" \
  "$INSTALLED_ROOT/etc/xdg/autostart"
touch "$INSTALLED_ROOT/usr/bin/keytao-app" "$INSTALLED_ROOT/usr/bin/keytao-ime" "$INSTALLED_ROOT/usr/lib/KeyTao/keytao-ime"
chmod +x "$INSTALLED_ROOT/usr/bin/keytao-app" "$INSTALLED_ROOT/usr/bin/keytao-ime"
touch "$INSTALLED_ROOT/usr/share/applications/KeyTao.desktop" \
  "$INSTALLED_ROOT/usr/share/applications/keytao-wayland-launcher.desktop" \
  "$INSTALLED_ROOT/usr/share/ibus/component/keytao.xml" \
  "$INSTALLED_ROOT/etc/xdg/autostart/keytao-ime.desktop"

# 11a. Headless -> exits 0
headless_out="$(
  env -u DISPLAY -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE -u SSH_CONNECTION \
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:headless" "$headless_out" "没有图形桌面会话"

# 11b. Missing package -> exits 1 cleanly via return 1 (Finding 20)
EMPTY_ROOT="$TMP_BASE/root-empty"
mkdir -p "$EMPTY_ROOT"
set +e
missing_trace="$(
  env -u DISPLAY -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE -u SSH_CONNECTION \
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$EMPTY_ROOT" \
  bash -x "$SCRIPT" --check 2>&1
)"
missing_rc=$?
set -e
assert_eq "check:missing-rc" "1" "$missing_rc"
assert_contains "check:missing-fix" "$missing_trace" "https://keytao.rea.ink/install.sh"
assert_contains "check:missing-return-1" "$missing_trace" "return 1"

# 11c. Finding 18: NixOS --check prints NixOS instructions and exits 0
nix_chk="$(
  env -u DISPLAY -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE -u SSH_CONNECTION \
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$NIX_FILE_ROOT" \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:nixos" "$nix_chk" "services.keytao-app.enable = true;"

# 11d. Finding 18: SSH_CONNECTION set (even with ssh -X DISPLAY) -> desktop terminal note, package-only check
ssh_ok="$(
  env -u WAYLAND_DISPLAY -u XDG_CURRENT_DESKTOP -u XMODIFIERS \
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" \
  DISPLAY=localhost:10.0 XDG_SESSION_TYPE=tty SSH_CONNECTION="1.2.3.4 1234 5.6.7.8 22" \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:ssh-note" "$ssh_ok" "normal user in a desktop terminal"
assert_not_contains "check:ssh-no-daemon-issue" "$ssh_ok" "nohup keytao-ime"

set +e
ssh_miss="$(
  env -u WAYLAND_DISPLAY -u XDG_CURRENT_DESKTOP -u XMODIFIERS \
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$EMPTY_ROOT" \
  DISPLAY=localhost:10.0 SSH_CONNECTION="1.2.3.4 1234 5.6.7.8 22" \
  bash "$SCRIPT" --check 2>&1
)"
ssh_miss_rc=$?
set -e
assert_eq "check:ssh-missing-pkg-rc" "1" "$ssh_miss_rc"
assert_contains "check:ssh-missing-pkg-msg" "$ssh_miss" "normal user in a desktop terminal"

# 11e. Finding 18: root user -> desktop terminal note, package-only check
ROOT_ID_BIN="$TMP_BASE/root-id-bin"
mkdir -p "$ROOT_ID_BIN"
printf '#!/usr/bin/env bash\necho 0\n' > "$ROOT_ID_BIN/id"
chmod +x "$ROOT_ID_BIN/id"
root_chk="$(
  env -u WAYLAND_DISPLAY -u SSH_CONNECTION \
  PATH="$ROOT_ID_BIN:$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" \
  XDG_CURRENT_DESKTOP=XFCE XDG_SESSION_TYPE=x11 DISPLAY=:0 \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:root-note" "$root_chk" "normal user in a desktop terminal"
assert_not_contains "check:root-no-daemon-issue" "$root_chk" "nohup keytao-ime"

# 11f. Finding 6 + 7 + 12 + 18: Healthy GNOME with stopped keytao-ime, huge ibus output, QT_IM_MODULE="wayland;xcb", old mtime -> OK!
OLD_RT="$TMP_BASE/old-runtime"
mkdir -p "$OLD_RT"
touch -d '2020-01-01 00:00:00' "$OLD_RT"
touch -d '2026-01-01 00:00:00' "$INSTALLED_ROOT/usr/lib/KeyTao/keytao-ime"
gnome_healthy="$(
  env -u SSH_CONNECTION -u XMODIFIERS -u GTK_IM_MODULE -u IBUS_ADDRESS \
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" XDG_RUNTIME_DIR="$OLD_RT" \
  XDG_CURRENT_DESKTOP=ubuntu:GNOME XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  QT_IM_MODULE="wayland;xcb" MOCK_RUNNING_PROCS="ibus-daemon" MOCK_IBUS_LARGE=1 \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:gnome-healthy-ok" "$gnome_healthy" "未发现问题"

# Finding 12: running keytao-ime with (deleted) exe DOES trigger old-session issue
set +e
gnome_del="$(
  env -u SSH_CONNECTION -u XMODIFIERS -u GTK_IM_MODULE -u QT_IM_MODULE -u IBUS_ADDRESS \
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" \
  XDG_CURRENT_DESKTOP=ubuntu:GNOME XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  MOCK_RUNNING_PROCS="keytao-ime" MOCK_READLINK_OUT="/usr/lib/KeyTao/keytao-ime (deleted)" \
  bash "$SCRIPT" --check 2>&1
)"
gnome_del_rc=$?
set -e
assert_eq "check:old-session-deleted-rc" "1" "$gnome_del_rc"
assert_contains "check:old-session-deleted-msg" "$gnome_del" "旧登录会话"

# GNOME with conflicting env, fcitx5, missing IBus engine & missing GNOME input source
set +e
gnome_out="$(
  env -u SSH_CONNECTION \
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" \
  XDG_CURRENT_DESKTOP=ubuntu:GNOME XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=fcitx IBUS_ADDRESS=unix:path=/tmp/bad \
  MOCK_RUNNING_PROCS="fcitx5" MOCK_IBUS_ENGINES="xkb:us::eng" MOCK_GNOME_SOURCES="[('xkb', 'us')]" \
  bash "$SCRIPT" --check 2>&1
)"
gnome_rc=$?
set -e
assert_eq "check:gnome-rc" "1" "$gnome_rc"
assert_not_contains "check:gnome-no-stopped-daemon" "$gnome_out" "keytao-ime 守护进程未运行"
assert_contains "check:gnome-env" "$gnome_out" "XMODIFIERS=@im=fcitx"
assert_contains "check:gnome-fcitx" "$gnome_out" "fcitx"
assert_contains "check:gnome-ibus" "$gnome_out" "ibus restart"
assert_contains "check:gnome-source" "$gnome_out" "GNOME 输入源"

# Finding 18: Cinnamon without ibus treated as desktop without IBus
NO_IBUS_BIN="$TMP_BASE/no-ibus-bin"
mkdir -p "$NO_IBUS_BIN"
for f in "$MOCK_BIN"/*; do
  [[ "$(basename "$f")" == "ibus" ]] && continue
  ln -s "$f" "$NO_IBUS_BIN/$(basename "$f")"
done
cinn_ok="$(
  env -u SSH_CONNECTION -u WAYLAND_DISPLAY \
  PATH="$NO_IBUS_BIN:$SAFE_BIN" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" \
  XDG_CURRENT_DESKTOP=X-Cinnamon XDG_SESSION_TYPE=x11 DISPLAY=:0 XMODIFIERS=@im=keytao \
  MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:cinnamon-no-ibus-ok" "$cinn_ok" "No issues found"

# 11g. Findings 8 & 13: KDE Wayland custom XDG_CONFIG_HOME, --notify, full launcher path, kwriteconfig5, large kwinrc, empty InputMethod=
KDE_HOME="$TMP_BASE/kde-home"
KDE_CUSTOM_CFG="$TMP_BASE/kde-custom-cfg"
mkdir -p "$KDE_HOME/.config" "$KDE_CUSTOM_CFG"
set +e
kde_unset="$(
  env -u SSH_CONNECTION \
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$KDE_HOME" XDG_CONFIG_HOME="$KDE_CUSTOM_CFG" \
  XDG_CURRENT_DESKTOP=KDE XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
kde_unset_rc=$?
set -e
assert_eq "check:kde-unset-rc" "1" "$kde_unset_rc"
assert_contains "check:kde-fix-notify" "$kde_unset" "--notify"
assert_contains "check:kde-fix-xdg" "$kde_unset" "\${XDG_CONFIG_HOME:-\$HOME/.config}/kwinrc"
assert_contains "check:kde-fix-full-path" "$kde_unset" "/usr/share/applications/keytao-wayland-launcher.desktop"

# Pasting the KDE fix writes to custom XDG_CONFIG_HOME and makes --check pass!
kde_fix_cmd="${kde_unset#*Fix: }"
HOME="$KDE_HOME" XDG_CONFIG_HOME="$KDE_CUSTOM_CFG" PATH="$TEST_PATH" bash -c "$kde_fix_cmd"
kde_after_fix="$(
  env -u SSH_CONNECTION \
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$KDE_HOME" XDG_CONFIG_HOME="$KDE_CUSTOM_CFG" \
  XDG_CURRENT_DESKTOP=KDE XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:kde-after-fix-ok" "$kde_after_fix" "未发现问题"

# Finding 13: large kwinrc + empty InputMethod= before InputMethod[$e]=... (no SIGPIPE!)
{
  printf '[Wayland]\nInputMethod=\n'
  for (( i = 0; i < 2000; i++ )); do
    printf 'OtherKey%05d=padding_padding_padding_padding_padding_padding_%05d\n' "$i" "$i"
  done
  printf "InputMethod[\$e]=/usr/share/applications/keytao-wayland-launcher.desktop\n"
} > "$KDE_CUSTOM_CFG/kwinrc"
kde_big_ok="$(
  env -u SSH_CONNECTION \
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$KDE_HOME" XDG_CONFIG_HOME="$KDE_CUSTOM_CFG" \
  XDG_CURRENT_DESKTOP=KDE XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:kde-large-kwinrc-ok" "$kde_big_ok" "未发现问题"

cat > "$KDE_CUSTOM_CFG/kwinrc" <<'EOF'
[Wayland]
InputMethod=org.fcitx.Fcitx5.desktop
EOF
set +e
kde_other="$(
  env -u SSH_CONNECTION \
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$KDE_HOME" XDG_CONFIG_HOME="$KDE_CUSTOM_CFG" \
  XDG_CURRENT_DESKTOP=KDE XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
kde_other_rc=$?
set -e
assert_eq "check:kde-other-rc" "1" "$kde_other_rc"
assert_contains "check:kde-other-msg" "$kde_other" "org.fcitx.Fcitx5.desktop"
assert_contains "check:kde-other-no-overwrite" "$kde_other" "不会自动覆盖"

# Finding 8: kwriteconfig5 fallback when kwriteconfig6 is absent
KW5_BIN="$TMP_BASE/kw5-bin"
mkdir -p "$KW5_BIN"
for f in "$MOCK_BIN"/*; do
  [[ "$(basename "$f")" == "kwriteconfig6" ]] && continue
  ln -s "$f" "$KW5_BIN/$(basename "$f")"
done
cp "$MOCK_BIN/kwriteconfig6" "$KW5_BIN/kwriteconfig5"
set +e
kde_kw5="$(
  env -u SSH_CONNECTION \
  PATH="$KW5_BIN:$SAFE_BIN" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$KDE_HOME" XDG_CONFIG_HOME="$KDE_CUSTOM_CFG" \
  XDG_CURRENT_DESKTOP=KDE XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
set -e
assert_contains "check:kde-kw5-fallback" "$kde_kw5" "kwriteconfig5 --notify"

# 11h. Non-IBus X11 desktops (XFCE and KDE X11)
set +e
xfce_bad="$(
  env -u SSH_CONNECTION -u WAYLAND_DISPLAY -u XMODIFIERS \
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$KDE_HOME" \
  XDG_CURRENT_DESKTOP=XFCE XDG_SESSION_TYPE=x11 DISPLAY=:0 \
  MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
xfce_bad_rc=$?
set -e
assert_eq "check:xfce-xmod-unset-rc" "1" "$xfce_bad_rc"
assert_contains "check:xfce-xmod-unset-msg" "$xfce_bad" "未设置 XMODIFIERS=@im=keytao"
assert_contains "check:xfce-xmod-unset-fix" "$xfce_bad" 'export XMODIFIERS="@im=keytao"'

xfce_ok="$(
  env -u SSH_CONNECTION -u WAYLAND_DISPLAY \
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$KDE_HOME" \
  XDG_CURRENT_DESKTOP=XFCE XDG_SESSION_TYPE=x11 DISPLAY=:0 XMODIFIERS=@im=keytao \
  MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:xfce-ok" "$xfce_ok" "未发现问题"

set +e
kde_x11_bad="$(
  env -u SSH_CONNECTION -u WAYLAND_DISPLAY -u XMODIFIERS \
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$KDE_HOME" \
  XDG_CURRENT_DESKTOP=KDE XDG_SESSION_TYPE=x11 DISPLAY=:0 \
  MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
kde_x11_bad_rc=$?
set -e
assert_eq "check:kde-x11-xmod-unset-rc" "1" "$kde_x11_bad_rc"
assert_contains "check:kde-x11-xmod-unset-fix" "$kde_x11_bad" "environment.d/keytao.conf"

# 11i. Findings 9 & 17: Fresh Sway & Hyprland repair + spaces in XDG_CONFIG_HOME + recursive Hyprland conf.d
FRESH_WM_HOME="$TMP_BASE/home with spaces"
mkdir -p "$FRESH_WM_HOME/.config"

set +e
sway_fresh="$(
  env -u SSH_CONNECTION \
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$FRESH_WM_HOME" XDG_CONFIG_HOME="$FRESH_WM_HOME/.config" \
  XDG_CURRENT_DESKTOP=sway XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
set -e
assert_contains "check:sway-fresh-copies-etc" "$sway_fresh" "/etc/sway/config"
sway_fix_cmd="${sway_fresh#*Fix: }"
HOME="$FRESH_WM_HOME" XDG_CONFIG_HOME="$FRESH_WM_HOME/.config" PATH="$TEST_PATH" bash -c "$sway_fix_cmd"
sway_after="$(
  env -u SSH_CONNECTION \
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$FRESH_WM_HOME" XDG_CONFIG_HOME="$FRESH_WM_HOME/.config" \
  XDG_CURRENT_DESKTOP=sway XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:sway-after-fresh-fix-ok" "$sway_after" "未发现问题"

# Spaces in XDG_CONFIG_HOME with Sway config.d
rm -f "$FRESH_WM_HOME/.config/sway/config"
mkdir -p "$FRESH_WM_HOME/.config/sway/config.d"
printf 'exec keytao-ime\n' > "$FRESH_WM_HOME/.config/sway/config.d/99-keytao.conf"
sway_sp_ok="$(
  env -u SSH_CONNECTION \
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$FRESH_WM_HOME" XDG_CONFIG_HOME="$FRESH_WM_HOME/.config" \
  XDG_CURRENT_DESKTOP=sway XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:sway-spaces-configd-ok" "$sway_sp_ok" "未发现问题"

# Fresh Hyprland repair + recursive conf.d detection
set +e
hypr_fresh="$(
  env -u SSH_CONNECTION \
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$FRESH_WM_HOME" XDG_CONFIG_HOME="$FRESH_WM_HOME/.config" \
  XDG_CURRENT_DESKTOP=Hyprland XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
set -e
assert_contains "check:hypr-fresh-missing" "$hypr_fresh" "exec-once = keytao-ime"
hypr_fix_cmd="${hypr_fresh#*Fix: }"
HOME="$FRESH_WM_HOME" XDG_CONFIG_HOME="$FRESH_WM_HOME/.config" PATH="$TEST_PATH" bash -c "$hypr_fix_cmd"
hypr_after="$(
  env -u SSH_CONNECTION \
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$FRESH_WM_HOME" XDG_CONFIG_HOME="$FRESH_WM_HOME/.config" \
  XDG_CURRENT_DESKTOP=Hyprland XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:hypr-after-fresh-fix-ok" "$hypr_after" "未发现问题"

# Recursive conf.d/autostart.conf
rm -f "$FRESH_WM_HOME/.config/hypr/hyprland.conf"
mkdir -p "$FRESH_WM_HOME/.config/hypr/conf.d"
printf 'source = ~/.config/hypr/conf.d/autostart.conf\n' > "$FRESH_WM_HOME/.config/hypr/hyprland.conf"
printf 'exec-once = keytao-ime\n' > "$FRESH_WM_HOME/.config/hypr/conf.d/autostart.conf"
hypr_rec_ok="$(
  env -u SSH_CONNECTION \
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$FRESH_WM_HOME" XDG_CONFIG_HOME="$FRESH_WM_HOME/.config" \
  XDG_CURRENT_DESKTOP=Hyprland XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:hypr-recursive-confd-ok" "$hypr_rec_ok" "未发现问题"

printf 'Summary: %d passed, %d failed\n' "$PASS" "$FAIL"
(( FAIL == 0 ))
