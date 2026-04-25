import { IsString, IsNotEmpty } from 'class-validator';

export class DenyRequestDto {
  @IsString()
  @IsNotEmpty()
  rejectionReason: string;
}
