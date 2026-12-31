#!/usr/bin/env bash
# Runs inside each Linux container in .github/workflows/install-linux.yml.
# Usage: ci-verify-linux-install.sh <stable|alpha> <install|install-or-refuse>
set -euo pipefail

CHANNEL="${1:?channel required (stable or alpha)}"
EXPECT="${2:?expect mode required (install or install-or-refuse)}"
SCRIPT="/work/public/install.sh"

bootstrap_prereqs() {
  if command -v apt-get >/dev/null 2>&1; then
    if ! command -v curl >/dev/null 2>&1; then
      export DEBIAN_FRONTEND=noninteractive
      apt-get update -qq
      apt-get install -y --no-install-recommends curl ca-certificates
    fi
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y curl ca-certificates glibc-langpack-zh
    unset LC_ALL LC_MESSAGES LANGUAGE
    export LANG=zh_CN.UTF-8
  elif command -v zypper >/dev/null 2>&1; then
    zypper --non-interactive refresh
    zypper --non-interactive install curl ca-certificates glibc-locale
    unset LC_ALL LC_MESSAGES LANGUAGE
    export LANG=zh_CN.UTF-8
  elif command -v pacman >/dev/null 2>&1; then
    if ! command -v curl >/dev/null 2>&1; then
      pacman -Sy --noconfirm curl ca-certificates
    fi
  elif ! command -v curl >/dev/null 2>&1; then
    echo "ERROR: cannot install curl in this container" >&2
    exit 1
  fi
}

verify_version_tools() {
  if command -v dpkg >/dev/null 2>&1; then
    echo "==> Verifying Debian version order with real dpkg --compare-versions"
    dpkg --compare-versions "1:4.0.0" gt "1:4.0.0~alpha.5"
    dpkg --compare-versions "1:4.0.0~alpha.5" gt "4.0.0-alpha.4"
    dpkg --compare-versions "4.0.0-alpha.4" gt "3.0.4"
  elif command -v dnf >/dev/null 2>&1 && command -v rpm >/dev/null 2>&1; then
    echo "==> Verifying RPM version order with real rpm.vercmp / rpm.ver"
    [[ "$(rpm --eval "%{lua:print(rpm.vercmp('4.0.0', '4.0.0~alpha.5'))}")" == "1" ]]
    [[ "$(rpm --eval "%{lua:print(rpm.ver('1:4.0.0') > rpm.ver('1:4.0.0~alpha.5') and 1 or 0)}")" == "1" ]]
    [[ "$(rpm --eval "%{lua:print(rpm.ver('1:4.0.0~alpha.5') > rpm.ver('4.0.0-alpha.4') and 1 or 0)}")" == "1" ]]
    [[ "$(rpm --eval "%{lua:print(rpm.ver('1:4.0.0~alpha.5') > rpm.ver('4.0.0_alpha.4') and 1 or 0)}")" == "1" ]]
    [[ "$(rpm --eval "%{lua:print(rpm.ver('4.0.0-alpha.4') > rpm.ver('3.0.4') and 1 or 0)}")" == "1" ]]
    [[ "$(rpm --eval "%{lua:print(rpm.ver('4.0.0_alpha.4') > rpm.ver('3.0.4') and 1 or 0)}")" == "1" ]]
  elif command -v vercmp >/dev/null 2>&1; then
    echo "==> Verifying Arch version order with real vercmp"
    [[ "$(vercmp '4.0.0-1' '4.0.0alpha.5-1')" == "1" ]]
    [[ "$(vercmp '4.0.0alpha.5-1' '3.0.4-1')" == "1" ]]
  fi
}

verify_truncated_download() {
  echo "==> Verifying cut-off install.sh download executes nothing"
  local size cut rc
  size="$(wc -c < "$SCRIPT")"
  size="${size// /}"
  for cut in $((size - 2)) $((size - 5)) $((size - 12)) $((size / 2)); do
    set +e
    head -c "$cut" "$SCRIPT" | bash -s -- >/dev/null 2>&1
    rc=$?
    set -e
    if [[ "$rc" -eq 0 ]]; then
      echo "ERROR: truncated install.sh ($cut/$size bytes) exited 0" >&2
      exit 1
    fi
  done
  if [[ -e /usr/bin/keytao-app || -e /usr/bin/keytao-ime ]]; then
    echo "ERROR: truncated install.sh modified the system" >&2
    exit 1
  fi
}

