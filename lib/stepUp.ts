import { SignJWT, jwtVerify, errors } from 'jose'

const jwtSecret = process.env.JWT_SECRET
if (process.env.NODE_ENV === 'production' && !jwtSecret) {
  throw new Error('JWT_SECRET is required in production')
}
const secret = new TextEncoder().encode(jwtSecret || 'your-secret-key')

const STEP_UP_TYPE = 'step-up'
const STEP_UP_AUDIENCE = 'keytao-step-up'
export const STEP_UP_TTL_SECONDS = 60

interface StepUpUser {
  id: number
  tokenVersion: number
}

export async function signStepUpToken(user: StepUpUser): Promise<string> {
  const expiresAt = Math.floor(Date.now() / 1000) + STEP_UP_TTL_SECONDS
  return new SignJWT({ tv: user.tokenVersion })
    .setProtectedHeader({ alg: 'HS256', typ: STEP_UP_TYPE })
    .setAudience(STEP_UP_AUDIENCE)
    .setSubject(String(user.id))
    .setExpirationTime(expiresAt)
    .sign(secret)
}

export async function verifyStepUpToken(token: string | null, user: StepUpUser): Promise<boolean> {
  if (!token) return false
  try {
    const { payload, protectedHeader } = await jwtVerify(token, secret, {
      algorithms: ['HS256'],
      audience: STEP_UP_AUDIENCE,
      requiredClaims: ['exp', 'sub', 'tv'],
    })
    return protectedHeader.typ === STEP_UP_TYPE
      && payload.sub === String(user.id)
      && payload.tv === user.tokenVersion
  } catch (error) {
    if (error instanceof errors.JOSEError) return false
    throw error
  }
}
