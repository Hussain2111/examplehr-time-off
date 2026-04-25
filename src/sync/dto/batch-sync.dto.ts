import { IsArray, IsNotEmpty, IsNumber, IsString, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

export class BatchSyncItemDto {
  @IsString()
  @IsNotEmpty()
  employeeId: string;

  @IsString()
  @IsNotEmpty()
  locationId: string;

  @IsNumber()
  availableDays: number;

  @IsNumber()
  usedDays: number;

  @IsString()
  @IsNotEmpty()
  syncType: string;

  @IsString()
  @IsNotEmpty()
  triggeredBy: string;
}

export class BatchSyncDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BatchSyncItemDto)
  records: BatchSyncItemDto[];
}