query_installed_ver() {
  if command -v dpkg-query >/dev/null 2>&1; then
    # shellcheck disable=SC2016
    LC_ALL=C dpkg-query -W -f='${Version}\n' key-tao 2>/dev/null || true
  elif command -v rpm >/dev/null 2>&1; then
    LC_ALL=C rpm -q --qf '%{VERSION}\n' key-tao 2>/dev/null || true
  elif command -v pacman >/dev/null 2>&1; then
    LC_ALL=C pacman -Q key-tao 2>/dev/null | sed 's/^key-tao //' || true
  fi
}

bootstrap_prereqs
verify_version_tools
if [[ "${TEST_TRUNCATION:-0}" == "1" ]]; then
  verify_truncated_download
fi

declare -a INSTALL_ARGS=()
if [[ "$CHANNEL" == "alpha" ]]; then
  INSTALL_ARGS+=(--alpha)
fi

echo "==> [1/7] First install (channel=$CHANNEL expect=$EXPECT LANG=${LANG:-})"
set +e
first_out="$(bash "$SCRIPT" "${INSTALL_ARGS[@]}" 2>&1)"
first_rc=$?
set -e
printf '%s\n' "$first_out"

if [[ "$EXPECT" == "install-or-refuse" && "$first_rc" -ne 0 ]]; then
  echo "==> Installer refused cleanly on older distro (rc=$first_rc); verifying clean state"
  if [[ -e /usr/bin/keytao-app || -e /usr/bin/keytao-ime ]]; then
    echo "ERROR: partial installation left behind after refusal" >&2
    exit 1
  fi
  if command -v dpkg-query >/dev/null 2>&1 && LC_ALL=C dpkg-query -W -f='${Status}\n' key-tao 2>/dev/null | grep -q 'install ok installed'; then
    echo "ERROR: key-tao package was installed despite refusal" >&2
    exit 1
  fi
  echo "==> Checking --check behaves sensibly when not installed"
  set +e
  check_out="$(env -u DISPLAY -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE bash "$SCRIPT" --check 2>&1)"
  check_rc=$?
  set -e
  printf '%s\n' "$check_out"
  if [[ "$check_rc" -eq 0 ]]; then
    echo "ERROR: --check should report missing package" >&2
    exit 1
  fi
  echo "PASS: cleanly refused incompatible glibc/distro without side effects"
  exit 0
fi

if [[ "$first_rc" -ne 0 ]]; then
  echo "ERROR: install failed unexpectedly (rc=$first_rc)" >&2
  exit "$first_rc"
fi

echo "==> [2/7] Second run (must report already up to date)"
second_out="$(bash "$SCRIPT" "${INSTALL_ARGS[@]}" 2>&1)"
printf '%s\n' "$second_out"
if ! printf '%s\n' "$second_out" | grep -Eq '(已是最新|already up to date)'; then
  echo "ERROR: second run did not report already up to date" >&2
  exit 1
fi

echo "==> [3/7] --check in headless/root container (must report desktop terminal note sensibly, not crash)"
check_out="$(env -u DISPLAY -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE bash "$SCRIPT" --check 2>&1)"
printf '%s\n' "$check_out"
if ! printf '%s\n' "$check_out" | grep -Eq '(没有图形桌面会话|No graphical session|图形桌面终端|desktop terminal)'; then
  echo "ERROR: --check did not report missing graphical session / desktop terminal note" >&2
  exit 1
fi

echo "==> [4/7] Verify installed binaries and desktop entries"
for required_exec in /usr/bin/keytao-app /usr/bin/keytao-ime; do
  if [[ ! -x "$required_exec" ]]; then
    echo "ERROR: missing executable $required_exec" >&2
    exit 1
  fi
done
for required_file in \
  /usr/lib/KeyTao/keytao-app \
  /usr/lib/KeyTao/keytao-ime \
  /usr/share/applications/KeyTao.desktop \
  /usr/share/applications/keytao-wayland-launcher.desktop \
  /usr/share/ibus/component/keytao.xml \
  /etc/xdg/autostart/keytao-ime.desktop; do
  if [[ ! -f "$required_file" ]]; then
    echo "ERROR: missing file $required_file" >&2
    exit 1
  fi
