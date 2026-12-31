/**
 * Unit tests for the DI-native CollabService — COLLAB-SVC-001 to COLLAB-SVC-038
 * (001–030 moved 1:1 from the legacy tests/unit/services/collabService.test.ts;
 * 031–033 (collab.bridge delegation) died with the bridge; 034–038 pin the post-migration
 * hardening: transactional writes, trip-scoped getFormattedNoteById, the
 * integer vote guard and malformed-URL absorption). Covers votePoll edge
 * cases, listMessages pagination, deleteMessage ownership, updateNote partial
 * fields, linkPreview, avatarUrl, createMessage reply validation. Uses a real
 * in-memory SQLite DB so SQL logic is exercised faithfully.
 */
import { db as testDb } from '../../../src/db/database';
import { CollabMessageReactions } from '../../../src/db/entities/CollabMessageReactions.entity';
import { CollabMessages } from '../../../src/db/entities/CollabMessages.entity';
import { CollabNotes } from '../../../src/db/entities/CollabNotes.entity';
import { CollabPollVotes } from '../../../src/db/entities/CollabPollVotes.entity';
import { CollabPolls } from '../../../src/db/entities/CollabPolls.entity';
import { TripFiles } from '../../../src/db/entities/TripFiles.entity';
import type { CollabLinksRepository } from '../../../src/db/repositories/CollabLinks.repository';
import type { CollabMessageReactionsRepository } from '../../../src/db/repositories/CollabMessageReactions.repository';
import type { CollabMessagesRepository } from '../../../src/db/repositories/CollabMessages.repository';
import type { CollabNotesRepository } from '../../../src/db/repositories/CollabNotes.repository';
import type { CollabPollVotesRepository } from '../../../src/db/repositories/CollabPollVotes.repository';
import type { CollabPollsRepository } from '../../../src/db/repositories/CollabPolls.repository';
import { dbNow } from '../../../src/db/types/db-timestamp.type';
import { CollabService } from '../../../src/nest/collab/collab.service';
import { avatarUrl } from '../../../src/nest/common/avatarUrl';
import { RateLimitService } from '../../../src/nest/common/rate-limit.service';
import type { TripWriter } from '../../../src/nest/common/trip-writer';
import type { NotificationsService } from '../../../src/nest/notifications/notifications.service';
import { PermissionsService } from '../../../src/nest/permissions/permissions.service';
import { RealtimeService } from '../../../src/nest/realtime/realtime.service';
import type { StorageReleaseService } from '../../../src/nest/storage/storage-release.service';
import {
  createTestCollabNotesRepo,
  createTestCollabMessageReactionsRepo,
  createTestCollabPollsRepo,
  createTestCollabPollVotesRepo,
  createTestCollabLinksRepo,
  createTestCollabMessagesRepo,
} from '../../helpers/collab-repos';
import { createUser, createTrip } from '../../helpers/factories';
import { countRows, findRow, findRows, insertRow, updateRows } from '../../helpers/factories/rows';
import { FakeRealtimeService } from '../../helpers/fake-realtime';
import { notificationsStub } from '../../helpers/notifications';
import { releaseNothing } from '../../helpers/storage-release';
import { resetTestDb } from '../../helpers/test-db';
import type { TestOrm } from '../../helpers/test-orm';
import {
  createTestUnitOfWork,
  createTestAppSettingsRepo,
  createTestTripsRepo,
  sharedTestOrm,
} from '../../helpers/test-uow';

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';

// ── DB setup ─────────────────────────────────────────────────────────────────

vi.mock('../../../src/db/database', async () => {
  const { createSnapshotTestDb } = await import('../../helpers/db-mock');
  const db = createSnapshotTestDb();
  const mock = {
    db,
    closeDb: () => {},
    reinitialize: () => {},
    getPlaceWithTags: () => null,
  };
  return mock;
});

// Stub checkSsrf so linkPreview tests can control SSRF behaviour. Typed from the real
// checkSsrf rather than from the default implementation below, so the stubbed results
// stay full SsrfResult objects instead of whatever shape the first fixture happened to have.
const { mockCheckSsrf, mockCreatePinnedDispatcher } = vi.hoisted(() => ({
  mockCheckSsrf: vi.fn<typeof import('../../../src/utils/ssrfGuard').checkSsrf>(async () => ({
    allowed: true,
    isPrivate: false,
    resolvedIp: '93.184.216.34',
  })),
  mockCreatePinnedDispatcher: vi.fn(() => ({})),
}));
vi.mock('../../../src/utils/ssrfGuard', () => {
  class SsrfBlockedError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'SsrfBlockedError';
    }
  }
  return {
    checkSsrf: mockCheckSsrf,
    createOutboundDispatcher: mockCreatePinnedDispatcher,
    SsrfBlockedError,
    // The notification transports go through safeFetchFollow now, so the fake
    // has to guard and then hand over to the stubbed fetch the way it does.
    safeFetchFollow: vi.fn(async (url: string, init?: RequestInit) => {
      const verdict = await mockCheckSsrf(url);
      if (!verdict.allowed) {
        throw new SsrfBlockedError((verdict as { error?: string }).error ?? 'Request blocked by SSRF guard');
      }
      return fetch(url, init);
    }),
  };
});

