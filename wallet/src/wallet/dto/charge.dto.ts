import { IsString, IsNotEmpty, IsNumber, IsPositive, Max, MaxLength, IsUUID, Matches } from 'class-validator';
import { MAX_AMOUNT_DECIMAL_PLACES, MAX_TRANSACTION_AMOUNT } from '../../common/constants';

export class ChargeDto {
  @IsUUID()
  userId!: string;

  @IsNumber({ maxDecimalPlaces: MAX_AMOUNT_DECIMAL_PLACES })
  @IsPositive()
  @Max(MAX_TRANSACTION_AMOUNT)
  amount!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(10)
  @Matches(/^[A-Za-z]{3,10}$/, { message: 'currency must contain only letters (3-10 chars)' })
  currency!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  idempotencyKey!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  @Matches(/^[^\r\n]*$/, { message: 'reason must not contain line breaks' })
  reason!: string;
}
