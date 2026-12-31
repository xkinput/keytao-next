#!/usr/bin/env bash
# Runs inside each Linux container in .github/workflows/install-linux.yml.
# Usage: ci-verify-linux-install.sh <stable|alpha> <install|install-or-refuse>
set -euo pipefail

CHANNEL="${1:?channel required (stable or alpha)}"
EXPECT="${2:?expect mode required (install or install-or-refuse)}"
SCRIPT="/work/public/install.sh"

bootstrap_prereqs() {
  if command -v curl >/dev/null 2>&1; then
    return 0
  fi
  if command -v apt-get >/dev/null 2>&1; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y --no-install-recommends curl ca-certificates
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y curl ca-certificates
  elif command -v zypper >/dev/null 2>&1; then
    zypper --non-interactive refresh
    zypper --non-interactive install curl ca-certificates
  elif command -v pacman >/dev/null 2>&1; then
    pacman -Sy --noconfirm curl ca-certificates
  else
    echo "ERROR: cannot install curl in this container" >&2
    exit 1
  fi
}

bootstrap_prereqs

declare -a INSTALL_ARGS=()
if [[ "$CHANNEL" == "alpha" ]]; then
  INSTALL_ARGS+=(--alpha)
fi

echo "==> [1/6] First install (channel=$CHANNEL expect=$EXPECT)"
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
  if command -v dpkg-query >/dev/null 2>&1 && dpkg-query -W -f='${Status}\n' key-tao 2>/dev/null | grep -q 'install ok installed'; then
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

echo "==> [2/6] Second run (must report already up to date)"
second_out="$(bash "$SCRIPT" "${INSTALL_ARGS[@]}" 2>&1)"
printf '%s\n' "$second_out"
if ! printf '%s\n' "$second_out" | grep -Eq '(已是最新|already up to date)'; then
  echo "ERROR: second run did not report already up to date" >&2
  exit 1
fi

echo "==> [3/6] --check in headless container (must report no session sensibly, not crash)"
check_out="$(env -u DISPLAY -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE bash "$SCRIPT" --check 2>&1)"
printf '%s\n' "$check_out"
if ! printf '%s\n' "$check_out" | grep -Eq '(没有图形桌面会话|No graphical session)'; then
  echo "ERROR: --check did not report missing graphical session" >&2
  exit 1
fi

echo "==> [4/6] Verify installed binaries and desktop entries"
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

echo "==> [5/6] Verify keytao-ime --version and ELF library resolution (ldd)"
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

echo "==> [6/6] Verify --uninstall removes package and preserves user words"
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
