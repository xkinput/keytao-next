#!/usr/bin/env bash
# Offline fake-root & restricted-PATH tests for public/install.sh.
# Runs public/install.sh with a PATH containing ONLY bash, coreutils, grep, sed,
# and mocked curl / package managers — no awk, python3, jq, or perl.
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
for tool in bash cat chmod cp date dirname du env grep head id mkdir mktemp printf readlink rm sed sha256sum sort stat tail tr touch; do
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
mkdir -p "$MOCK_BIN"

cat > "$MOCK_BIN/uname" <<'EOF'
#!/usr/bin/env bash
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
out=""
write_fmt=""
url=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -w) write_fmt="$2"; shift 2 ;;
    --retry|--connect-timeout) shift 2 ;;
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
if [[ -n "${MOCK_INSTALLED_VER:-}" ]]; then
  printf 'install ok installed\t%s\n' "$MOCK_INSTALLED_VER"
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
    if [[ -n "${MOCK_INSTALLED_VER:-}" ]]; then
      printf '%s\n' "$MOCK_INSTALLED_VER"
      exit 0
    fi
    printf 'package key-tao is not installed\n'
    exit 1
    ;;
esac
EOF

cat > "$MOCK_BIN/pacman" <<'EOF'
#!/usr/bin/env bash
if [[ "${1:-}" == "-Q" ]]; then
  if [[ -n "${MOCK_INSTALLED_VER:-}" ]]; then
    printf 'key-tao %s-1\n' "$MOCK_INSTALLED_VER"
    exit 0
  fi
  exit 1
fi
printf 'pacman %s\n' "$*" >> "$MOCK_LOG"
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
    # Extract target dir is $4 (-xf - -C dir)
    mkdir -p "$4/usr/bin" "$4/etc/xdg/autostart"
    printf '#!/bin/sh\n' > "$4/usr/bin/keytao-ime"
    ;;
  -cf)
    # Create output archive at $2
    printf 'fake-pkg-tar\n' > "$2"
    ;;
esac
EOF

cat > "$MOCK_BIN/sudo" <<'EOF'
#!/usr/bin/env bash
printf 'sudo %s\n' "$*" >> "$MOCK_LOG"
"$@"
EOF

for pm in apt-get dnf zypper; do
  cat > "$MOCK_BIN/$pm" <<EOF
#!/usr/bin/env bash
printf '$pm %s\n' "\$*" >> "\$MOCK_LOG"
EOF
done

cat > "$MOCK_BIN/pgrep" <<'EOF'
#!/usr/bin/env bash
target="${@: -1}"
case ",${MOCK_RUNNING_PROCS:-}," in
  *",${target},"*) printf '12345\n'; exit 0 ;;
  *) exit 1 ;;
esac
EOF

cat > "$MOCK_BIN/ibus" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "${MOCK_IBUS_ENGINES:-keytao}"
EOF

cat > "$MOCK_BIN/gsettings" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "${MOCK_GNOME_SOURCES:-[('xkb', 'us'), ('ibus', 'keytao')]}"
EOF

cat > "$MOCK_BIN/kwriteconfig6" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF

cat > "$MOCK_BIN/gnome-control-center" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF

chmod +x "$MOCK_BIN/"*

TEST_PATH="$MOCK_BIN:$SAFE_BIN"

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

FAKE_DEB_PAYLOAD="$TMP_BASE/fake.deb"
printf 'fake-deb-stable' > "$FAKE_DEB_PAYLOAD"
FAKE_SHA="$(sha256sum -- "$FAKE_DEB_PAYLOAD")"
FAKE_SHA="${FAKE_SHA%% *}"

