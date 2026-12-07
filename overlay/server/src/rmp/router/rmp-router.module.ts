// RMP (P7): the routing proxy module; patch 0029 adds it to app.module.ts.
import { Module } from '@nestjs/common';
import { RateLimitModule } from '../../nest/common/rate-limit.module';
import { RmpRouterController } from './rmp-router.controller';
import { RmpRouterService } from './rmp-router.service';

@Module({ imports: [RateLimitModule], controllers: [RmpRouterController], providers: [RmpRouterService] })
export class RmpRouterModule {}
