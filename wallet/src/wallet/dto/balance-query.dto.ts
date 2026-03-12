import { IsString, IsOptional, IsInt, Min, Max, MaxLength, IsUUID } from 'class-validator';
import { Type } from 'class-transformer';
import { MAX_TRANSACTIONS_LIMIT } from '../../common/constants';

export class BalanceQueryDto {
  @IsUUID()
  userId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  currency?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_TRANSACTIONS_LIMIT)
  limit: number = 0;
}
