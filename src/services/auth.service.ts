import { AppError } from '../common/errors.js';
import { logger } from '../common/logger.js';
import { hashPassword, verifyPassword } from '../common/password.js';
import type { AuthResponseDto, LoginDto, RegisterDto } from '../dtos/auth.dto.js';
import type { UserRepository } from '../repositories/user.repository.js';
import type { AuthUser, TokenService } from './token.service.js';

export class AuthService {
  private readonly users: UserRepository;
  private readonly tokens: TokenService;
  private readonly decoyHash = hashPassword('decoy');

  constructor(users: UserRepository, tokens: TokenService) {
    this.users = users;
    this.tokens = tokens;
  }

  async register(dto: RegisterDto): Promise<AuthResponseDto> {
    const user = await this.users.create({
      email: dto.email,
      passwordHash: await hashPassword(dto.password),
      role: dto.role,
      restaurant: dto.role === 'restaurant' ? { name: dto.name, location: dto.location } : undefined,
    });
    if (!user) throw new AppError(409, 'EMAIL_TAKEN', 'Email is already registered');

    logger.info('[AuthService][register] account created', { user_id: user.id, role: user.role });
    return this.toResponse(user);
  }

  async login(dto: LoginDto): Promise<AuthResponseDto> {
    const user = await this.users.findByEmail(dto.email);
    // Hash even for unknown emails, or response time reveals which emails exist.
    const valid = await verifyPassword(dto.password, user?.passwordHash ?? (await this.decoyHash));
    if (!user?.passwordHash || !valid) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
    }
    return this.toResponse(user);
  }

  private async toResponse(user: AuthUser): Promise<AuthResponseDto> {
    return { id: user.id, role: user.role, token: await this.tokens.issue(user) };
  }
}
