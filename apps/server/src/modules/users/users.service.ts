import { Injectable } from '@nestjs/common';
import { uuidv7 } from '@testmind/shared';
import { count, eq } from 'drizzle-orm';
import { conflict } from '../../common/errors';
import { DbService } from '../../db/db.service';
import { projectMembers, users } from '../../db/schema';
import { TokenService } from '../auth/token.service';

@Injectable()
export class UsersService {
  constructor(
    private readonly db: DbService,
    private readonly tokens: TokenService,
  ) {}

  async list() {
    const rows = await this.db.db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
        locale: users.locale,
        createdAt: users.createdAt,
      })
      .from(users)
      .orderBy(users.createdAt);
    const memberships = await this.db.db
      .select({ userId: projectMembers.userId, value: count() })
      .from(projectMembers)
      .groupBy(projectMembers.userId);
    const countByUser = new Map(memberships.map((item) => [item.userId, Number(item.value ?? 0)]));
    return rows.map((row) => ({
      ...row,
      projectCount: countByUser.get(row.id) ?? 0,
    }));
  }

  async findByEmail(email: string) {
    const [row] = await this.db.db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
        locale: users.locale,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.email, email.toLowerCase()))
      .limit(1);
    return row ?? null;
  }

  async create(input: { email: string; password: string; name: string; role?: 'admin' | 'user' }) {
    const existing = await this.findByEmail(input.email);
    if (existing) {
      throw conflict('Email already registered');
    }
    const passwordHash = await this.tokens.hashPassword(input.password);
    const [created] = await this.db.db
      .insert(users)
      .values({
        id: uuidv7(),
        email: input.email.toLowerCase(),
        passwordHash,
        name: input.name,
        role: input.role ?? 'user',
      })
      .returning();
    return {
      id: created.id,
      email: created.email,
      name: created.name,
      role: created.role,
      createdAt: created.createdAt,
    };
  }
}
