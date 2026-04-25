import { Controller, Post, Get, Patch, Param, Body } from '@nestjs/common';
import { RequestService } from './request.service';
import { CreateRequestDto } from './dto/create-request.dto';
import { DenyRequestDto } from './dto/deny-request.dto';

@Controller('requests')
export class RequestController {
  constructor(private readonly requestService: RequestService) {}

  @Post()
  create(@Body() dto: CreateRequestDto) {
    return this.requestService.create(dto);
  }

  @Get('employee/:employeeId')
  findByEmployee(@Param('employeeId') employeeId: string) {
    return this.requestService.findByEmployee(employeeId);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.requestService.findById(id);
  }

  @Patch(':id/approve')
  approve(@Param('id') id: string) {
    return this.requestService.approve(id);
  }

  @Patch(':id/deny')
  deny(@Param('id') id: string, @Body() dto: DenyRequestDto) {
    return this.requestService.deny(id, dto);
  }
}
