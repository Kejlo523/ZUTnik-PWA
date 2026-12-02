import type {
  CalendarEvent,
  CourseTest,
  CreditSummary,
  ElsCard,
  FinanceSnapshot,
  SemesterGrades,
  Grade,
  NewsItem,
  PlanResult,
  Semester,
  SessionData,
  Study,
  StudyDetails,
  StudyHistoryItem,
} from '../types';
import { DEFAULT_PALETTE, isThemePreference, normalizePalette, type CustomPalette, type ThemePreference } from './theme';

const SESSION_KEY = 'zutnik_pwa_session';
const SETTINGS_KEY = 'zutnik_pwa_settings';
const PLAN_FILTERS_KEY = 'zutnik_pwa_plan_hidden_subjects';
const DEVICE_ID_KEY = 'zutnik_pwa_device_id';

const LEGACY_SESSION_KEY = 'mzutv2_pwa_session';
const LEGACY_SETTINGS_KEY = 'mzutv2_pwa_settings';
const LEGACY_PLAN_FILTERS_KEY = 'mzutv2_pwa_plan_hidden_subjects';
const LEGACY_DEVICE_ID_KEY = 'mzutv2_pwa_device_id';
let cacheAccount = 'anonymous';
let volatileSession: SessionData | null | undefined;
export function setCacheAccount(userId: string | null | undefined) { cacheAccount = encodeURIComponent(userId || 'anonymous'); }
export function clearAccountCache(userId: string) {
  const prefix = `zutnik_usos_c_${encodeURIComponent(userId)}_`;
  try { for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) localStorage.removeItem(key); } catch { /* Storage can be disabled by the browser. */ }
}

export interface AppSettings {
  language: 'pl' | 'en';
  theme: ThemePreference;
  customPalette?: CustomPalette;
  notificationsEnabled: boolean;
  refreshMinutes: 30 | 60 | 120;
  compactPlan: boolean;
  gradesGrouping: boolean;
}

const defaultSettings: AppSettings = {
  language: 'pl',
  theme: 'system',
  customPalette: { ...DEFAULT_PALETTE },
  notificationsEnabled: true,
  refreshMinutes: 30,
  compactPlan: false,
  gradesGrouping: true,
};

export function loadSession(): SessionData | null {
  if (volatileSession !== undefined) { setCacheAccount(volatileSession?.userId); return volatileSession; }
  try {
    const raw = window.localStorage.getItem(SESSION_KEY) ?? window.localStorage.getItem(LEGACY_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SessionData;
    if (!parsed.userId || !parsed.usos?.accessToken || !parsed.usos?.accessTokenSecret) return null;

    parsed.authKey = '';
    delete parsed.tokenJpg;
    if (parsed.imageUrl?.includes('/api/proxy/image')) {
      parsed.imageUrl = '';
    }

    setCacheAccount(parsed.userId);
    if (!window.localStorage.getItem(SESSION_KEY)) {
      window.localStorage.setItem(SESSION_KEY, JSON.stringify(parsed));
      window.localStorage.removeItem(LEGACY_SESSION_KEY);
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveSession(session: SessionData | null): boolean {
  setCacheAccount(session?.userId);
  try {
    if (!session) {
      window.localStorage.removeItem(SESSION_KEY);
      window.localStorage.removeItem(LEGACY_SESSION_KEY);
    } else window.localStorage.setItem(SESSION_KEY, JSON.stringify({ ...session, persistedAt: session.persistedAt ?? Date.now() }));
    volatileSession = undefined; return true;
  } catch { volatileSession = session; return false; }
}

export function loadSettings(): AppSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY) ?? window.localStorage.getItem(LEGACY_SETTINGS_KEY);
    if (!raw) return { ...defaultSettings, customPalette: { ...DEFAULT_PALETTE } };
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const settings: AppSettings = {
      language: parsed.language === 'en' ? 'en' : 'pl',
      theme: isThemePreference(parsed.theme) ? parsed.theme : 'system',
      customPalette: normalizePalette(parsed.customPalette),
      notificationsEnabled: typeof parsed.notificationsEnabled === 'boolean' ? parsed.notificationsEnabled : true,
      refreshMinutes: [30, 60, 120].includes(parsed.refreshMinutes ?? 30) ? (parsed.refreshMinutes as 30 | 60 | 120) : 30,
      compactPlan: Boolean(parsed.compactPlan),
      gradesGrouping: typeof parsed.gradesGrouping === 'boolean' ? parsed.gradesGrouping : true,
    };
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    window.localStorage.removeItem(LEGACY_SETTINGS_KEY);
    return settings;
  } catch {
    return { ...defaultSettings, customPalette: { ...DEFAULT_PALETTE } };
  }
}

export function saveSettings(settings: AppSettings): boolean {
  try { window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); return true; } catch { return false; }
}

