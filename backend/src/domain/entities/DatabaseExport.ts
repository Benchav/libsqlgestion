import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

export type DatabaseExportStatus =
  | 'queued'
  | 'preparing'
  | 'uploading'
  | 'converting'
  | 'validating'
  | 'ready'
  | 'failed'
  | 'expired';

export type DatabaseExportFormat = 'postgresql' | 'sqlite';

export type DatabaseExportWarning = {
  code: string;
  message: string;
  object?: string;
};

@Entity('database_exports')
export class DatabaseExport {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column()
  databaseId!: string;

  @Column()
  projectId!: string;

  @Index()
  @Column()
  status!: DatabaseExportStatus;

  @Column()
  format!: DatabaseExportFormat;

  @Column({ nullable: true })
  workerJobId?: string;

  @Column({ type: 'integer', default: 0 })
  sourceBytes!: number;

  @Column({ nullable: true })
  sourceSha256?: string;

  @Column({ type: 'integer', default: 0 })
  sqlBytes!: number;

  @Column({ type: 'integer', default: 0 })
  dumpBytes!: number;

  @Column({ nullable: true })
  filePath?: string;

  @Column({ nullable: true })
  fileName?: string;

  @Column({ nullable: true })
  errorMessage?: string;

  @Column({ type: 'simple-json', nullable: true })
  warnings?: DatabaseExportWarning[];

  @Column({ type: 'simple-json', nullable: true })
  metadata?: Record<string, unknown>;

  @Column({ type: 'datetime' })
  expiresAt!: Date;

  @Column({ type: 'datetime', nullable: true })
  finishedAt?: Date | null;

  @Column({ nullable: true })
  createdBy?: string;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
