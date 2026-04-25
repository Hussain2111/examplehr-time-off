import {
  Entity, PrimaryGeneratedColumn, Column,
  ManyToOne, JoinColumn, CreateDateColumn, UpdateDateColumn,
} from 'typeorm';
import { Employee } from '../../employees/entities/employee.entity';
import { LeaveBalance } from '../../leave-balances/entities/leave-balance.entity';

export enum RequestStatus {
  PENDING  = 'pending',
  APPROVED = 'approved',
  DENIED   = 'denied',
  FAILED   = 'failed',
}

@Entity('time_off_requests')
export class TimeOffRequest {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  employee_id: string;

  @Column()
  balance_id: string;

  @Column()
  start_date: string;

  @Column()
  end_date: string;

  @Column('float')
  days_requested: number;

  @Column({ default: RequestStatus.PENDING })
  status: string;

  @Column({ nullable: true })
  hcm_reference_id: string;

  @Column({ nullable: true })
  rejection_reason: string;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;

  @ManyToOne(() => Employee, (employee) => employee.requests)
  @JoinColumn({ name: 'employee_id' })
  employee: Employee;

  @ManyToOne(() => LeaveBalance, (balance) => balance.requests)
  @JoinColumn({ name: 'balance_id' })
  balance: LeaveBalance;
}
