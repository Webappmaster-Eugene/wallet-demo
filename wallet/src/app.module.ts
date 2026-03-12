import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { DatabaseModule } from './database/database.module';
import { WalletModule } from './wallet/wallet.module';
import { THROTTLE_TTL_SECONDS, THROTTLE_LIMIT } from './common/constants';

@Module({
  imports: [
    ThrottlerModule.forRoot([
      {
        ttl: THROTTLE_TTL_SECONDS * 1000, // ms
        limit: THROTTLE_LIMIT,
      },
    ]),
    DatabaseModule,
    WalletModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
