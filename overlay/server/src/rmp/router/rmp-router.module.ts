// RMP (P7): the routing proxy module; patch 0029 adds it to app.module.ts.
import { Module } from '@nestjs/common';
import { RateLimitModule } from '../../nest/common/rate-limit.module';
import { RmpRouterController } from './rmp-router.controller';
import { RMP_ROUTER_ENV, RMP_ROUTER_FETCH, RmpRouterService, type Fetcher } from './rmp-router.service';

const liveFetch: Fetcher = (url, init) => fetch(url, init);

@Module({
  imports: [RateLimitModule],
  controllers: [RmpRouterController],
  providers: [
    RmpRouterService,
    { provide: RMP_ROUTER_FETCH, useValue: liveFetch },
    { provide: RMP_ROUTER_ENV, useValue: process.env },
  ],
})
export class RmpRouterModule {}
