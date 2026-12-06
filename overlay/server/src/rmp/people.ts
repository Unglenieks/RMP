// RMP: names of a trip's people for the signed-out surfaces (share page, calendar feed) and whether the owner shares
// them. People are shown only when the trip's share link has the Crew brief on (share_collab), the same switch that
// puts each row's people on the share page.
import type { EntityManager } from '@mikro-orm/core';
import { rmpPublicName } from '@trek/shared';

type Conn = { execute: (sql: string, params?: unknown[], method?: 'all' | 'get' | 'run') => Promise<unknown> };
const conn = (em: EntityManager): Conn => em.getConnection() as unknown as Conn;

/** user id → public name ("Tessa Lindqvist"), for the trip's owner and members, guests included. */
export async function rmpTripPeople(em: EntityManager, tripId: number): Promise<Map<number, string>> {
  const rows = (await conn(em).execute(
    `select u.id as id, coalesce(u.display_name, u.username) as name from users u
       where u.id in (select user_id from trip_members where trip_id = ?) or u.id = (select user_id from trips where id = ?)`,
    [tripId, tripId], 'all')) as { id: number; name: string }[];
  return new Map(rows.map((r) => [Number(r.id), rmpPublicName(r.name)] as [number, string]).filter(([, n]) => !!n));
}

/** Whether the trip's share link carries the Crew brief (people per row). */
export async function rmpBriefShared(em: EntityManager, tripId: number): Promise<boolean> {
  const rows = (await conn(em).execute('select share_collab from share_tokens where trip_id = ?', [tripId], 'all')) as { share_collab: number | null }[];
  return rows.some((r) => !!r.share_collab);
}

/** A note's people as names, from its stored JSON id list; members no longer on the trip are left out. */
export function rmpNoteNames(raw: string | null | undefined, people: Map<number, string>): string[] {
  let ids: unknown = [];
  try { ids = JSON.parse(raw || '[]'); } catch { ids = []; }
  return (Array.isArray(ids) ? ids : []).map((id) => people.get(Number(id))).filter((n): n is string => !!n);
}

/** A note's people as user ids, from its stored JSON list. */
export function rmpNoteIds(raw: string | null | undefined): number[] {
  let ids: unknown = [];
  try { ids = JSON.parse(raw || '[]'); } catch { ids = []; }
  return (Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
}
