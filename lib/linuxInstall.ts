export const LINUX_INSTALL_SCRIPT_URL = 'https://keytao.rea.ink/install.sh'
export const LINUX_INSTALL_GUIDE_URL = 'https://keytao.rea.ink/install/linux.md'
export const LINUX_PACKAGE_API_URL = 'https://keytao.rea.ink/api/install/linux-package'
export const LINUX_CDN_BASE_URL = 'https://dl.keytao.rea.ink'
export const LINUX_DOCS_URL =
  'https://github.com/xkinput/keytao-app/blob/main/docs/linux-install.md'
export const LINUX_NIX_DOCS_URL = `${LINUX_DOCS_URL}#nix--nixos`
export const LINUX_APP_RELEASES_URL = 'https://github.com/xkinput/keytao-app/releases'

export interface LinuxSupportedSystem {
  id: 'ubuntu' | 'debian' | 'fedora' | 'opensuse' | 'arch' | 'nixos'
  name: string
  minVersion?: string
  packageFormat: 'deb' | 'rpm' | 'arch-pacman' | 'nix-flake'
  installMethod: string
  includedInOneLinerSummary: boolean
}

export const LINUX_SUPPORTED_SYSTEMS: readonly LinuxSupportedSystem[] = [
  {
    id: 'ubuntu',
    name: 'Ubuntu 24.04',
    minVersion: '24.04+',
    packageFormat: 'deb',
    installMethod: 'apt-get install',
    includedInOneLinerSummary: true,
  },
  {
    id: 'debian',
    name: 'Debian 13',
    minVersion: '13+',
    packageFormat: 'deb',
    installMethod: 'apt-get install',
    includedInOneLinerSummary: true,
  },
  {
    id: 'fedora',
    name: 'Fedora 40',
    minVersion: '40+',
    packageFormat: 'rpm',
    installMethod: 'dnf install',
    includedInOneLinerSummary: true,
  },
  {
    id: 'opensuse',
    name: 'openSUSE Tumbleweed（KeyTao 4.0 起）',
    packageFormat: 'rpm',
    installMethod: 'zypper install --allow-unsigned-rpm',
    includedInOneLinerSummary: true,
  },
  {
    id: 'arch',
    name: 'Arch',
    packageFormat: 'arch-pacman',
    installMethod: 'pacman -U (repackaged from verified deb)',
    includedInOneLinerSummary: true,
  },
  {
    id: 'nixos',
    name: 'NixOS',
    packageFormat: 'nix-flake',
    installMethod: 'NixOS flake module (services.keytao-app.enable = true)',
    includedInOneLinerSummary: false,
  },
] as const

export function formatLinuxSupportedSummary(): string {
  const names = Object.fromEntries(
    LINUX_SUPPORTED_SYSTEMS.map(system => [system.id, system.name])
  ) as Record<LinuxSupportedSystem['id'], string>
  return `${names.ubuntu}、${names.debian}、${names.fedora} 及更新版本，${names.opensuse}，${names.arch}。`
}

export const LINUX_INSTALL_COMMANDS = {
  install: `curl -fsSL ${LINUX_INSTALL_SCRIPT_URL} | bash`,
  installAlpha: `curl -fsSL ${LINUX_INSTALL_SCRIPT_URL} | bash -s -- --alpha`,
  installVersion: `curl -fsSL ${LINUX_INSTALL_SCRIPT_URL} | bash -s -- --version <version>`,
  check: `curl -fsSL ${LINUX_INSTALL_SCRIPT_URL} | bash -s -- --check`,
  uninstall: `curl -fsSL ${LINUX_INSTALL_SCRIPT_URL} | bash -s -- --uninstall`,
  manual: [
    'sudo apt install ./keytao-app-*.deb     # Ubuntu、Debian',
    'sudo dnf install ./keytao-app-*.rpm     # Fedora',
  ].join('\n'),
  manualOpenSuse: 'sudo zypper install --allow-unsigned-rpm ./keytao-app-*.rpm',
} as const

