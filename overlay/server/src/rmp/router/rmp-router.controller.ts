// RMP (P7): /api/rmp/osrm/route/v1/<profile>/<coords> and /api/rmp/osrm/status, for a signed-in user. The planner's
// RouteCalculator points its OSRM base here when the server advertises the router (app-config rmp_router).
import { Controller, Get, Param, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { JwtAuthGuard } from '../../nest/auth-core/jwt-auth.guard';
import { RmpRouterService, type RmpRouteAnswer } from './rmp-router.service';

function send(res: Response, a: RmpRouteAnswer): void {
  if (a.retryAfter) res.setHeader('Retry-After', String(a.retryAfter));
  res.setHeader('Cache-Control', 'no-store');
  if (a.cached) res.setHeader('X-RMP-Cache', 'hit');
  res.status(a.status).json(a.body);
}

@Controller('api/rmp/osrm')
@UseGuards(JwtAuthGuard)
export class RmpRouterController {
  constructor(private readonly router: RmpRouterService) {}

  @Get('status')
  async status(@Res() res: Response): Promise<void> {
    send(res, await this.router.status());
  }

  @Get('route/v1/:profile/:coords')
  async route(@Req() req: Request, @Param('profile') profile: string, @Param('coords') coords: string, @Query() query: Record<string, unknown>, @Res() res: Response): Promise<void> {
    const user = (req as Request & { user?: { id?: number } }).user;
    send(res, await this.router.route(Number(user?.id ?? 0), profile, coords, query));
  }
}
