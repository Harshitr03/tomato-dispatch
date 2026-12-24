import { jwtVerify, SignJWT } from 'jose';
import { ROLES, type Role } from '../common/roles.js';

const ALGORITHM = 'HS256';
const LIFETIME = '24h';

export interface AuthUser {
  id: string;
  role: Role;
}

export class TokenService {
  private readonly key: Uint8Array;

  constructor(secret: string) {
    this.key = new TextEncoder().encode(secret);
  }

  issue(user: AuthUser): Promise<string> {
    return new SignJWT({ role: user.role })
      .setProtectedHeader({ alg: ALGORITHM })
      .setSubject(user.id)
      .setIssuedAt()
      .setExpirationTime(LIFETIME)
      .sign(this.key);
  }

  /** Returns null when the token is forged, expired or malformed. */
  async verify(token: string): Promise<AuthUser | null> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: [ALGORITHM],
        requiredClaims: ['sub', 'exp'],
      });
      const role = ROLES.find((r) => r === payload.role);
      return payload.sub && role ? { id: payload.sub, role } : null;
    } catch {
      return null;
    }
  }
}
