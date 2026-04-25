import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Employee } from './employees/entities/employee.entity';
import { LeaveBalance } from './leave-balances/entities/leave-balance.entity';
import { BalanceSyncLog } from './leave-balances/entities/balance-sync-log.entity';
import { TimeOffRequest } from './requests/entities/time-off-request.entity';
import { BalanceModule } from './leave-balances/balance.module';
import { RequestModule } from './requests/request.module';
import { SyncModule } from './sync/sync.module';
import { HcmModule } from './hcm/hcm.module';
import * as path from 'path';
import * as fs from 'fs';

const dbDir = path.resolve(process.env.DB_PATH ? path.dirname(process.env.DB_PATH) : './data');
if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'better-sqlite3',
      database: process.env.DB_PATH || './data/timeoff.sqlite',
      entities: [Employee, LeaveBalance, BalanceSyncLog, TimeOffRequest],
      synchronize: true,
      logging: false,
    }),
    BalanceModule,
    RequestModule,
    SyncModule,
    HcmModule,
  ],
})
export class AppModule {}