/** Where note and chat attachments go once their rows are gone; the release has its own suites. */
const collabRelease = releaseNothing();
const rateLimit = new RateLimitService();
let svc: CollabService;
// Named bindings (not only inside `svc`), the `files.service.test.ts`
// `tripFilesRepo`/`fileLinksRepo` shape: the repository-level parity tests
// below call these directly, and a rollback test can spy on them directly.
let notesRepo: CollabNotesRepository;
let messageReactionsRepo: CollabMessageReactionsRepository;
let pollsRepo: CollabPollsRepository;
let pollVotesRepo: CollabPollVotesRepository;
let linksRepo: CollabLinksRepository;
let messagesRepo: CollabMessagesRepository;

async function buildCollabService(
  release: StorageReleaseService = collabRelease,
  rl = rateLimit,
  notifications = notificationsStub(),
  realtime: RealtimeService = new RealtimeService(),
): Promise<CollabService> {
  // Plan 4 Task 2/4 — CollabService's own DatabaseService param is gone:
  // canAccessTrip now reads through the TripsRepository passed at the end.
  return new CollabService(
    new PermissionsService(await createTestAppSettingsRepo(testDb), await createTestUnitOfWork(testDb)),
    realtime,
    notifications,
    release,
    rl,
    await createTestUnitOfWork(testDb),
    await createTestCollabMessageReactionsRepo(testDb),
    await createTestCollabNotesRepo(testDb),
    await createTestCollabPollsRepo(testDb),
    await createTestCollabPollVotesRepo(testDb),
    await createTestCollabLinksRepo(testDb),
    await createTestCollabMessagesRepo(testDb),
    await createTestTripsRepo(testDb),
  );
}

let orm: TestOrm;

/** A note attachment row, straight in, as another domain's upload would leave it. */
function attachToNote(tripId: number, noteId: number, filename: string, originalName: string): Promise<number> {
  return insertRow(orm, TripFiles, { trip: tripId, note: noteId, filename, original_name: originalName });
}

beforeAll(async () => {
  orm = await sharedTestOrm(testDb);
  svc = await buildCollabService();
  notesRepo = await createTestCollabNotesRepo(testDb);
  messageReactionsRepo = await createTestCollabMessageReactionsRepo(testDb);
  pollsRepo = await createTestCollabPollsRepo(testDb);
  pollVotesRepo = await createTestCollabPollVotesRepo(testDb);
  linksRepo = await createTestCollabLinksRepo(testDb);
  messagesRepo = await createTestCollabMessagesRepo(testDb);
});

/** A CollabService with its own preview cache and budget, for the tests that fill either. */
const freshSvc = async () => buildCollabService(collabRelease, new RateLimitService());

beforeEach(() => {
  resetTestDb(testDb);
  mockCheckSsrf.mockResolvedValue({ allowed: true, isPrivate: false, resolvedIp: '93.184.216.34' });
});

afterAll(() => {
  testDb.close();
});

afterEach(() => {
  vi.unstubAllGlobals();
  mockCheckSsrf.mockReset();
  mockCheckSsrf.mockResolvedValue({ allowed: true, isPrivate: false, resolvedIp: '93.184.216.34' });
});

// ── Helpers ───────────────────────────────────────────────────────────────────

function setup() {
  const { user: user1 } = createUser(testDb);
  const { user: user2 } = createUser(testDb);
  const trip = createTrip(testDb, user1.id);
  return { user1, user2, trip };
}

// ── avatarUrl ─────────────────────────────────────────────────────────────────


// ── RMP 0042 + 0047: guarded Crew Book saves (Panel v1 R6 Astra 2) ────────────
import { createHash } from 'node:crypto'
import { RmpNoteConflict } from '../../../src/nest/collab/collab.service'
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')

