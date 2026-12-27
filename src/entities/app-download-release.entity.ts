import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { User } from './user.entity';

export type DownloadPlatform = 'android' | 'windows' | 'macos' | 'windows_zip' | 'linux' | 'linux_deb';

@Entity('app_download_release')
export class AppDownloadRelease {
  @PrimaryColumn({ type: 'varchar', length: 16 }) platform!: DownloadPlatform;
  @Column({ type: 'varchar', length: 32 }) version!: string;
  @Column({ type: 'text', default: '' }) notes!: string;
  @Column({ name: 'file_name', type: 'varchar', length: 255, nullable: true }) fileName!: string | null;
  @Column({ type: 'char', length: 64, nullable: true }) sha256!: string | null;
  @Column({ name: 'file_size', type: 'bigint', nullable: true }) fileSize!: string | null;
  @Column({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'updated_by' })
  updatedBy!: User | null;
}