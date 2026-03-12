import {
  Controller,
  Post,
  Get,
  Body,
  Query,
  HttpCode,
  HttpStatus,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import { WalletService } from './wallet.service';
import { TransactionResponse } from '../common/types';
import { TopupDto } from './dto/topup.dto';
import { ChargeDto } from './dto/charge.dto';
import { BalanceQueryDto } from './dto/balance-query.dto';

@Controller()
export class WalletController {
  constructor(private readonly walletService: WalletService) {}

  @Post('topup')
  async topup(
    @Body() dto: TopupDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TransactionResponse> {
    const result = await this.walletService.topup(
      dto.userId,
      dto.amount,
      dto.currency,
      dto.idempotencyKey,
    );

    res.status(result.idempotentReplay ? HttpStatus.OK : HttpStatus.CREATED);
    return result;
  }

  @Post('charge')
  async charge(
    @Body() dto: ChargeDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TransactionResponse> {
    const result = await this.walletService.charge(
      dto.userId,
      dto.amount,
      dto.currency,
      dto.idempotencyKey,
      dto.reason,
    );

    res.status(result.idempotentReplay ? HttpStatus.OK : HttpStatus.CREATED);
    return result;
  }

  @Get('balance')
  @HttpCode(HttpStatus.OK)
  async getBalance(@Query() query: BalanceQueryDto) {
    return this.walletService.getBalance(
      query.userId,
      query.currency,
      query.limit,
    );
  }

  @Get('health')
  @HttpCode(HttpStatus.OK)
  health() {
    return { status: 'ok' };
  }
}