STABLE_LINE="3.0.4|https://dl.keytao.rea.ink/releases/app/v3.0.4/keytao-app-3.0.4-linux-x64.deb|https://github.com/xkinput/keytao-app/releases/download/v3.0.4/keytao-app-3.0.4-linux-x64.deb|${FAKE_SHA}|"
RPM_LINE="3.0.4|https://dl.keytao.rea.ink/releases/app/v3.0.4/keytao-app-3.0.4-linux-x64.rpm|https://github.com/xkinput/keytao-app/releases/download/v3.0.4/keytao-app-3.0.4-linux-x64.rpm|${FAKE_SHA}|"
ALPHA_ARM_LINE="4.0.0-alpha.4|https://dl.keytao.rea.ink/releases/app/v4.0.0-alpha.4/keytao-app-4.0.0-alpha.4-linux-arm64.rpm||${FAKE_SHA}|"
OLD_VER_LINE="3.0.3|https://dl.keytao.rea.ink/releases/app/v3.0.3/keytao-app-3.0.3-linux-x64.deb||${FAKE_SHA}|"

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

# 3. KEYTAO_BASE_URL validation (https:// and loopback only)
for bad_base in "http://evil.example" "http://127.0.0.1.evil.example" "file:///etc/passwd" "ftp://keytao.rea.ink"; do
  : > "$MOCK_CURL_LOG"
  set +e
  out="$(
    PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" \
    KEYTAO_BASE_URL="$bad_base" MOCK_CURL_LOG="$MOCK_CURL_LOG" \
    bash "$SCRIPT" 2>&1
  )"
  rc=$?
  set -e
  assert_eq "bad-base-url:rc:$bad_base" "1" "$rc"
  assert_contains "bad-base-url:msg:$bad_base" "$out" "KEYTAO_BASE_URL"
  assert_eq "bad-base-url:no-curl:$bad_base" "" "$(cat "$MOCK_CURL_LOG")"
done

for good_base in "http://127.0.0.1:8787" "http://localhost:8787" "http://[::1]:8787" "https://keytao.rea.ink/"; do
  : > "$MOCK_CURL_LOG"
  out="$(
    PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$UBU_ROOT" \
    KEYTAO_BASE_URL="$good_base" MOCK_CURL_LOG="$MOCK_CURL_LOG" \
    MOCK_META_LINE="$STABLE_LINE" MOCK_INSTALLED_VER="3.0.4" \
    bash "$SCRIPT" 2>&1
  )"
  assert_contains "good-base-url:$good_base" "$out" "已是最新"
done

# 4. Distro family routing (end-to-end with restricted PATH)
: > "$MOCK_LOG"
nix1="$(PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$NIX_ID_ROOT" MOCK_LOG="$MOCK_LOG" bash "$SCRIPT" 2>&1)"
assert_contains "nixos-id:config" "$nix1" "services.keytao-app.enable = true;"
assert_eq "nixos-id:no-sudo" "" "$(cat "$MOCK_LOG")"

nix2="$(PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$NIX_FILE_ROOT" MOCK_LOG="$MOCK_LOG" bash "$SCRIPT" 2>&1)"
assert_contains "nixos-file:config" "$nix2" "services.keytao-app.enable = true;"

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

# Mint (ID_LIKE=ubuntu) -> apt-get
: > "$MOCK_LOG"
PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$MINT_ROOT" \
  MOCK_META_LINE="$STABLE_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" >/dev/null 2>&1
assert_contains "mint:apt" "$(cat "$MOCK_LOG")" "apt-get install -y"

# Fedora & Nobara (ID_LIKE=fedora) -> dnf
: > "$MOCK_LOG"
PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$NOBARA_ROOT" \
  MOCK_META_LINE="$RPM_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" >/dev/null 2>&1
assert_contains "nobara:dnf" "$(cat "$MOCK_LOG")" "dnf install -y"

# openSUSE Tumbleweed -> zypper --allow-unsigned-rpm (and ZERO awk/python/jq in PATH!)
: > "$MOCK_LOG"
suse_out="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$SUSE_ROOT" \
  MOCK_RPM_REQUIRES="(procps-ng or procps)" MOCK_META_LINE="$RPM_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
assert_contains "opensuse:zypper" "$(cat "$MOCK_LOG")" "zypper --non-interactive install --allow-unsigned-rpm"
assert_contains "opensuse:done" "$suse_out" "已安装完成"
: > "$MOCK_LOG"
set +e
suse_old_out="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$SUSE_ROOT" \
  MOCK_RPM_REQUIRES="procps-ng" MOCK_META_LINE="$RPM_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
