import type { SessionData, SessionPeriod, ViewMode } from '../types';
import type { PlanWindowData } from './api';
import { todayYmd } from '../app/helpers';
import { readResource, removeResources, saveResource, type SavedResource } from './offlineStore';

export interface TimetableGroup { course_unit_id: string; group_number: string; course_name?: { pl?: string }; term_id: string; }
interface Term { id: string; start: string; end: string; groups: TimetableGroup[]; }
type Row = Record<string, string>;
type StoredWeek = SavedResource<Row[]> & { from?: string };
type Transport = <T>(path: string, payload?: Record<string, unknown>) => Promise<T>;
interface Snapshot { weeks: Record<string, StoredWeek>; groups: Record<string, SavedResource<Row[]>>; catalog?: SavedResource<Term[]>; completeTerms: string[]; fullSyncedAt?: number; }
const snapshots = new Map<string, Promise<Snapshot>>();
const inflight = new Map<string, Promise<unknown>>();
const fullSyncs = new Map<string, Promise<PlanWindowData>>();
const generations = new Map<string, number>();
const SIX_HOURS = 6 * 3_600_000;

export function isAlbumNumber(query: string) {
  return /^[0-9]{1,12}$/.test(query.trim());
}
const SEVEN_DAYS = 7 * 86_400_000;
export function shiftDay(day: string, count: number): string {
  const date = new Date(`${day}T12:00:00Z`); date.setUTCDate(date.getUTCDate() + count); return date.toISOString().slice(0, 10);
}
export function monday(day: string) { const date = new Date(`${day}T12:00:00Z`); return shiftDay(day, -((date.getUTCDay() + 6) % 7)); }
function viewRange(mode: ViewMode, day: string) {
  const date = new Date(`${day}T12:00:00Z`);
  const start = mode === 'week' ? monday(day) : mode === 'month' ? `${day.slice(0, 7)}-01` : day;
  const end = mode === 'week' ? shiftDay(start, 6) : mode === 'month'
    ? new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0, 12)).toISOString().slice(0, 10) : day;
  return { start, end };
}

function activeTerm(terms: Term[], today: string) {
  return terms.filter((term) => term.start <= today && today <= term.end)
    .sort((a, b) => b.start.localeCompare(a.start) || a.end.localeCompare(b.end))[0];
}

export function archiveBoundary(terms: Term[] = [], today = todayYmd()) {
  const [year, month] = today.split('-').map(Number);
  const fallback = month >= 10 ? `${year}-10-01` : month >= 3 ? `${year}-03-01` : `${year - 1}-10-01`;
  const current = activeTerm(terms, today);
  if (current) return current.start;
  const ended = terms.filter((term) => term.end < today).map((term) => term.end).sort().at(-1);
  return ended && ended >= fallback ? shiftDay(ended, 1) : fallback;
}

export function isTimetableViewArchived(window: PlanWindowData | null, mode: ViewMode, day: string) {
  return viewRange(mode, day).end < (window?.archiveBefore ?? archiveBoundary());
}

export function coversRange(window: PlanWindowData, mode: ViewMode, day: string, fresh = false) {
  const { start, end } = viewRange(mode, day);
  if (!fresh && window.completeRanges?.some((item) => item.start <= start && item.end >= end)) return true;
  for (let week = monday(start); week <= end; week = shiftDay(week, 7)) {
    if (!window.verifiedWeeks?.includes(week)) return false;
    const verifiedFrom = window.verifiedWeekStarts?.[week] ?? week;
    if (verifiedFrom > (week < start ? start : week)) return false;
    if (fresh && Date.now() - (window.verifiedWeekTimes?.[week] ?? 0) >= SIX_HOURS) return false;
  }
  return true;
}
export function timetableScope(session: SessionData, search: { category: string; query: string }) { return `${session.userId}:${session.activeStudyId || ''}:${search.query ? `${search.category}:${search.query}` : 'personal'}`; }
export async function clearTimetableAccount(account: string) {
  generations.set(account, (generations.get(account) ?? 0) + 1);
  for (const key of snapshots.keys()) if (key.startsWith(`${account}:`)) snapshots.delete(key);
  await removeResources(`timetable:${account}:`);
}
async function snapshot(scope: string): Promise<Snapshot> {
  if (!snapshots.has(scope)) snapshots.set(scope, readResource<Snapshot>(`timetable:${scope}`).then((entry) => entry?.data ?? { weeks: {}, groups: {}, completeTerms: [] }));
  while (snapshots.size > 32) snapshots.delete(snapshots.keys().next().value!);
  return snapshots.get(scope)!;
}