export function getLinuxInstallCommand(channel: 'stable' | 'alpha' = 'stable'): string {
  return channel === 'alpha' ? LINUX_INSTALL_COMMANDS.installAlpha : LINUX_INSTALL_COMMANDS.install
}

export const LINUX_AI_PROMPT = [
  '请在这台 Linux 电脑上安装 KeyTao 键道输入法。',
  `先读 ${LINUX_INSTALL_GUIDE_URL} ，照里面的步骤做。`,
  '需要 sudo 或者要改我的设置时，先告诉我要做什么。',
  '装好后检查一遍，再告诉我怎么切换到 KeyTao。',
].join('\n')

export interface LinuxDownloadCardSpec {
  variantId: 'linux-deb-x64' | 'linux-deb-arm64' | 'linux-rpm-x64' | 'linux-rpm-arm64'
  title: string
  distros: string
}

export const LINUX_DOWNLOAD_CARDS: readonly LinuxDownloadCardSpec[] = [
  { variantId: 'linux-deb-x64', title: 'deb · x64', distros: 'Ubuntu、Debian' },
  { variantId: 'linux-deb-arm64', title: 'deb · arm64', distros: 'Ubuntu、Debian' },
  { variantId: 'linux-rpm-x64', title: 'rpm · x64', distros: 'Fedora' },
  { variantId: 'linux-rpm-arm64', title: 'rpm · arm64', distros: 'Fedora' },
] as const

