import { Controller, Get, Param } from '@nestjs/common';
import { BalanceService } from './balance.service';

@Controller('balances')
export class BalanceController {
  constructor(private readonly balanceService: BalanceService) {}

  @Get(':employeeId')
  getByEmployee(@Param('employeeId') employeeId: string) {
    return this.balanceService.getByEmployee(employeeId);
  }
}