function windowFrom(state: Snapshot, session: SessionData, periods: SessionPeriod[], personal: boolean, empty = false): PlanWindowData | null {
  const weeks = Object.keys(state.weeks).sort();
  if (!empty && !weeks.length && !Object.keys(state.groups).length && !state.catalog) return null;
  const merged = new Map<string, Row>();
  const metadata = new Map<string, Row>();
  for (const entry of Object.values(state.groups)) for (const row of entry.data) {
    if (row.sourceId) metadata.set(row.sourceId, row);
    const week = monday(row.start.slice(0, 10));
    const saved = state.weeks[week];
    if (!saved || row.start.slice(0, 10) < (saved.from ?? week)) merged.set(row.sourceId || JSON.stringify(row), row);
  }
  for (const entry of Object.values(state.weeks)) for (const row of entry.data) {
    const group = metadata.get(row.sourceId);
    const enriched = group ? { ...row, worker: row.worker || group.worker, lessonForm: row.lessonForm || group.lessonForm, lessonFormShort: row.lessonFormShort || group.lessonFormShort } : row;
    merged.set(row.sourceId || JSON.stringify(row), enriched);
  }
  const completed = state.catalog?.data.filter((term) => state.completeTerms.includes(term.id)) ?? [];
  const starts = [...weeks.map((week) => state.weeks[week].from ?? week), ...completed.map((term) => term.start)];
  const ends = [...weeks.map((week) => shiftDay(week, 6)), ...completed.map((term) => term.end)];
  const events = [...merged.values()];
  const currentTerm = personal ? activeTerm(state.catalog?.data ?? [], todayYmd()) : undefined;
  return { rangeStart: starts.sort()[0] || '', rangeEnd: ends.sort().at(-1) || '', album: session.userId, events, sessionPeriods: periods, entriesTotal: events.length, daysWithData: [...new Set(events.map((row) => row.start.slice(0, 10)))].sort(), verifiedWeeks: weeks,
    archiveBefore: personal ? archiveBoundary(state.catalog?.data) : undefined,
    currentTermRange: currentTerm ? { start: currentTerm.start, end: currentTerm.end } : undefined,
    verifiedWeekStarts: Object.fromEntries(weeks.map((week) => [week, state.weeks[week].from ?? week])),
    completeRanges: completed.map((term) => ({ start: term.start, end: term.end })),
    verifiedWeekTimes: Object.fromEntries(Object.entries(state.weeks).map(([week, entry]) => [week, entry.ts])),
    fetchedAt: Math.max(0, ...Object.values(state.weeks).map((entry) => entry.ts), ...Object.values(state.groups).map((entry) => entry.ts)) };
}

export async function cachedTimetableWindow(session: SessionData, search: { category: string; query: string }, periods: SessionPeriod[] = []) {
  if (!periods.length) periods = (await readResource<SessionPeriod[]>('academic-calendar'))?.data ?? [];
  return windowFrom(await snapshot(timetableScope(session, search)), session, periods, !search.query);
}

const PERSONAL = { category: 'album', query: '' };
const FULL_SYNC_COOLDOWN = 2 * 3_600_000;

export async function fullTimetableRemaining(session: SessionData) {
  const state = await snapshot(timetableScope(session, PERSONAL));
  return Math.max(0, (state.fullSyncedAt ?? 0) + FULL_SYNC_COOLDOWN - Date.now());
}

export async function syncFullTimetable(session: SessionData, transport: Transport, periods: SessionPeriod[] = []) {
  const scope = timetableScope(session, PERSONAL);
  const current = fullSyncs.get(scope);
  if (current) return current;
  const range = viewRange('week', todayYmd());
  const operation = syncTimetableWindow(session, PERSONAL, range.start, range.end, transport, { full: true, periods });
  fullSyncs.set(scope, operation);
  try { return await operation; }
  finally { if (fullSyncs.get(scope) === operation) fullSyncs.delete(scope); }
}