suse_old_rc=$?
set -e
assert_eq "opensuse-old-rpm:rc" "1" "$suse_old_rc"
assert_contains "opensuse-old-rpm:msg" "$suse_old_out" "不支持 openSUSE"
assert_eq "opensuse-old-rpm:untouched" "" "$(cat "$MOCK_LOG")"

# Arch & Manjaro -> bsdtar repackage + pacman -U
: > "$MOCK_LOG"
PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$MANJARO_ROOT" \
  MOCK_META_LINE="$STABLE_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" >/dev/null 2>&1
assert_contains "manjaro:pacman" "$(cat "$MOCK_LOG")" "pacman -U --noconfirm"

# 5. Missing required tool named in one sentence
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

# 6. Channel/version query & server response validation
: > "$MOCK_CURL_LOG"
PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$FEDORA_ROOT" MOCK_UNAME_M=aarch64 \
  MOCK_META_LINE="$ALPHA_ARM_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" \
  MOCK_LOG="$MOCK_LOG" MOCK_CURL_LOG="$MOCK_CURL_LOG" \
  bash "$SCRIPT" --alpha >/dev/null 2>&1
assert_contains "alpha-arm64:query" "$(cat "$MOCK_CURL_LOG")" "arch=arm64&format=rpm&channel=alpha"

: > "$MOCK_CURL_LOG"
PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" \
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

# Untrusted download URL rejected
set +e
untrusted_out="$(
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" \
  MOCK_META_LINE="3.0.4|https://evil.example/keytao.deb||${FAKE_SHA}|" \
  bash "$SCRIPT" 2>&1
)"
untrusted_rc=$?
set -e
assert_eq "untrusted-url:rc" "1" "$untrusted_rc"
assert_contains "untrusted-url:msg" "$untrusted_out" "trusted host"

# Invalid sha256 rejected
set +e
nosha_out="$(
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" \
  MOCK_META_LINE="3.0.4|https://dl.keytao.rea.ink/releases/app/v3.0.4/keytao-app-3.0.4-linux-x64.deb||shortsha|" \
  bash "$SCRIPT" 2>&1
)"
nosha_rc=$?
set -e
assert_eq "invalid-sha:rc" "1" "$nosha_rc"
assert_contains "invalid-sha:msg" "$nosha_out" "SHA-256"

# Fallback download URL used when primary fails
: > "$MOCK_CURL_LOG"
: > "$MOCK_LOG"
PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_FAIL_PRIMARY=1 \
  MOCK_META_LINE="$STABLE_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" \
  MOCK_LOG="$MOCK_LOG" MOCK_CURL_LOG="$MOCK_CURL_LOG" \
  bash "$SCRIPT" >/dev/null 2>&1
assert_contains "fallback:used" "$(cat "$MOCK_CURL_LOG")" "https://github.com/xkinput/keytao-app/"

# 7. Glibc checks (metadata + package) and SHA-256 mismatch
: > "$MOCK_LOG"
set +e
meta_glibc_out="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_GLIBC=2.35 \
  MOCK_META_LINE="${STABLE_LINE}2.39" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
meta_glibc_rc=$?
set -e
assert_eq "meta-glibc:rc" "1" "$meta_glibc_rc"
assert_contains "meta-glibc:msg" "$meta_glibc_out" "glibc (2.35)"
assert_eq "meta-glibc:no-sudo" "" "$(cat "$MOCK_LOG")"

: > "$MOCK_LOG"
set +e
pkg_glibc_out="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$UBU_ROOT" MOCK_GLIBC=2.35 \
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
: > "$MOCK_LOG"
set +e
bad_sha_out="$(
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" \
  MOCK_META_LINE="$STABLE_LINE" MOCK_PKG_FILE="$BAD_PKG" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
bad_sha_rc=$?
set -e
assert_eq "bad-sha:rc" "1" "$bad_sha_rc"
assert_contains "bad-sha:msg" "$bad_sha_out" "SHA-256 mismatch"
assert_eq "bad-sha:no-sudo" "" "$(cat "$MOCK_LOG")"

