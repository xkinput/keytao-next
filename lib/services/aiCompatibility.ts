export const LATEST_PREDICT_PROTOCOL = 2
export const LEGACY_V1_DEADLINE_MS = 2_600

export interface ClientCompatibilityInfo {
  minPredictProtocol: number
  latestPredictProtocol: number
  minClientVersion: string | null
  upgradeRequired: boolean
  upgradeMessage: string | null
}

export interface UpgradeRejection {
  upgradeRequired: true
  status: 426
  body: {
    error: string
    code: 'UPGRADE_REQUIRED'
    minProtocol: number
    latestProtocol: number
    minClientVersion?: string
  }
}

export interface UpgradeAllowed {
  upgradeRequired: false
  minProtocol: number
  minClientVersion: string | null
}

function parseSemver(version: string): { parts: [number, number, number]; prerelease: string | null } | null {
  const trimmed = version.trim().replace(/^v/i, '')
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(trimmed)
  if (!match) return null
  return {
    parts: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ?? null,
  }
}

function comparePrerelease(a: string | null, b: string | null): number {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  const aParts = a.split('.')
  const bParts = b.split('.')
  const len = Math.max(aParts.length, bParts.length)
  for (let i = 0; i < len; i++) {
    const left = aParts[i]
    const right = bParts[i]
    if (left === undefined) return -1
    if (right === undefined) return 1
    const leftNum = /^\d+$/.test(left) ? Number(left) : null
    const rightNum = /^\d+$/.test(right) ? Number(right) : null
    if (leftNum !== null && rightNum !== null) {
      if (leftNum !== rightNum) return leftNum - rightNum
    } else if (leftNum !== null) {
      return -1
    } else if (rightNum !== null) {
      return 1
    } else if (left !== right) {
      return left < right ? -1 : 1
    }
  }
  return 0
}

export function isClientVersionBelow(clientVersion: string | null | undefined, minVersion: string): boolean {
  const minParsed = parseSemver(minVersion)
  if (!minParsed) return false
  if (!clientVersion || !clientVersion.trim()) return true
  const clientParsed = parseSemver(clientVersion)
  if (!clientParsed) return false
  for (let i = 0; i < 3; i++) {
    if (clientParsed.parts[i] !== minParsed.parts[i]) {
      return clientParsed.parts[i] < minParsed.parts[i]
    }
  }
  return comparePrerelease(clientParsed.prerelease, minParsed.prerelease) < 0
}

export function readMinPredictProtocol(): number {
  const raw = process.env.AI_PREDICT_MIN_PROTOCOL?.trim()
  if (!raw) return 1
  const parsed = Number(raw)
  if (!Number.isInteger(parsed)) return 1
  return Math.min(LATEST_PREDICT_PROTOCOL, Math.max(1, parsed))
}

export function readMinClientVersion(): string | null {
  const raw = process.env.AI_MIN_CLIENT_VERSION?.trim()
  return raw && parseSemver(raw) ? raw : null
}

export function parsePredictProtocolHeader(request: Request): number {
  const raw = request.headers.get('x-keytao-predict-protocol')?.trim()
  if (!raw || !/^\d+$/.test(raw)) return 1
  const parsed = Number(raw)
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : 1
}

export function parsePredictDeadlineHeader(request: Request): number | null | undefined {
  const raw = request.headers.get('x-keytao-predict-deadline-ms')?.trim()
  if (raw === undefined || raw === '') return undefined
  if (!/^\d+$/.test(raw)) return null
  const parsed = Number(raw)
  if (!Number.isSafeInteger(parsed) || parsed < 500 || parsed > 10_000) return null
  return parsed
}

export function checkAiClientCompatibility(
  request: Request,
  options: { predictProtocol?: number } = {},
): UpgradeRejection | UpgradeAllowed {
  const minProtocol = readMinPredictProtocol()
  const minClientVersion = readMinClientVersion()
  const clientVersion = request.headers.get('x-keytao-client-version')?.trim() ?? null

  if (options.predictProtocol !== undefined && options.predictProtocol < minProtocol) {
    return {
      upgradeRequired: true,
      status: 426,
      body: {
        error: '当前客户端版本过旧，请升级至最新版 KeyTao App 后继续使用 AI 智能联想。',
        code: 'UPGRADE_REQUIRED',
        minProtocol,
        latestProtocol: LATEST_PREDICT_PROTOCOL,
        ...(minClientVersion ? { minClientVersion } : {}),
      },
    }
  }

  if (minClientVersion && isClientVersionBelow(clientVersion, minClientVersion)) {
    return {
      upgradeRequired: true,
      status: 426,
      body: {
        error: `当前客户端版本过旧，请升级至 KeyTao ${minClientVersion} 及以上版本后继续使用 AI 服务。`,
        code: 'UPGRADE_REQUIRED',
        minProtocol,
        latestProtocol: LATEST_PREDICT_PROTOCOL,
        minClientVersion,
      },
    }
  }

  return {
    upgradeRequired: false,
    minProtocol,
    minClientVersion,
  }
}

export function buildClientCompatibilityInfo(request: Request): ClientCompatibilityInfo {
  const minPredictProtocol = readMinPredictProtocol()
  const minClientVersion = readMinClientVersion()
  const clientVersion = request.headers.get('x-keytao-client-version')?.trim() ?? null
  const upgradeRequired = Boolean(minClientVersion && isClientVersionBelow(clientVersion, minClientVersion))
  return {
    minPredictProtocol,
    latestPredictProtocol: LATEST_PREDICT_PROTOCOL,
    minClientVersion,
    upgradeRequired,
    upgradeMessage: upgradeRequired
      ? `AI 接口已升级，请更新至 KeyTao ${minClientVersion} 及以上版本以获得完整体验。`
      : null,
  }
}