export function loadLegacyPlanHiddenSubjects(): string[] {
  try {
    const raw = window.localStorage.getItem(PLAN_FILTERS_KEY) ?? window.localStorage.getItem(LEGACY_PLAN_FILTERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((value): value is string => typeof value === 'string')
      .map((value) => value.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function clearLegacyPlanHiddenSubjects(): void {
  window.localStorage.removeItem(LEGACY_PLAN_FILTERS_KEY);
  window.localStorage.removeItem(PLAN_FILTERS_KEY);
}

export function loadOrCreateDeviceId(): string {
  try {
    const existing = (window.localStorage.getItem(DEVICE_ID_KEY) ?? window.localStorage.getItem(LEGACY_DEVICE_ID_KEY))?.trim();
    if (existing) {
      window.localStorage.setItem(DEVICE_ID_KEY, existing);
      window.localStorage.removeItem(LEGACY_DEVICE_ID_KEY);
      return existing;
    }

    const next = typeof window.crypto?.randomUUID === 'function'
      ? window.crypto.randomUUID()
      : `zutnik-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

    window.localStorage.setItem(DEVICE_ID_KEY, next);
    return next;
  } catch {
    return `zutnik-volatile-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

// ── API cache with TTL ────────────────────────────────────────────────────────

interface CacheEntry<T> {
  data: T;
  ts: number;
}

const TTL_MS = {
  studies: 7 * 24 * 60 * 60_000,
  semesters: 7 * 24 * 60 * 60_000,
  grades: 6 * 60 * 60_000,
  courseTests: 6 * 60 * 60_000,
  finance: 24 * 60 * 60_000,
  info: 7 * 24 * 60 * 60_000,
  plan: 6 * 60 * 60_000,
  news: 24 * 60 * 60_000,
};

function ck(name: string, suffix = ''): string {
  return `zutnik_usos_c_${name === 'news' ? 'public' : cacheAccount}_${name}${suffix ? `_${suffix}` : ''}`;
}

function saveC<T>(key: string, data: T, ts = Date.now()): void {
  try {
    const entry: CacheEntry<T> = { data, ts };
    window.localStorage.setItem(key, JSON.stringify(entry));
  } catch { /* quota exceeded – ignore */ }
}

function loadC<T>(key: string, maxAge: number): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const entry = JSON.parse(raw) as CacheEntry<T>;
    if (Date.now() - entry.ts > maxAge) return null;
    return entry.data;
  } catch {
    return null;
  }
}

function loadCForce<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const entry = JSON.parse(raw) as CacheEntry<T>;
    return entry.data;
  } catch {
    return null;
  }
}

function loadCTimestamp(key: string): number {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return 0;
    const entry = JSON.parse(raw) as CacheEntry<unknown>;
    return Number.isFinite(entry.ts) ? entry.ts : 0;
  } catch {
    return 0;
  }
}

export const cache = {
  saveCredits: (studyId: string, data: CreditSummary) => saveC(ck('credits', studyId), data),
  loadCredits: (studyId: string): CreditSummary | null => loadC(ck('credits', studyId), TTL_MS.info),
  loadCreditsForce: (studyId: string): CreditSummary | null => loadCForce(ck('credits', studyId)),
  // Studies
  saveStudies: (data: Study[]) => saveC(ck('studies'), data),
  loadStudies: (): Study[] | null => loadC(ck('studies'), TTL_MS.studies),
  loadStudiesForce: (): Study[] | null => loadCForce(ck('studies')),

  // Semesters per study
  saveSemesters: (studyId: string, data: Semester[]) => saveC(ck('sem', studyId), data),
  loadSemesters: (studyId: string): Semester[] | null => loadC(ck('sem', studyId), TTL_MS.semesters),
  loadSemestersForce: (studyId: string): Semester[] | null => loadCForce(ck('sem', studyId)),

  // Grades by account scope
  saveGrades: (scopeKey: string, data: Grade[]) => saveC(ck('grades', scopeKey), data),
  loadGrades: (scopeKey: string): Grade[] | null => loadC(ck('grades', scopeKey), TTL_MS.grades),
  loadGradesForce: (scopeKey: string): Grade[] | null => loadCForce(ck('grades', scopeKey)),
  loadGradesTimestamp: (scopeKey: string): number => loadCTimestamp(ck('grades', scopeKey)),

  // Course tests per semester
  saveCourseTests: (semId: string, data: { tests: CourseTest[]; missingScopes?: string[] }) => saveC(ck('course_tests', semId), data),
  loadCourseTests: (semId: string): { tests: CourseTest[]; missingScopes?: string[] } | null => loadC(ck('course_tests', semId), TTL_MS.courseTests),
  loadCourseTestsForce: (semId: string): { tests: CourseTest[]; missingScopes?: string[] } | null => loadCForce(ck('course_tests', semId)),

  saveSemesterGrades: (scope: string, data: SemesterGrades) => saveC(ck('semester-grades', scope), data),
  loadSemesterGrades: (scope: string): SemesterGrades | null => loadC(ck('semester-grades', scope), TTL_MS.grades),
  loadSemesterGradesForce: (scope: string): SemesterGrades | null => loadCForce(ck('semester-grades', scope)),
  loadSemesterGradesTimestamp: (scope: string): number => loadCTimestamp(ck('semester-grades', scope)),

  // Finance per study
  saveFinance: (studyId: string, data: FinanceSnapshot) => saveC(ck('finance-v2', studyId), data),
  loadFinance: (studyId: string): FinanceSnapshot | null => loadC(ck('finance-v2', studyId), TTL_MS.finance),
  loadFinanceForce: (studyId: string): FinanceSnapshot | null => loadCForce(ck('finance-v2', studyId)),

  // Info per study
  saveInfo: (studyId: string, data: { details: StudyDetails | null; history: StudyHistoryItem[]; els?: ElsCard | null; calendarEvents?: CalendarEvent[]; credits?: CreditSummary | null }) =>
    saveC(ck('info', studyId), data),
  loadInfo: (studyId: string): { details: StudyDetails | null; history: StudyHistoryItem[]; els?: ElsCard | null; calendarEvents?: CalendarEvent[]; credits?: CreditSummary | null } | null =>
    loadC(ck('info', studyId), TTL_MS.info),
  loadInfoForce: (studyId: string): { details: StudyDetails | null; history: StudyHistoryItem[]; els?: ElsCard | null; calendarEvents?: CalendarEvent[]; credits?: CreditSummary | null } | null =>
    loadCForce(ck('info', studyId)),

  // Plan (keyed by viewMode+date+studyId)
  savePlan: (key: string, data: PlanResult, timestamp?: number) => saveC(ck('plan', key), data, timestamp),
  loadPlan: (key: string): PlanResult | null => loadC(ck('plan', key), TTL_MS.plan),
  loadPlanForce: (key: string): PlanResult | null => loadCForce(ck('plan', key)),
  loadPlanTimestamp: (key: string): number => loadCTimestamp(ck('plan', key)),

  // News
  saveNews: (data: NewsItem[]) => saveC(ck('news'), data),
  loadNews: (): NewsItem[] | null => loadC(ck('news'), TTL_MS.news),
  loadNewsForce: (): NewsItem[] | null => loadCForce(ck('news')),
};
