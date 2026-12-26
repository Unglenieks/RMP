import { createZodDto } from 'nestjs-zod'
import { z } from 'zod'

// Wire shape of a saved trip road (POST /api/trips/:id/rmp-roads). readRoad()
// in roadModel.ts still does the full checks (ends near the stops, cuts, size).
const point = z.tuple([z.number().finite(), z.number().finite()])
export const rmpRoadSchema = z.object({
  source: z.enum(['local', 'public']),
  points: z.array(point).min(2).max(32),
  coordinates: z.array(point).min(2).max(6000),
  rmpChunkCuts: z.array(z.number().int().nonnegative()).max(64).optional(),
  snapped: z.array(z.object({ asked: point, at: point })).max(32).optional(),
  legs: z.array(z.object({ distance: z.number().finite(), duration: z.number().finite() })).max(31),
})
export class RmpRoadDto extends createZodDto(rmpRoadSchema) {}
