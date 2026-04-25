import { Entity, PrimaryGeneratedColumn, Column, ManyToOne, JoinColumn, CreateDateColumn } from 'typeorm';
import { LeaveBalance } from './leave-balance.entity';

export enum SyncType {
  BATCH_SYNC       = 'batch_sync',
  REQUEST_APPROVED = 'request_approved',
  MANUAL_CORRECTION = 'manual_correction',
  SCHEDULED_SYNC   = 'scheduled_sync',
}

@Entity('balance_sync_logs')
export class BalanceSyncLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  balance_id: string;

  @Column()
  sync_type: string;

  @Column('float')
  previous_days: number;

  @Column('float')
  new_days: number;

  @Column({ nullable: true })
  triggered_by: string;

  @CreateDateColumn()
  synced_at: Date;

  @ManyToOne(() => LeaveBalance, (balance) => balance.sync_logs)
  @JoinColumn({ name: 'balance_id' })
  balance: LeaveBalance;
}
