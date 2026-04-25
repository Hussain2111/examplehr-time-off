import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, OneToMany } from 'typeorm';
import { LeaveBalance } from '../../leave-balances/entities/leave-balance.entity';
import { TimeOffRequest } from '../../requests/entities/time-off-request.entity';

@Entity('employees')
export class Employee {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ unique: true })
  employee_code: string;

  @Column()
  full_name: string;

  @Column({ unique: true })
  email: string;

  @CreateDateColumn()
  created_at: Date;

  @OneToMany(() => LeaveBalance, (balance) => balance.employee)
  leave_balances: LeaveBalance[];

  @OneToMany(() => TimeOffRequest, (request) => request.employee)
  requests: TimeOffRequest[];
}