done

echo "==> [5/7] Verify keytao-ime --version and ELF library resolution (ldd)"
ver_out="$(/usr/bin/keytao-ime --version)"
printf 'keytao-ime --version => %s\n' "$ver_out"
if [[ -z "$ver_out" ]]; then
  echo "ERROR: keytao-ime --version produced empty output" >&2
  exit 1
fi

check_ldd() {
  local target="$1"
  local linked
  linked="$(env -u LD_LIBRARY_PATH ldd "$target" 2>&1)" || {
    echo "ERROR: ldd failed for $target" >&2
    printf '%s\n' "$linked" >&2
    exit 1
  }
  if [[ "$linked" == *"not found"* ]]; then
    echo "ERROR: unresolved shared libraries in $target:" >&2
    printf '%s\n' "$linked" >&2
    exit 1
  fi
}

check_ldd /usr/lib/KeyTao/keytao-app
check_ldd /usr/lib/KeyTao/keytao-ime
if [[ -x /usr/lib/KeyTao/keytao-voice ]]; then
  check_ldd /usr/lib/KeyTao/keytao-voice
fi
while IFS= read -r -d '' lib; do
  # Skip Dart AOT snapshot libraries that are not dynamically linked
  if ldd "$lib" 2>&1 | grep -q 'not a dynamic executable'; then
    continue
  fi
  check_ldd "$lib"
done < <(find /usr/lib/KeyTao/lib /usr/lib/KeyTao/runtime/lib -type f \( -name '*.so' -o -name '*.so.*' \) -print0 2>/dev/null)

if [[ "$CHANNEL" == "alpha" ]]; then
  echo "==> [6/7] Verify alpha -> plain (no change) -> --version 3.0.4 (non-openSUSE) -> --alpha"
  alpha_ver="$(query_installed_ver)"
  plain_out="$(bash "$SCRIPT" 2>&1)"
  printf '%s\n' "$plain_out"
  if ! printf '%s\n' "$plain_out" | grep -Eq '(未做任何修改|no changes were made)'; then
    echo "ERROR: plain command after alpha did not refuse silent downgrade" >&2
    exit 1
  fi
  if [[ "$(query_installed_ver)" != "$alpha_ver" ]]; then
    echo "ERROR: plain command changed installed alpha version ($alpha_ver -> $(query_installed_ver))" >&2
    exit 1
  fi
  if ! command -v zypper >/dev/null 2>&1; then
    down_out="$(bash "$SCRIPT" --version 3.0.4 2>&1)"
    printf '%s\n' "$down_out"
    down_ver="$(query_installed_ver)"
    if [[ "$down_ver" != 3.0.4* ]]; then
      echo "ERROR: --version 3.0.4 left version $down_ver" >&2
      exit 1
    fi
    up_out="$(bash "$SCRIPT" --alpha 2>&1)"
    printf '%s\n' "$up_out"
    up_ver="$(query_installed_ver)"
    if [[ "$up_ver" != "$alpha_ver" ]]; then
      echo "ERROR: --alpha after 3.0.4 left version $up_ver (expected $alpha_ver)" >&2
      exit 1
    fi
  else
    echo "==> Skipping --version 3.0.4 downgrade on openSUSE (3.0.4 rpm requires procps-ng)"
  fi
fi

echo "==> [7/7] Verify --uninstall removes package and preserves user words"
mkdir -p "$HOME/.local/share/keytao"
printf 'user-custom-entry\n' > "$HOME/.local/share/keytao/user-words.txt"
uninstall_out="$(bash "$SCRIPT" --uninstall 2>&1)"
printf '%s\n' "$uninstall_out"
if [[ -e /usr/bin/keytao-app || -e /usr/bin/keytao-ime ]]; then
  echo "ERROR: binaries still exist after --uninstall" >&2
  exit 1
fi
if [[ ! -f "$HOME/.local/share/keytao/user-words.txt" ]]; then
  echo "ERROR: user words were deleted by --uninstall" >&2
  exit 1
fi
if ! printf '%s\n' "$uninstall_out" | grep -q '.local/share/keytao'; then
  echo "ERROR: --uninstall did not print where user data is kept" >&2
  exit 1
fi

echo "PASS: all Linux install checks passed ($CHANNEL)"
