import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { User } from './user.entity';

export type Provider = 'google' | 'microsoft' | 'facebook' | 'apple' | 'github' | 'telegram' | 'x';

@Entity('user_identities')
@Unique(['provider', 'subject'])
export class UserIdentity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'user_id', type: 'uuid' }) userId!: string;
  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user?: User;
  @Column({ type: 'varchar', length: 16 }) provider!: Provider;
  @Column({ type: 'varchar', length: 255 }) subject!: string;
  @Column({ type: 'citext', nullable: true }) email!: string | null;
  @Column({ type: 'varchar', length: 255, nullable: true }) username!:
    string | null;
  @Column({ name: 'last_login_at', type: 'timestamptz', nullable: true })
  lastLoginAt!: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
