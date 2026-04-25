import {
  Entity, PrimaryGeneratedColumn, Column,
  ManyToOne, OneToMany, JoinColumn, UpdateDateColumn, Index,
} from 'typeorm';
import { Employee } from '../../employees/entities/employee.entity';
import { TimeOffRequest } from '../../requests/entities/time-off-request.entity';
import { BalanceSyncLog } from './balance-sync-log.entity';

@Entity('leave_balances')
@Index(['employee_id', 'location_id'], { unique: true })
export class LeaveBalance {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  employee_id: string;

  @Column()
  location_id: string;

  @Column('float', { default: 0 })
  available_days: number;

  @Column('float', { default: 0 })
  used_days: number;

  @Column({ nullable: true })
  last_synced_at: Date;

  @UpdateDateColumn()
  updated_at: Date;

  @ManyToOne(() => Employee, (employee) => employee.leave_balances)
  @JoinColumn({ name: 'employee_id' })
  employee: Employee;

  @OneToMany(() => TimeOffRequest, (request) => request.balance)
  requests: TimeOffRequest[];

  @OneToMany(() => BalanceSyncLog, (log) => log.balance)
  sync_logs: BalanceSyncLog[];
}