describe('RMP guarded note save', () => {
  const C0 = 'Tank (L): 60\nStage MPG: 9\nStage L/100km: 28'
  it('a stale save from the same base is refused and the winner survives, in either order', async () => {
    const { user1, trip } = setup()
    const note = await svc.createNote(trip.id, user1.id, { title: 'Car', content: C0, website: 'https://example.com' })
    const base = sha(C0)
    await svc.updateNote(trip.id, note.id, { content: 'Tank (L): 52\nStage MPG: 9', rmpIfContentSha: base })
    await expect(svc.updateNote(trip.id, note.id, { content: C0 + '\nstale', rmpIfContentSha: base })).rejects.toBeInstanceOf(RmpNoteConflict)
    const row = await findRow(orm, CollabNotes, { id: note.id })
    expect(row?.content).toBe('Tank (L): 52\nStage MPG: 9')
    expect(row?.title).toBe('Car'); expect(row?.website).toBe('https://example.com'); expect(row?.user_id).toBe(user1.id)
  })
  it('two saves that both passed the hash check cannot both land: the row-content condition refuses the second', async () => {
    const { user1, trip } = setup()
    const note = await svc.createNote(trip.id, user1.id, { title: 'Car', content: C0 })
    const write = { title: 'Car', content: 'first', category: null, color: null, pinned: 0, website: null }
    expect(await notesRepo.rmpUpdateIfContent(note.id, C0, write)).toBe(1)
    expect(await notesRepo.rmpUpdateIfContent(note.id, C0, { ...write, content: 'second' })).toBe(0)
    expect((await findRow(orm, CollabNotes, { id: note.id }))?.content).toBe('first')
  })
  it('matches NULL content exactly and treats a byte difference as a change', async () => {
    const { user1, trip } = setup()
    const note = await svc.createNote(trip.id, user1.id, { title: 'Fuel' })
    const write = { title: 'Fuel', content: 'x', category: null, color: null, pinned: 0, website: null }
    const before = (await findRow(orm, CollabNotes, { id: note.id }))?.content ?? null
    expect(await notesRepo.rmpUpdateIfContent(note.id, before === null ? '' : before + ' ', write)).toBe(0) // '' is not NULL; a trailing space is a change
    expect(await notesRepo.rmpUpdateIfContent(note.id, before, write)).toBe(1)
  })
  it('an unguarded save behaves as before (last writer wins)', async () => {
    const { user1, trip } = setup()
    const note = await svc.createNote(trip.id, user1.id, { title: 'Pit list', content: 'a' })
    await svc.updateNote(trip.id, note.id, { content: 'b' })
    await svc.updateNote(trip.id, note.id, { content: 'c' })
    expect((await findRow(orm, CollabNotes, { id: note.id }))?.content).toBe('c')
  })
})

import { HttpException } from '@nestjs/common'
import { collabNoteUpdateRequestSchema } from '@trek/shared'
import { CollabController } from '../../../src/nest/collab/collab.controller'
import { RuntimeEnvService } from '../../../src/nest/app-config/runtime-env.service'
import type { AddonsService } from '../../../src/nest/addons/addons.service'
import type { StorageService } from '../../../src/nest/storage/storage.service'

describe('RMP guarded note save, concurrent and through the handler', () => {
  const C0 = 'Tank (L): 60\nStage MPG: 9\nStage L/100km: 28'
  it('two concurrent guarded saves from the same base: exactly one lands, the other is refused', async () => {
    const { user1, trip } = setup()
    for (let round = 0; round < 10; round++) {
      const note = await svc.createNote(trip.id, user1.id, { title: 'Car', content: C0 })
      const base = sha(C0)
      const results = await Promise.allSettled([
        svc.updateNote(trip.id, note.id, { content: 'A ' + round, rmpIfContentSha: base }),
        svc.updateNote(trip.id, note.id, { content: 'B ' + round, rmpIfContentSha: base }),
      ])
      const won = results.filter(r => r.status === 'fulfilled')
      const lost = results.filter(r => r.status === 'rejected') as PromiseRejectedResult[]
      expect(won.length).toBe(1); expect(lost.length).toBe(1)
      expect(lost[0].reason).toBeInstanceOf(RmpNoteConflict)
      const winner = results[0].status === 'fulfilled' ? 'A ' + round : 'B ' + round
      expect((await findRow(orm, CollabNotes, { id: note.id }))?.content).toBe(winner)
    }
  })
  it('the handler answers a stale save with 409 and keeps the winner; a malformed guard is refused, not unguarded', async () => {
    const { user1, trip } = setup()
    const note = await svc.createNote(trip.id, user1.id, { title: 'Car', content: C0 })
    const ctl = new CollabController(svc, {} as StorageService, new RuntimeEnvService(), { isEnabledForTrip: async () => true } as unknown as AddonsService)
    const body = (o: object) => collabNoteUpdateRequestSchema.parse(o) as never
    await ctl.updateNote(user1 as never, String(trip.id), String(note.id), body({ content: 'winner' }), undefined, sha(C0))
    const stale = await ctl.updateNote(user1 as never, String(trip.id), String(note.id), body({ content: 'stale' }), undefined, sha(C0)).catch(e => e)
    expect(stale).toBeInstanceOf(HttpException); expect((stale as HttpException).getStatus()).toBe(409)
    const bad = await ctl.updateNote(user1 as never, String(trip.id), String(note.id), body({ content: 'bad' }), undefined, 'not-a-hash').catch(e => e)
    expect((bad as HttpException).getStatus?.()).toBe(409)
    expect((await findRow(orm, CollabNotes, { id: note.id }))?.content).toBe('winner')
    // Unguarded (no header) keeps upstream behaviour.
    await ctl.updateNote(user1 as never, String(trip.id), String(note.id), body({ content: 'plain' }), undefined, undefined)
    expect((await findRow(orm, CollabNotes, { id: note.id }))?.content).toBe('plain')
  })
})