# 8. Valid install, second run (zh + en), and --uninstall
: > "$MOCK_LOG"
ok_out="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$UBU_ROOT" \
  MOCK_META_LINE="$STABLE_LINE" MOCK_PKG_FILE="$FAKE_DEB_PAYLOAD" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
assert_contains "install-ok:sudo-notice" "$ok_out" "即将使用 sudo"
assert_contains "install-ok:done" "$ok_out" "已安装完成"
assert_contains "install-ok:apt-called" "$(cat "$MOCK_LOG")" "apt-get install -y"

: > "$MOCK_LOG"
dup_en="$(
  PATH="$TEST_PATH" LC_ALL=en_US.UTF-8 KEYTAO_ROOT="$UBU_ROOT" \
  MOCK_META_LINE="$STABLE_LINE" MOCK_INSTALLED_VER="3.0.4" MOCK_LOG="$MOCK_LOG" \
  bash "$SCRIPT" 2>&1
)"
assert_contains "second-run:en" "$dup_en" "already up to date"
assert_eq "second-run:no-sudo" "" "$(cat "$MOCK_LOG")"

FAKE_HOME="$TMP_BASE/home"
mkdir -p "$FAKE_HOME/.local/share/keytao"
printf 'custom-word\n' > "$FAKE_HOME/.local/share/keytao/user.dict.yaml"
: > "$MOCK_LOG"
uninst_out="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$UBU_ROOT" HOME="$FAKE_HOME" XDG_DATA_HOME="" \
  MOCK_INSTALLED_VER="3.0.4" MOCK_LOG="$MOCK_LOG" \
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

# 9. --check scenarios (read-only, restricted PATH, real file mtimes & mocked commands)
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

# 9a. Headless container -> exits 0
headless_out="$(
  env -u DISPLAY -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE \
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:headless" "$headless_out" "没有图形桌面会话"

# 9b. Missing package -> exits 1
EMPTY_ROOT="$TMP_BASE/root-empty"
mkdir -p "$EMPTY_ROOT"
set +e
missing_out="$(
  env -u DISPLAY -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE \
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$EMPTY_ROOT" \
  bash "$SCRIPT" --check 2>&1
)"
missing_rc=$?
set -e
assert_eq "check:missing-rc" "1" "$missing_rc"
assert_contains "check:missing-fix" "$missing_out" "https://keytao.rea.ink/install.sh"

# 9c. GNOME: old session (runtime dir older than binary), daemon stopped, conflicting env, fcitx5, IBus & input source
OLD_RT="$TMP_BASE/old-runtime"
mkdir -p "$OLD_RT"
touch -d '2020-01-01 00:00:00' "$OLD_RT"
touch -d '2026-01-01 00:00:00' "$INSTALLED_ROOT/usr/lib/KeyTao/keytao-ime"
set +e
gnome_out="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" XDG_RUNTIME_DIR="$OLD_RT" \
  XDG_CURRENT_DESKTOP=ubuntu:GNOME XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=fcitx IBUS_ADDRESS=unix:path=/tmp/bad \
  MOCK_RUNNING_PROCS="fcitx5" MOCK_IBUS_ENGINES="xkb:us::eng" MOCK_GNOME_SOURCES="[('xkb', 'us')]" \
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

# 9d. KDE Wayland: unset vs other IME configured vs KeyTao configured
KDE_HOME="$TMP_BASE/kde-home"
mkdir -p "$KDE_HOME/.config"
set +e
kde_unset="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$KDE_HOME" XDG_CONFIG_HOME="$KDE_HOME/.config" \
  XDG_CURRENT_DESKTOP=KDE XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
kde_unset_rc=$?
set -e
assert_eq "check:kde-unset-rc" "1" "$kde_unset_rc"
assert_contains "check:kde-unset-fix" "$kde_unset" "keytao-wayland-launcher.desktop"

cat > "$KDE_HOME/.config/kwinrc" <<'EOF'
[Wayland]
InputMethod=org.fcitx.Fcitx5.desktop
EOF
set +e
kde_other="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$KDE_HOME" XDG_CONFIG_HOME="$KDE_HOME/.config" \
  XDG_CURRENT_DESKTOP=KDE XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
