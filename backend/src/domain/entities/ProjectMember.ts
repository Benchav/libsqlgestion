import { Entity, PrimaryGeneratedColumn, Column, ManyToOne, CreateDateColumn, UpdateDateColumn, Unique } from 'typeorm';
import { Project } from './Project';
import { User } from './User';

@Entity('project_members')
@Unique(['project', 'user'])
export class ProjectMember {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Project, { onDelete: 'CASCADE' })
  project!: Project;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  user!: User;

  /**
   * Project-scoped access for non-owner members. `editor` is the default so
   * rows that existed before project sharing was introduced preserve access.
   * The owner is always resolved from `Project.owner`, never from this column.
   */
  @Column({ default: 'editor' })
  accessLevel!: 'viewer' | 'editor';

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
