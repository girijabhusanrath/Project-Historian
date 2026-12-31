import argon2 from 'argon2';
import { UnauthorizedError } from '@historian/shared';

export class AuthService {
  constructor({ userRepository, sessionService }) {
    this.userRepository = userRepository;
    this.sessionService = sessionService;
  }

  async login({ userName, password, role }) {
    const user = await this.userRepository.findActiveByUserNameAndRole(userName, role);
    if (!user)
      throw new UnauthorizedError('Invalid username, password, role, or inactive account.');

    const passwordMatches = await argon2.verify(user.password_hash, password).catch(() => false);
    if (!passwordMatches)
      throw new UnauthorizedError('Invalid username, password, role, or inactive account.');

    return this.sessionService.create(user);
  }
}