describe('RMP guarded note save on title and content (Panel 2 R1 Astra 2)', () => {
  const note = (title: string, content: string) => sha(`${title}\u0000${content}`)
  it('a stale save made before a rename is refused, so it cannot restore the old title', async () => {
    const { user1, trip } = setup()
    const n = await svc.createNote(trip.id, user1.id, { title: 'Fuel', content: 'Fuel: Service A' })
    const base = note('Fuel', 'Fuel: Service A')
    await svc.updateNote(trip.id, n.id, { title: 'Superseded schedule', rmpIfNoteSha: base }) // desktop retires the schedule
    await expect(svc.updateNote(trip.id, n.id, { title: 'Fuel', content: 'Fuel: Service A\n# comment', rmpIfNoteSha: base })).rejects.toBeInstanceOf(RmpNoteConflict)
    const row = await findRow(orm, CollabNotes, { id: n.id })
    expect(row?.title).toBe('Superseded schedule'); expect(row?.content).toBe('Fuel: Service A')
  })
  it('the conditional write also pins the title it checked', async () => {
    const { user1, trip } = setup()
    const n = await svc.createNote(trip.id, user1.id, { title: 'Car', content: 'x' })
    const write = { title: 'Car', content: 'y', category: null, color: null, pinned: 0, website: null }
    expect(await notesRepo.rmpUpdateIfContent(n.id, 'x', write, 'Car #1')).toBe(0)
    expect(await notesRepo.rmpUpdateIfContent(n.id, 'x', write, 'Car')).toBe(1)
  })
  it('through the handler: the note guard header refuses a stale title, a malformed one fails closed, the old content header still works', async () => {
    const { user1, trip } = setup()
    const n = await svc.createNote(trip.id, user1.id, { title: 'Car', content: 'Tank (L): 60' })
    const ctl = new CollabController(svc, {} as StorageService, new RuntimeEnvService(), { isEnabledForTrip: async () => true } as unknown as AddonsService)
    const body = (o: object) => collabNoteUpdateRequestSchema.parse(o) as never
    const put = (o: object, contentSha?: string, noteSha?: string) => ctl.updateNote(user1 as never, String(trip.id), String(n.id), body(o), undefined, contentSha, noteSha)
    await put({ title: 'Car #262' }, undefined, note('Car', 'Tank (L): 60'))
    const stale = await put({ title: 'Car', content: 'Tank (L): 61' }, undefined, note('Car', 'Tank (L): 60')).catch(e => e)
    expect((stale as HttpException).getStatus?.()).toBe(409)
    expect((await put({ content: 'z' }, undefined, 'nope').catch(e => e) as HttpException).getStatus?.()).toBe(409)
    await put({ content: 'Tank (L): 52' }, sha('Tank (L): 60')) // a client from before 0047's title guard
    const row = await findRow(orm, CollabNotes, { id: n.id })
    expect(row?.title).toBe('Car #262'); expect(row?.content).toBe('Tank (L): 52')
    // That older client may not change the title: it can't know the title it saw is still current (Panel 2 R2 Opus F1).
    const rename = await put({ title: 'Car', content: 'Tank (L): 52' }, sha('Tank (L): 52')).catch(e => e)
    expect((rename as HttpException).getStatus?.()).toBe(409)
    expect((await findRow(orm, CollabNotes, { id: n.id }))?.title).toBe('Car #262')
  })
})
