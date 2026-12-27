import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { User } from './user.entity';

export type AlertKind = 'price' | 'multirsi' | 'pine';

/** Alerta avaliado no servidor (vem do app: PUT /alerts). `cid` = id do alerta no app (sincronização idempotente). */
@Entity('alert_rules')
@Unique(['userId', 'cid'])
export class AlertRule {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'user_id', type: 'uuid' }) userId!: string;
  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user?: User;
  @Column({ type: 'varchar', length: 64 }) cid!: string;
  @Column({ type: 'varchar', length: 16 }) kind!: AlertKind;
  @Column({ type: 'boolean', default: true }) active!: boolean;
  /** price: {symbol, cond, price, once, note}; multirsi: parâmetros do indicador do app + chartTf */
  @Column({ type: 'jsonb' }) params!: Record<string, unknown>;
  /** estado da avaliação (travas, último valor) — sobrevive a reinícios do servidor */
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" }) state!: Record<
    string,
    unknown
  >;
  @Column({ name: 'last_fired_at', type: 'timestamptz', nullable: true })
  lastFiredAt!: Date | null;
  @Column({ type: 'varchar', length: 200, nullable: true }) problem!:
    string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** Histórico do que foi disparado (o app mostra no registro de alertas). */
@Entity('alert_events')
export class AlertEvent {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'user_id', type: 'uuid' }) userId!: string;
  @Column({ name: 'rule_id', type: 'uuid', nullable: true }) ruleId!:
    string | null;
  @Column({ type: 'varchar', length: 500 }) text!: string;
  /** canais que receberam: telegram, … */
  @Column({ type: 'varchar', length: 100, default: '' }) sent!: string;
  /** nome, ativo e tempo gráfico na hora do disparo: continuam no histórico depois que o alerta é excluído */
  @Column({ type: 'varchar', length: 120, nullable: true }) name!: string | null;
  @Column({ type: 'varchar', length: 64, nullable: true }) symbol!: string | null;
  @Column({ type: 'varchar', length: 16, nullable: true }) tf!: string | null;
  @Index()
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** Conversa do Telegram ligada à conta (pelo @TradingMiuBot). */
@Entity('telegram_links')
export class TelegramLink {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' }) userId!: string;
  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user?: User;
  @Index({ unique: true })
  @Column({ name: 'chat_id', type: 'varchar', length: 32 })
  chatId!: string;
  @Column({ type: 'varchar', length: 64, nullable: true }) username!:
    string | null;
  @Column({ name: 'first_name', type: 'varchar', length: 128, nullable: true })
  firstName!: string | null;
  @CreateDateColumn({ name: 'linked_at', type: 'timestamptz' }) linkedAt!: Date;
}

/** Aparelho que recebe push (Firebase Cloud Messaging). */
@Entity('push_devices')
export class PushDevice {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'user_id', type: 'uuid' }) userId!: string;
  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user?: User;
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 512 })
  token!: string;
  @Column({ type: 'varchar', length: 16, default: 'android' })
  platform!: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
  @UpdateDateColumn({ name: 'last_seen_at', type: 'timestamptz' })
  lastSeenAt!: Date;
}

/** inscrição de Web Push (navegador / PWA) que recebe os alertas na nuvem */
@Entity('web_push_subs')
export class WebPushSub {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'user_id', type: 'uuid' }) userId!: string;
  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user?: User;
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 1024 })
  endpoint!: string;
  @Column({ type: 'varchar', length: 128 }) p256dh!: string;
  @Column({ type: 'varchar', length: 64 }) auth!: string;
  @Column({ type: 'varchar', length: 120, nullable: true }) label!:
    string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
  @UpdateDateColumn({ name: 'last_seen_at', type: 'timestamptz' })
  lastSeenAt!: Date;
}