export async function syncTimetableWindow(session: SessionData, search: { category: string; query: string }, start: string, end: string, transport: Transport, options: {
  force?: boolean; periods?: SessionPeriod[]; onUpdate?: (window: PlanWindowData) => void; bulk?: boolean; full?: boolean;
} = {}): Promise<PlanWindowData> {
  const scope = timetableScope(session, search);
  const generation = generations.get(session.userId) ?? 0;
  const assertCurrent = () => {
    if (generation !== (generations.get(session.userId) ?? 0)) throw new Error('Synchronizacja anulowana po wylogowaniu.');
  };
  const state = await snapshot(scope);
  const periods = options.periods ?? [];
  const personal = !search.query;
  const full = personal && options.full === true;
  const force = options.force === true || full;
  const boundary = () => archiveBoundary(state.catalog?.data);
  const visibleWindow = () => windowFrom(state, session, periods, personal);
  if (personal && !full && end < boundary()) return windowFrom(state, session, periods, true, true)!;
  if (full) {
    if ((state.fullSyncedAt ?? 0) + FULL_SYNC_COOLDOWN > Date.now()) throw new Error('Pełna synchronizacja była już wykonana w ciągu ostatnich 2 godzin.');
    if (!navigator.onLine) throw new Error('Brak połączenia. Pokazuję zapisany plan.');
  }

  const publish = async () => {
    assertCurrent();
    if (!personal) {
      const oldest = Object.keys(state.weeks).sort((a, b) => state.weeks[a].ts - state.weeks[b].ts);
      for (const week of oldest.slice(0, Math.max(0, oldest.length - 32))) delete state.weeks[week];
    }
    await saveResource(`timetable:${scope}`, state);
    const window = options.onUpdate ? visibleWindow() : null;
    if (window) options.onUpdate?.(window);
  };
  async function request<T>(kind: string, body: Record<string, unknown>) {
    assertCurrent();
    const key = `${scope}:${kind}:${JSON.stringify(body)}`;
    if (!inflight.has(key)) {
      const promise = transport<{ data: T }>(`/usos/timetable/${kind}`, body).then((result) => result.data).finally(() => inflight.delete(key));
      inflight.set(key, promise);
    }
    const result = await inflight.get(key)! as T;
    assertCurrent();
    return result;
  }

  async function loadCatalog() {
    if (!full && state.catalog && Date.now() - state.catalog.ts <= SEVEN_DAYS) return;
    const terms = await request<Term[]>('catalog', full ? { force: true } : {});
    const cutoff = archiveBoundary(terms);
    const saved = (state.catalog?.data ?? []).filter((term) => term.start < cutoff);
    const merged = new Map(terms.map((term) => [term.id, term]));
    for (const term of saved) {
      const fetched = merged.get(term.id);
      if (!fetched || fetched.start < cutoff) merged.set(term.id, term);
    }
    state.catalog = { data: [...merged.values()], ts: Date.now() };
    await publish();
  }

  async function loadWeek(week: string) {
    const until = shiftDay(week, 7);
    const from = personal && week < boundary() ? boundary() : week;
    if (from >= until) return;
    const saved = state.weeks[week];
    if (saved && !force && (saved.from ?? week) <= from && Date.now() - saved.ts < SIX_HOURS) return;
    const days = Math.round((Date.parse(until) - Date.parse(from)) / 86_400_000);
    const data = await request<Row[]>('week', { start: from, days, ...search, force });
    const archiveStart = personal && from < boundary() ? boundary() : from;
    if (archiveStart >= until) return;
    const previous = state.weeks[week];
    const archived = personal ? previous?.data.filter((row) => row.start.slice(0, 10) < archiveStart) ?? [] : [];
    state.weeks[week] = {
      data: [...archived, ...data.filter((row) => row.start.slice(0, 10) >= archiveStart && row.start.slice(0, 10) < until)],
      ts: Date.now(),
      from: previous && (previous.from ?? week) < archiveStart ? (previous.from ?? week) : archiveStart,
    };
    await publish();
  }

  async function loadGroups(terms: Term[]) {
    for (const term of terms) {
      let complete = true;
      for (const group of term.groups) {
        if (!navigator.onLine || (!full && document.hidden)) { complete = false; break; }
        const key = `${group.course_unit_id}:${group.group_number}`;
        const saved = state.groups[key];
        if (!full && saved && Date.now() - saved.ts < SEVEN_DAYS) continue;
        state.groups[key] = { data: await request<Row[]>('group', {
          unit: group.course_unit_id, number: group.group_number, metadata: group, ...(full ? { force: true } : {}),
        }), ts: Date.now() };
        await publish();
      }
      if (!complete && full) throw new Error('Brak połączenia. Zachowano zapisany plan.');
      if (complete && !state.completeTerms.includes(term.id)) state.completeTerms.push(term.id);
    }
  }

  if (full) {
    await loadCatalog();
    const terms = (state.catalog?.data ?? []).filter((term) => term.start >= boundary());
    const weeks = new Set([monday(todayYmd()), shiftDay(monday(todayYmd()), 7)]);
    for (const term of terms) {
      if (!term.groups.length) continue;
      for (let week = monday(term.start); week <= term.end; week = shiftDay(week, 7)) weeks.add(week);
    }
    for (const week of [...weeks].sort()) {
      if (!navigator.onLine) throw new Error('Brak połączenia. Zachowano zapisany plan.');
      await loadWeek(week);
    }
    await loadGroups(terms);
    assertCurrent();
    state.fullSyncedAt = Date.now();
    await publish();
  } else {
    for (let week = monday(start), count = 0; week <= end && count < 6; week = shiftDay(week, 7), count++) {
      if (!navigator.onLine) break;
      await loadWeek(week);
    }
    if (personal && options.bulk && navigator.onLine && !document.hidden) {
      await loadCatalog();
      const terms = (state.catalog?.data ?? []).filter((term) =>
        term.start >= boundary() && term.start <= end && term.end >= start && term.groups.length <= 48);
      await loadGroups(terms);
      await publish();
    }
  }

  const window = visibleWindow();
  if (!window) throw new Error(navigator.onLine ? 'Brak planu w USOS.' : 'Brak zapisanego planu w tym zakresie.');
  return window;
}
