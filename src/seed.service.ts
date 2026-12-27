import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuthService } from './auth/auth.service';
import { User } from './entities';

/** Cria o admin inicial a partir de ADMIN_EMAIL/ADMIN_PASSWORD se ele ainda não existir. Nunca sobrescreve senha. */
@Injectable()
export class SeedService implements OnApplicationBootstrap {
  private readonly log = new Logger('Seed');
  constructor(@InjectRepository(User) private readonly users: Repository<User>, private readonly auth: AuthService) {}
  async onApplicationBootstrap() {
    const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
    const password = process.env.ADMIN_PASSWORD;
    if (!email || !password) return;
    const existing = await this.users.findOne({ where: { email } });
    if (existing) {
      if (existing.role !== 'admin') await this.users.update(existing.id, { role: 'admin' });
      return;
    }
    await this.users.save(this.users.create({ email, passwordHash: await this.auth.hashPassword(password), role: 'admin' }));
    this.log.log(`Admin inicial criado: ${email}`);
  }
}
