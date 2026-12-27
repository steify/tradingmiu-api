import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type Role = 'user' | 'admin';

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'citext', unique: true, nullable: true }) email!:
    string | null;
  @Column({
    name: 'password_hash',
    type: 'text',
    select: false,
    nullable: true,
  })
  passwordHash!: string | null;
  @Column({
    name: 'display_name',
    type: 'varchar',
    length: 120,
    nullable: true,
  })
  displayName!: string | null;
  /** Foto de perfil vinda de um login social (https). */
  @Column({ name: 'avatar_url', type: 'varchar', length: 1000, nullable: true }) avatarUrl!: string | null;
  /** Foto enviada pelo próprio usuário (JPEG/PNG pequeno, até 64 KB), servida em /api/avatar/:id. */
  @Column({ name: 'avatar_data', type: 'bytea', nullable: true, select: false }) avatarData!: Buffer | null;
  @Column({ name: 'avatar_provider', type: 'varchar', length: 16, nullable: true }) avatarProvider!: string | null;
  @Column({ type: 'varchar', length: 10, default: 'user' }) role!: Role;
  @Column({ type: 'boolean', default: false }) disabled!: boolean;
  /** Planos (0.54.1): free | pro | trader. O pago vale até plan_until (Stripe, quando existir). */
  @Column({ type: 'varchar', length: 10, default: 'free' }) plan!: string;
  @Column({ name: 'plan_until', type: 'timestamptz', nullable: true }) planUntil!: Date | null;
  /** Teste grátis de 60 dias, sem cartão, uma vez por conta (o usuário ativa). */
  @Column({ name: 'trial_started_at', type: 'timestamptz', nullable: true }) trialStartedAt!: Date | null;
  @Column({ name: 'trial_ends_at', type: 'timestamptz', nullable: true }) trialEndsAt!: Date | null;
  /** Lotes extras de 10 robôs (Trader). */
  @Column({ name: 'bot_lots', type: 'int', default: 0 }) botLots!: number;
  /** Stripe: cliente, assinatura atual e situação (active, trialing, past_due, canceled…) */
  @Column({ name: 'stripe_customer_id', type: 'varchar', length: 64, nullable: true }) stripeCustomerId!: string | null;
  @Column({ name: 'stripe_subscription_id', type: 'varchar', length: 64, nullable: true }) stripeSubscriptionId!: string | null;
  @Column({ name: 'stripe_status', type: 'varchar', length: 24, nullable: true }) stripeStatus!: string | null;
  /** MCP (agentes de IA): só o hash do token pessoal; o token aparece uma vez, ao ser criado */
  @Column({ name: 'mcp_token_hash', type: 'varchar', length: 64, nullable: true, select: false }) mcpTokenHash!: string | null;
  /** idioma do app (pt, en, es…): Telegram, push e comunidade */
  @Column({ type: 'varchar', length: 8, nullable: true }) lang!: string | null;
  @Column({ name: 'mcp_token_at', type: 'timestamptz', nullable: true }) mcpTokenAt!: Date | null;
  @Column({ name: 'last_login_at', type: 'timestamptz', nullable: true })
  lastLoginAt!: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
