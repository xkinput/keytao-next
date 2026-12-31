import { describe, expect, it } from 'vitest'
import { GET } from '@/app/install/linux.md/route'
import {
  formatLinuxSupportedSummary,
  getLinuxInstallCommand,
  LINUX_AI_PROMPT,
  LINUX_INSTALL_COMMANDS,
  LINUX_INSTALL_GUIDE_URL,
  LINUX_INSTALL_SCRIPT_URL,
  LINUX_SUPPORTED_SYSTEMS,
} from '@/lib/linuxInstall'

describe('Linux install shared metadata and /install/linux.md route', () => {
  it('formats the exact approved supported-systems summary', () => {
    expect(formatLinuxSupportedSummary()).toBe(
      'Ubuntu 24.04、Debian 13、Fedora 40 及更新版本，openSUSE Tumbleweed（KeyTao 4.0 起），Arch。'
    )
  })

  it('keeps the AI prompt pointed at the shared linux.md URL and switches one-liner by channel', () => {
    expect(LINUX_AI_PROMPT).toContain(LINUX_INSTALL_GUIDE_URL)
    expect(LINUX_INSTALL_COMMANDS.install).toContain(LINUX_INSTALL_SCRIPT_URL)
    expect(LINUX_INSTALL_COMMANDS.check).toContain('--check')
    expect(LINUX_INSTALL_COMMANDS.uninstall).toContain('--uninstall')
    expect(getLinuxInstallCommand('stable')).toBe(LINUX_INSTALL_COMMANDS.install)
    expect(getLinuxInstallCommand('alpha')).toBe(`${LINUX_INSTALL_COMMANDS.install} -s -- --alpha`)
  })

  it('serves /install/linux.md as text/markdown containing shared commands and systems', async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/markdown')

    const body = await res.text()
    expect(body).toContain(LINUX_INSTALL_COMMANDS.install)
    expect(body).toContain(LINUX_INSTALL_COMMANDS.check)
    expect(body).toContain(LINUX_INSTALL_COMMANDS.uninstall)
    for (const system of LINUX_SUPPORTED_SYSTEMS) {
      expect(body).toContain(system.name)
    }
    expect(body).toContain('sudo')
    expect(body).toContain('kwriteconfig6')
    expect(body).toContain('kwriteconfig5')
    expect(body).toContain('--notify')
    expect(body).toContain('${XDG_CONFIG_HOME:-$HOME/.config}/kwinrc')
    expect(body).toContain('/usr/share/applications/keytao-wayland-launcher.desktop')
    expect(body).toContain('keytao-ime --version')
    expect(body).toContain('/api/install/linux-package')
    expect(body).toContain('XMODIFIERS=@im=keytao')
    expect(body).toContain('Input Sources')
    expect(body).not.toContain('printenv XMODIFIERS GTK_IM_MODULE QT_IM_MODULE')
    expect(body).toContain('XMODIFIERS=%s')
    expect(body).toContain('GTK_IM_MODULE=%s')
    expect(body).toContain('QT_IM_MODULE=%s')
  })
})