kde_other_rc=$?
set -e
assert_eq "check:kde-other-rc" "1" "$kde_other_rc"
assert_contains "check:kde-other-msg" "$kde_other" "org.fcitx.Fcitx5.desktop"
assert_contains "check:kde-other-no-overwrite" "$kde_other" "不会自动覆盖"
assert_contains "check:kde-other-fix" "$kde_other" "kwriteconfig6"

cat > "$KDE_HOME/.config/kwinrc" <<'EOF'
[Wayland]
InputMethod[$e]=/usr/share/applications/keytao-wayland-launcher.desktop
EOF
kde_ok="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$KDE_HOME" XDG_CONFIG_HOME="$KDE_HOME/.config" \
  XDG_CURRENT_DESKTOP=KDE XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:kde-ok" "$kde_ok" "未发现问题"

# 9e. Non-IBus X11 desktops (XFCE and KDE X11) with unset XMODIFIERS must report issue & repair command
set +e
xfce_bad="$(
  env -u WAYLAND_DISPLAY -u XMODIFIERS \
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
  env -u WAYLAND_DISPLAY \
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$KDE_HOME" \
  XDG_CURRENT_DESKTOP=XFCE XDG_SESSION_TYPE=x11 DISPLAY=:0 XMODIFIERS=@im=keytao \
  MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:xfce-ok" "$xfce_ok" "未发现问题"

set +e
kde_x11_bad="$(
  env -u WAYLAND_DISPLAY -u XMODIFIERS \
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$KDE_HOME" \
  XDG_CURRENT_DESKTOP=KDE XDG_SESSION_TYPE=x11 DISPLAY=:0 \
  MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
kde_x11_bad_rc=$?
set -e
assert_eq "check:kde-x11-xmod-unset-rc" "1" "$kde_x11_bad_rc"
assert_contains "check:kde-x11-xmod-unset-msg" "$kde_x11_bad" "未设置 XMODIFIERS=@im=keytao"
assert_contains "check:kde-x11-xmod-unset-fix" "$kde_x11_bad" "environment.d/keytao.conf"

# 9f. Sway & Hyprland autostart missing vs configured
SWAY_HOME="$TMP_BASE/sway-home"
mkdir -p "$SWAY_HOME/.config/sway" "$SWAY_HOME/.config/hypr"
touch "$SWAY_HOME/.config/sway/config" "$SWAY_HOME/.config/hypr/hyprland.conf"

set +e
sway_bad="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$SWAY_HOME" XDG_CONFIG_HOME="$SWAY_HOME/.config" \
  XDG_CURRENT_DESKTOP=sway XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
set -e
assert_contains "check:sway-missing" "$sway_bad" "exec keytao-ime"

printf 'exec keytao-ime\n' > "$SWAY_HOME/.config/sway/config"
sway_ok="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$SWAY_HOME" XDG_CONFIG_HOME="$SWAY_HOME/.config" \
  XDG_CURRENT_DESKTOP=sway XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:sway-ok" "$sway_ok" "未发现问题"

set +e
hypr_bad="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$SWAY_HOME" XDG_CONFIG_HOME="$SWAY_HOME/.config" \
  XDG_CURRENT_DESKTOP=Hyprland XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
set -e
assert_contains "check:hypr-missing" "$hypr_bad" "exec-once = keytao-ime"

printf 'exec-once = keytao-ime\n' > "$SWAY_HOME/.config/hypr/hyprland.conf"
hypr_ok="$(
  PATH="$TEST_PATH" LC_ALL=zh_CN.UTF-8 KEYTAO_ROOT="$INSTALLED_ROOT" HOME="$SWAY_HOME" XDG_CONFIG_HOME="$SWAY_HOME/.config" \
  XDG_CURRENT_DESKTOP=Hyprland XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 \
  XMODIFIERS=@im=keytao MOCK_RUNNING_PROCS="keytao-ime" \
  bash "$SCRIPT" --check 2>&1
)"
assert_contains "check:hypr-ok" "$hypr_ok" "未发现问题"

printf 'Summary: %d passed, %d failed\n' "$PASS" "$FAIL"
(( FAIL == 0 ))