export function buildLinuxInstallMarkdown(): string {
  const systemRows = LINUX_SUPPORTED_SYSTEMS.map(
    s => `| ${s.name}${s.minVersion ? ` (${s.minVersion})` : ''} | ${s.packageFormat} | \`${s.installMethod}\` |`
  ).join('\n')

  return `# KeyTao Linux Installation Guide (for AI Agents)

This document gives an AI terminal agent the exact steps to install, configure, and verify KeyTao on Linux.

## Before You Make Changes (Ask the User First)

1. **Before running \`sudo\` or installing/removing packages**: tell the user what package, version/channel, and package-manager command will be run, and ask for confirmation.
2. **Before changing any desktop setting or dotfile** (\`~/.config/kwinrc\`, GNOME \`gsettings\`, \`~/.config/environment.d/keytao.conf\`, \`~/.profile\`, Sway/Hyprland config, or disabling Fcitx5/IBus autostart): show the exact file or command and ask for confirmation.
3. Never pipe arbitrary downloaded content into \`eval\`. Use the official installer script (\`${LINUX_INSTALL_SCRIPT_URL}\`), which resolves the package via \`${LINUX_PACKAGE_API_URL}\`, downloads from \`${LINUX_CDN_BASE_URL}\`, verifies SHA-256, and checks glibc compatibility before calling \`sudo\`.

## Supported Systems

Architectures: \`x86_64\` (x64) and \`aarch64\` (arm64).

| System | Package | Method |
| --- | --- | --- |
${systemRows}

Derivatives are matched via \`ID_LIKE\` in \`/etc/os-release\` (e.g. Linux Mint, Pop!_OS, Manjaro, EndeavourOS). Older glibc systems (such as Ubuntu 22.04 or Debian 12) are checked dynamically against the downloaded package's glibc requirement; the script refuses cleanly without modifying the system if glibc is too old.

## Step 1: Inspect the Machine (Read-Only)

Run read-only commands first to understand the environment:

\`\`\`bash
uname -m
cat /etc/os-release
printf 'desktop=%s session=%s\\n' "\${XDG_CURRENT_DESKTOP:-}" "\${XDG_SESSION_TYPE:-}"
printf 'XMODIFIERS=%s GTK_IM_MODULE=%s QT_IM_MODULE=%s\\n' "\${XMODIFIERS:-}" "\${GTK_IM_MODULE:-}" "\${QT_IM_MODULE:-}"
pgrep -af 'keytao|fcitx|ibus' || true
\`\`\`

- If the system is **NixOS** (\`/etc/NIXOS\` or \`ID=nixos\`), do **not** run \`apt\`/\`dnf\`/\`pacman\`. Show the user the NixOS module snippet (or run \`install.sh\`, which prints it and exits 0):

\`\`\`nix
# flake.nix input:
keytao-app.url = "github:xkinput/keytao-app";

# configuration.nix:
{ inputs, ... }: {
  imports = [ inputs.keytao-app.nixosModules.default ];
  services.keytao-app.enable = true;
}
\`\`\`

## Step 2: Install KeyTao

Explain what will happen and confirm with the user before running \`sudo\`, then run:

\`\`\`bash
${LINUX_INSTALL_COMMANDS.install}
\`\`\`

Optional flags:

- Test / alpha channel: \`${LINUX_INSTALL_COMMANDS.installAlpha}\`
- Specific version: \`${LINUX_INSTALL_COMMANDS.installVersion}\`
- Re-running the same command upgrades to a newer version or reports already up to date.

Manual package commands (if the user already downloaded a \`.deb\` or \`.rpm\`):

\`\`\`bash
${LINUX_INSTALL_COMMANDS.manual}
${LINUX_INSTALL_COMMANDS.manualOpenSuse}   # openSUSE, KeyTao 4.0+
\`\`\`

## Step 3: Check Installation & Diagnose Issues

Run the read-only checker (modifies nothing):

\`\`\`bash
${LINUX_INSTALL_COMMANDS.check}
\`\`\`

It checks for:
- missing package or desktop/IBus files
- old login session (installed or upgraded without re-logging in)
- \`keytao-ime\` daemon not running
- conflicting input method environment variables (\`XMODIFIERS\`, \`GTK_IM_MODULE\`, \`QT_IM_MODULE\`, running \`fcitx\`/\`fcitx5\`)
- missing \`XMODIFIERS=@im=keytao\` in non-IBus X11 sessions (e.g. KDE X11, XFCE)
- GNOME IBus component not registered or KeyTao not added to input sources
- KDE Plasma Wayland virtual keyboard unset or configured to another input method
- Sway / Hyprland missing \`keytao-ime\` autostart

If \`--check\` runs outside a graphical session (SSH / TTY / container), it reports no graphical session and skips session-only checks.

## Step 4: Desktop-Specific Setup (Ask Before Changing Settings)

### GNOME (Wayland & X11)

- **Keep system \`ibus-daemon\` running.** Do **not** set a non-GNOME \`IBUS_ADDRESS\` override.
- Neither the package nor the app adds KeyTao to GNOME Input Sources automatically. After logging out and back in, open **Settings -> Keyboard -> Input Sources -> Add** (or run \`ibus-setup\`) and add **KeyTao / 键道**, then switch to KeyTao with **Super + Space**.
- If KeyTao does not appear in the list, run \`ibus restart && ibus list-engine | grep keytao\`.

### KDE Plasma (Wayland)

- After logging out and back in, \`keytao-ime\` configures KWin's Virtual Keyboard automatically **unless another input method is already configured**.
- If another virtual keyboard (such as Fcitx5 or Maliit) is configured, KeyTao will not overwrite it. Select **KeyTao / 键道输入法 (Wayland)** in **System Settings -> Keyboard -> Virtual Keyboard**, or (after asking the user) run (\`kwriteconfig6\` on Plasma 6, or \`kwriteconfig5\` on Plasma 5):

\`\`\`bash
kwriteconfig6 --notify --file "\${XDG_CONFIG_HOME:-\$HOME/.config}/kwinrc" --group Wayland --key InputMethod /usr/share/applications/keytao-wayland-launcher.desktop
# On Plasma 5 (e.g. Kubuntu 24.04), use kwriteconfig5 instead of kwriteconfig6.
\`\`\`

- For XWayland apps, you may ask the user before setting \`XMODIFIERS=@im=keytao\` in \`~/.config/environment.d/keytao.conf\`. Do **not** globally set \`GTK_IM_MODULE\` or \`QT_IM_MODULE\`.
- Note: KWin spawns a dedicated Wayland \`keytao-ime\` process while \`/etc/xdg/autostart/keytao-ime.desktop\` starts another \`keytao-ime\` for XIM/IBus clients. Seeing two \`keytao-ime\` processes is normal.

### KDE Plasma (X11)

- Uses the autostarted \`keytao-ime\` (XIM/IBus). The deb/rpm package does **not** set \`XMODIFIERS\`; ask the user before writing \`XMODIFIERS=@im=keytao\` to \`~/.config/environment.d/keytao.conf\`, then log out and back in.

### Sway / Hyprland

- **Sway**: ask before adding \`exec keytao-ime\` to \`~/.config/sway/config\` and reloading with \`swaymsg reload\`.
- **Hyprland**: ask before adding \`exec-once = keytao-ime\` to \`~/.config/hypr/hyprland.conf\` and reloading with \`hyprctl reload\`.

### Other Desktops & Rare Cases

- **Unity / Budgie / Pantheon / Cinnamon**: uses the IBus engine path via desktop input sources or \`ibus-setup\`; keep system \`ibus-daemon\`.
- **Other Wayland compositors**: the compositor must support \`input-method-v2\`; add \`keytao-ime\` to compositor autostart if XDG autostart is not executed.
- **Other X11 sessions (XFCE, MATE, i3, …)**: uses XIM/IBus. The deb/rpm package does **not** set \`XMODIFIERS\`; ask the user before adding \`export XMODIFIERS="@im=keytao"\` to \`~/.profile\` (or a file loaded by the session), then log out and back in.
- **Chromium / Electron (Wayland)** and **QQ / WeChat (XWayland wrapper)**: see the full documentation for per-app flags and wrapper scripts without polluting global environment variables: ${LINUX_DOCS_URL}

## Step 5: Verify & Hand Back to the User

1. Verify binaries and desktop files:
   \`\`\`bash
   ls -l /usr/bin/keytao-app /usr/bin/keytao-ime \\
     /usr/share/applications/KeyTao.desktop \\
     /usr/share/applications/keytao-wayland-launcher.desktop \\
     /usr/share/ibus/component/keytao.xml \\
     /etc/xdg/autostart/keytao-ime.desktop
   keytao-ime --version
   \`\`\`
2. Re-run \`${LINUX_INSTALL_COMMANDS.check}\` and report any remaining items clearly.
3. Tell the user:
   - Log out and log back in once so desktop session integration takes effect.
   - Open **KeyTao** (\`keytao-app\`) and follow the onboarding to install and deploy a scheme (e.g. 键道6).
   - How to activate/switch to KeyTao on their detected desktop (GNOME: add KeyTao in Settings -> Keyboard -> Input Sources, then \`Super + Space\`; KDE Wayland: direct typing after login unless another virtual keyboard is configured; KDE X11 / other X11 desktops: ensure \`XMODIFIERS=@im=keytao\` is set; Sway/Hyprland: ensure \`keytao-ime\` is in autostart; \`Shift\` tap toggles Chinese/English, \`F4\` opens the Rime menu).

## Uninstall & Data Paths

- Uninstall (keeps user schemes and dictionaries):
  \`\`\`bash
  ${LINUX_INSTALL_COMMANDS.uninstall}
  \`\`\`
- User schemes, dictionaries, and config: \`~/.local/share/keytao\` (or \`$XDG_DATA_HOME/keytao\`)
- Logs: \`~/.local/state/keytao/log/keytao-ime.log\` (or \`$XDG_STATE_HOME/keytao/log/keytao-ime.log\`)
- Full documentation: ${LINUX_DOCS_URL}
`
}
