import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';

import type {
  CalendarEvent,
  CreditSummary,
  ElsCard,
  FinanceRecord,
  Grade,
  GradeDistributionEntry,
  GradeSemesterSection,
  SessionData,
  Study,
  StudyDetails,
  StudyHistoryItem,
} from '../../types';
import type { AppSettings } from '../../services/storage';
import type { GroupedGradeView, TranslateFn } from '../viewTypes';
import { collapseCorrectedGrades, fmtDec, gradeCorrectionLabel, gradeTone, initials, isFinalGradeType } from '../helpers';
import { Ic, Select, Spinner } from '../ui';
import { Sheet } from '../components/Sheet';
import { groupGradeRows } from '../gradeSemesters';
import { fetchGradeDistribution } from '../../services/api';
import { FinanceLoadingSkeleton, GradeMetrics, GradesLoadingSkeleton, InfoMainLoadingSkeleton } from './ScreenLoaders';
import { useLoadingReveal } from '../../hooks/useLoadingReveal';

type FinanceFilterKey = 'all' | 'due' | 'paid' | 'overpaid';
type FinanceStatusKey = 'due' | 'paid' | 'overpaid' | 'unknown';

function getFinanceStatus(record: FinanceRecord): FinanceStatusKey {
  if (record.status) return record.status;
  if (record.balanceValue < -0.0001) return 'due';
  if (record.balanceValue > 0.0001) return 'overpaid';
  if (Math.abs(record.balanceValue) <= 0.0001 && record.paidValue > 0.0001) return 'paid';
  return 'unknown';
}

function financeStatusRank(status: FinanceStatusKey): number {
  switch (status) {
    case 'due': return 0;
    case 'overpaid': return 1;
    case 'paid': return 2;
    default: return 3;
  }
}

function parseFinanceDateSortKey(raw: string | null): number {
  if (!raw) return Number.MAX_SAFE_INTEGER;

  const normalized = raw.trim();
  const dotted = normalized.match(/^(\d{2})[.-](\d{2})[.-](\d{2}|\d{4})$/);
  if (dotted) {
    const day = Number(dotted[1]);
    const month = Number(dotted[2]);
    const yearRaw = Number(dotted[3]);
    const year = dotted[3].length === 2 ? 2000 + yearRaw : yearRaw;
    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (
      parsed.getUTCFullYear() === year
      && parsed.getUTCMonth() === month - 1
      && parsed.getUTCDate() === day
    ) {
      return parsed.getTime();
    }
  }

  const parsed = new Date(normalized);
  return Number.isFinite(parsed.getTime()) ? parsed.getTime() : Number.MAX_SAFE_INTEGER;
}

function getFinanceRelevantDateSortKey(record: FinanceRecord): number {
  const status = getFinanceStatus(record);
  const preferredDate = status === 'paid'
    ? record.paidDateText || record.dueDateText
    : record.dueDateText || record.paidDateText;
  return parseFinanceDateSortKey(preferredDate);
}

function sortFinanceRecords(records: FinanceRecord[]): FinanceRecord[] {
  return [...records].sort((left, right) => {
    const leftStatus = getFinanceStatus(left);
    const rightStatus = getFinanceStatus(right);
    const statusCompare = financeStatusRank(leftStatus) - financeStatusRank(rightStatus);
    if (statusCompare !== 0) return statusCompare;

    const leftDate = getFinanceRelevantDateSortKey(left);
    const rightDate = getFinanceRelevantDateSortKey(right);
    const dateCompare = leftStatus === 'paid'
      ? rightDate - leftDate
      : leftDate - rightDate;
    if (dateCompare !== 0) return dateCompare;

    return (left.title || '').localeCompare(right.title || '', 'pl', { sensitivity: 'base' });
  });
}

function formatFinanceValue(value: number, language: AppSettings['language'], currency = 'PLN'): string {
  const amount = new Intl.NumberFormat(language === 'en' ? 'en-GB' : 'pl-PL', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
  return currency ? `${amount} ${currency === 'PLN' ? 'zł' : currency}` : amount;
}

function financeAmount(record: FinanceRecord): { value: number; label: string; line: string } | null {
  const status = getFinanceStatus(record);
  if (record.kind === 'remittance' && record.amountText != null) {
    return { value: record.amountValue, label: 'finance.labelPaid', line: 'finance.linePaid' };
  }
  if (status === 'due') {
    return { value: Math.abs(record.balanceValue), label: 'finance.labelOutstanding', line: 'finance.lineOutstanding' };
  }
  if (status === 'overpaid') {
    return { value: record.balanceValue, label: 'finance.statusOverpaid', line: 'finance.lineOverpaid' };
  }
  return null;
}

function formatFinanceNoticeDate(timestamp: number, language: AppSettings['language']): string {
  return new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : 'pl-PL', {
    dateStyle: 'long',
    timeStyle: 'short',
  }).format(new Date(timestamp));
}

function getFinanceStatusLabel(status: FinanceStatusKey, t: TranslateFn): string {
  switch (status) {
    case 'due': return t('finance.statusDue');
    case 'paid': return t('finance.statusPaid');
    case 'overpaid': return t('finance.statusOverpaid');
    default: return t('finance.statusUnknown');
  }
}

function matchesFinanceFilter(record: FinanceRecord, filter: FinanceFilterKey): boolean {
  const status = getFinanceStatus(record);
  if (filter === 'all') return true;
  return status === filter;
}

function getFinanceCopyableAccount(accountText: string | null): string {
  return accountText ? accountText.replace(/\s+/g, '') : '';
}

function formatFinanceAccount(accountText: string | null): string {
  const raw = getFinanceCopyableAccount(accountText);
  if (!raw) return '';

  const parts: string[] = [];
  const digitsOnly = /^\d+$/.test(raw);
  const firstGroup = digitsOnly && raw.length >= 10 ? 2 : 4;

  for (let cursor = 0; cursor < raw.length;) {
    const size = cursor === 0 ? firstGroup : 4;
    parts.push(raw.slice(cursor, cursor + size));
    cursor += size;
  }

  return parts.join(' ');
}

async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', 'true');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand('copy');
  document.body.removeChild(textarea);

  if (!copied) {
    throw new Error('copy_failed');
  }
}

function formatFinanceLine(template: string, value: string): string {
  return template.replace('{{value}}', value);
}

function buildFinanceDetailsText(record: FinanceRecord, language: AppSettings['language'], t: TranslateFn): string {
  const lines = [record.title || t('finance.recordFallback')];
  const amount = financeAmount(record);
  if (amount) lines.push(formatFinanceLine(t(amount.line), formatFinanceValue(amount.value, language, record.currency)));
  if (record.kind === 'remittance' && record.balanceValue > 0) {
    lines.push(formatFinanceLine(t('finance.lineOverpaid'), formatFinanceValue(record.balanceValue, language, record.currency)));
  }
  if (record.dueDateText) lines.push(formatFinanceLine(t('finance.lineDueDate'), record.dueDateText));
  if (record.paidDateText) lines.push(formatFinanceLine(t('finance.linePaidDate'), record.paidDateText));

  const account = getFinanceCopyableAccount(record.accountText);
  if (account) lines.push(formatFinanceLine(t('finance.lineAccount'), account));
  return lines.join('\n');
}

function formatNullableNumber(value: number | null | undefined, fractionDigits = 1): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '–';
  return new Intl.NumberFormat('pl-PL', {
    minimumFractionDigits: Math.abs(value - Math.round(value)) > 0.0001 ? fractionDigits : 0,
    maximumFractionDigits: fractionDigits,
  }).format(value);
}

interface GradesScreenProps {
  t: TranslateFn;
  gradesSummary: { avg: string; ectsSem: string; ectsTotal: string };
  gradesLoading: boolean;
  grades: Grade[];
  previous: GradeSemesterSection | null;
  session: SessionData | null;
  settings: AppSettings;
  groupedGrades: GroupedGradeView[];
  expandedGradeSubjects: Record<string, boolean>;
  setExpandedGradeSubjects: Dispatch<SetStateAction<Record<string, boolean>>>;
}

export function GradesScreen({
  t, gradesSummary, gradesLoading, grades, previous, session, settings, groupedGrades,
  expandedGradeSubjects, setExpandedGradeSubjects,
}: GradesScreenProps) {
  const [expandedSemester, setExpandedSemester] = useState<string | null>(null);
  const [previousGroups, setPreviousGroups] = useState<Record<string, boolean>>({});
  const [distributionGrade, setDistributionGrade] = useState<Grade | null>(null);
  const archived = useMemo(() => collapseCorrectedGrades(previous?.grades ?? []), [previous]);
  const archivedGroups = useMemo(() => groupGradeRows(archived), [archived]);
  const previousOpen = Boolean(previous && expandedSemester === previous.id);
  const showSkeleton = gradesLoading && grades.length === 0 && !previous;
  const revealRef = useLoadingReveal<HTMLDivElement>(showSkeleton);
  const distributionButton = (grade: Grade | null) => session && grade?.examId && grade.grade.trim()
    ? <button type="button" className="grade-distribution-button secondary-btn"
        onClick={() => setDistributionGrade(grade)}><Ic n="stats" />{t('grades.distribution')}</button>
    : null;
  const gradeText = (grade: string) => grade.trim() || t('grades.missingGradeShort');
  const gradeTypeText = (grade: Grade) => isFinalGradeType(grade.type, grade.subjectName)
    ? t('grades.finalGrade') : grade.type || t('grades.component');
  const shortType = (grade: Grade) => {
    const type = gradeTypeText(grade);
    if (/lab/i.test(type)) return 'Lab';
    if (/wyk|lecture/i.test(type)) return t('grades.lectureShort');
    if (/ćw|cw|exercise/i.test(type)) return t('grades.exerciseShort');
    return type;
  };
  const hasContent = settings.gradesGrouping ? groupedGrades.length > 0 : grades.length > 0;
  const renderList = (rows: Grade[], groups: GroupedGradeView[], prefix: string,
    expanded: Record<string, boolean>, setExpanded: Dispatch<SetStateAction<Record<string, boolean>>>) => (
      <div className="list-stack">
        {settings.gradesGrouping ? groups.map(({ subject, items, finalGrade, finalGradeItem, ects, emptyFromPlanFilter }) => {
          const isOpen = !!expanded[subject];
          const detailId = `grade-details-${prefix}-${encodeURIComponent(subject)}`;
          const canExpand = items.length > 0;
          const previewItems = items.slice(0, 3);
          const overflow = Math.max(0, items.length - previewItems.length);
          const hasCorrection = previewItems.some((grade) => !!gradeCorrectionLabel(grade));
          const hasFinal = !!finalGrade.trim();
          return <div className="grade-subject" key={subject}>
            <button type="button" className={`grade-group${isOpen ? ' is-open' : ''}${emptyFromPlanFilter ? ' is-empty-from-plan' : ''}`}
              onClick={() => { if (canExpand) setExpanded((prev) => ({ ...prev, [subject]: !prev[subject] })); }}
              aria-expanded={canExpand && isOpen} aria-controls={canExpand ? detailId : undefined} aria-disabled={!canExpand}>
              <div className={`grade-group-head${canExpand ? '' : ' no-expand'}`}>
                <div className="grade-group-head-main"><div className="grade-group-name">{subject}</div></div>
                <div className="grade-group-side">
                  {emptyFromPlanFilter ? <div className="grade-group-summary"><div className="grade-group-pill neutral">-</div><div className="grade-group-summary-copy"><span>{t('grades.noGradesShort')}</span></div></div>
                    : (hasFinal || ects > 0) && <div className="grade-group-summary">
                      {hasFinal && <div className={`grade-group-pill ${gradeTone(finalGrade)}`}>{gradeText(finalGrade)}</div>}
                      <div className="grade-group-summary-copy">{hasFinal && <span>{t('grades.finalGrade')}</span>}{ects > 0 && <span>{fmtDec(ects, 1)} ECTS</span>}</div>
                    </div>}
                  {canExpand && <div className={`grade-group-chevron ${isOpen ? 'open' : ''}`}><Ic n="chevR" /></div>}
                </div>
              </div>
              {canExpand && <div className="grade-group-preview">
                {previewItems.map((grade, index) => <span key={index} className="grade-preview-item">
                  <span className="grade-preview-type" title={gradeTypeText(grade)}>{shortType(grade)}</span>
                  <span className={`grade-preview-pill ${gradeTone(grade.grade)}`}>{gradeText(grade.grade)}</span>
                  {hasCorrection && <span className={`grade-preview-correction${gradeCorrectionLabel(grade) ? '' : ' is-placeholder'}`}>{gradeCorrectionLabel(grade) || '\u00a0'}</span>}
                </span>)}
                {overflow > 0 && <span className="grade-preview-item"><span className="grade-preview-type is-placeholder" /><span className="grade-preview-pill count">+{overflow}</span>{hasCorrection && <span className="grade-preview-correction is-placeholder" />}</span>}
              </div>}
            </button>
            {distributionButton(finalGradeItem)}
            {canExpand && <div id={detailId} className={`grade-group-items-wrap ${isOpen ? 'open' : ''}`} hidden={!isOpen}>
              <div className="grade-group-items">{items.map((grade, index) => <div key={index} className="grade-row">
                <span className={`grade-pill ${gradeTone(grade.grade)}`}>{gradeText(grade.grade)}</span>
                <div className="grade-info"><div className="grade-type-chip">{gradeTypeText(grade)}</div>
                  {gradeCorrectionLabel(grade) && <span className="grade-correction-note">{gradeCorrectionLabel(grade)}</span>}
                  {grade.date && <div className="grade-date-teacher">{grade.date}</div>}
                  {grade.teacher && <div className="grade-date-teacher grade-date-teacher-secondary">{grade.teacher}</div>}
                  {distributionButton(grade)}
                </div>
              </div>)}</div>
            </div>}
          </div>;
        }) : rows.map((grade, index) => <div key={`flat-${index}-${grade.subjectName}`} className="grade-row grade-row-flat">
          <div className="grade-flat-top"><div className="grade-flat-subject">{grade.subjectName || t('grades.subject')}</div><span className={`grade-pill ${gradeTone(grade.grade)}`}>{gradeText(grade.grade)}</span></div>
          <div className="grade-flat-meta"><div className="grade-type-chip">{grade.grade.trim() ? gradeTypeText(grade) : t('grades.noGradesShort')}</div>
            {gradeCorrectionLabel(grade) && <span className="grade-correction-note">{gradeCorrectionLabel(grade)}</span>}
            {(grade.date || grade.teacher) && <div className="grade-date-teacher">{grade.date || '–'}{grade.teacher ? ` · ${grade.teacher}` : ''}</div>}
            {grade.weight > 0 && <div className="grade-ects-chip">{fmtDec(grade.weight, 1)} ECTS</div>}
          </div>
          {distributionButton(grade)}
        </div>)}
      </div>
  );
  return <section className="screen grades-screen" aria-busy={gradesLoading}>
    <GradeMetrics summary={gradesSummary} t={t} />
    {showSkeleton ? <GradesLoadingSkeleton /> : <div className="grades-surface" ref={revealRef}>
      {!gradesLoading && !hasContent && <div className="empty-state"><Ic n="grade" /><p>{t('grades.noCurrentGrades')}</p></div>}
      {renderList(grades, groupedGrades, 'current', expandedGradeSubjects, setExpandedGradeSubjects)}
      {previous && <div className="grades-semester-archive">
        <button type="button" className="secondary-btn grades-archive-toggle" aria-expanded={previousOpen}
          aria-controls="grades-archive" onClick={() => {
            if (!previousOpen) setPreviousGroups({});
            setExpandedSemester(previousOpen ? null : previous.id);
          }}>
          {t(previousOpen ? 'grades.hidePrevious' : 'grades.showPrevious')}<Ic n={previousOpen ? 'minus' : 'chevR'} />
        </button>
        <div id="grades-archive" hidden={!previousOpen}>
          {previousOpen && (archived.length ? renderList(archived, archivedGroups, 'previous', previousGroups, setPreviousGroups)
            : <p className="grade-date-teacher">{t('grades.noPreviousGrades')}</p>)}
        </div>
      </div>}
    </div>}
    {distributionGrade && session && <GradeDistributionSheet session={session} grade={distributionGrade} t={t}
      onClose={() => setDistributionGrade(null)} />}
  </section>;
}

function GradeDistributionSheet({ session, grade, t, onClose }: {
  session: SessionData; grade: Grade; t: TranslateFn; onClose: () => void;
}) {
  const [distribution, setDistribution] = useState<GradeDistributionEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    void fetchGradeDistribution(session, grade.examId!).then(
      (entries) => { if (current) setDistribution(entries); },
      () => { if (current) setFailed(true); },
    );
    return () => { current = false; };
  }, [session, grade.examId]);
  return <Sheet title={t('grades.distribution')} onClose={onClose}>
    <p>{grade.subjectName}</p>
    {failed ? <p role="status">{t('grades.distributionError')}</p>
      : !distribution ? <Spinner text={t('grades.distributionLoading')} />
      : !distribution.length ? <p>{t('grades.distributionEmpty')}</p>
      : <ul className="grade-distribution-chart">{distribution.map(({ grade: symbol, percentage }, index) => (
        <li key={`${symbol}-${index}`} className={symbol.replace(',', '.') === grade.grade.replace(',', '.') ? 'your-grade' : ''}>
          <span>{symbol}</span>
          <div className="grade-distribution-track" aria-hidden="true"><span style={{ width: `${percentage}%` }} /></div>
          <strong>{fmtDec(percentage, Number.isInteger(percentage) ? 0 : 1)}%</strong>
        </li>
      ))}</ul>}
  </Sheet>;
}

interface FinanceScreenProps {
  t: TranslateFn;
  language: AppSettings['language'];
  studies: Study[];
  activeStudyId: string | null;
  updateActiveStudy: (studyId: string | null) => void;
  financeRecords: FinanceRecord[];
  financeLoading: boolean;
  financeFetchedAt: number;
  onRefresh: () => void;
  onToast: (message: string) => void;
}

export function FinanceScreen({
  t,
  language,
  studies,
  activeStudyId,
  updateActiveStudy,
  financeRecords,
  financeLoading,
  financeFetchedAt,
  onRefresh,
  onToast,
}: FinanceScreenProps) {
  const [filter, setFilter] = useState<FinanceFilterKey>('all');
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);

  const summary = useMemo(() => {
    const totals = new Map<string, { due: number; paid: number; overpaid: number }>();
    let openItems = 0;
    for (const record of financeRecords) {
      const currency = record.currency ?? 'PLN';
      const total = totals.get(currency) ?? { due: 0, paid: 0, overpaid: 0 };
      total.paid += Math.max(0, record.paidValue);
      const status = getFinanceStatus(record);
      if (status === 'due') {
        total.due += Math.abs(record.balanceValue);
        openItems += 1;
      } else if (status === 'overpaid') {
        total.overpaid += record.balanceValue;
      }
      totals.set(currency, total);
    }
    return { totals, openItems };
  }, [financeRecords]);

  const totalText = (key: 'due' | 'paid' | 'overpaid') => {
    const entries = [...summary.totals].filter(([, values]) => values[key] > 0);
    return entries.length
      ? entries.map(([currency, values]) => formatFinanceValue(values[key], language, currency)).join(' · ')
      : formatFinanceValue(0, language, summary.totals.keys().next().value);
  };

  const filteredRecords = useMemo(() => (
    sortFinanceRecords(financeRecords.filter((record) => matchesFinanceFilter(record, filter)))
  ), [financeRecords, filter]);

  const showSkeleton = financeLoading && financeRecords.length === 0;
  const revealRef = useLoadingReveal<HTMLElement>(showSkeleton);
  const noticeDateText = financeFetchedAt > 0
    ? formatFinanceNoticeDate(financeFetchedAt, language)
    : t('finance.noticeLoading');
  const noticeMain = t('finance.noticeMain').replace('{{date}}', noticeDateText);

  const handleCopyAccount = async (record: FinanceRecord) => {
    const account = getFinanceCopyableAccount(record.accountText);
    if (!account) {
      onToast(t('finance.copyAccountMissing'));
      return;
    }

    try {
      await copyTextToClipboard(account);
      onToast(t('finance.copyAccountSuccess'));
    } catch {
      onToast(t('finance.copyFailed'));
    }
  };

  const handleCopyDetails = async (record: FinanceRecord) => {
    try {
      await copyTextToClipboard(buildFinanceDetailsText(record, language, t));
      onToast(t('finance.copyDetailsSuccess'));
    } catch {
      onToast(t('finance.copyFailed'));
    }
  };

  const emptyMessage = (() => {
    switch (filter) {
      case 'due': return t('finance.emptyDue');
      case 'paid': return t('finance.emptyPaid');
      case 'overpaid': return t('finance.emptyOverpaid');
      default: return t('finance.emptyAll');
    }
  })();

  return (
    <section ref={revealRef} className={`screen finance-screen${noticeOpen ? ' notice-open' : ''}`} aria-busy={financeLoading}>
      {showSkeleton ? (
        <FinanceLoadingSkeleton />
      ) : (
        <>
          <div className="finance-header-wrapper">
            <div className="finance-hero">
              <div className="finance-hero-head">
                <div className="finance-hero-copy">
                  <div className="finance-hero-title">{t('finance.overview')}</div>
                  <div className="finance-hero-subtitle">{t('finance.subtitle')}</div>
                </div>
                <button
                  type="button"
                  className="finance-refresh-btn"
                  onClick={onRefresh}
                  disabled={financeLoading}
                  aria-label={t('finance.refresh')}
                >
                  <Ic n="refresh" />
                </button>
              </div>

              <div className="metrics-row finance-summary-grid">
                <div className="metric-card">
                  <div className="metric-label">{t('finance.summaryDue')}</div>
                  <div className="metric-value">{totalText('due')}</div>
                </div>
                <div className="metric-card">
                  <div className="metric-label">{t('finance.summaryPaid')}</div>
                  <div className="metric-value">{totalText('paid')}</div>
                </div>
                <div className="metric-card">
                  <div className="metric-label">{t('finance.summaryOpen')}</div>
                  <div className="metric-value">{summary.openItems}</div>
                </div>
                <div className="metric-card">
                  <div className="metric-label">{t('finance.summaryOverpaid')}</div>
                  <div className="metric-value">{totalText('overpaid')}</div>
                </div>
              </div>
            </div>

            <div className="finance-filters-container">
              {studies.length > 0 && (
                <label className="field-label">
                  {t('finance.studyField')}
                  <Select value={activeStudyId ?? ''} onChange={(e) => updateActiveStudy(e.target.value || null)}>
                    {studies.map((study) => (
                      <option key={study.przynaleznoscId} value={study.przynaleznoscId}>
                        {study.label}
                      </option>
                    ))}
                  </Select>
                </label>
              )}

              <div className="finance-filter-pills" role="tablist" aria-label={t('screen.finance')}>
                {([
                  { key: 'all', label: t('finance.filterAll') },
                  { key: 'due', label: t('finance.filterDue') },
                  { key: 'paid', label: t('finance.filterPaid') },
                  { key: 'overpaid', label: t('finance.filterOverpaid') },
                ] as Array<{ key: FinanceFilterKey; label: string }>).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={`finance-filter-pill ${filter === item.key ? 'active' : ''}`}
                    role="tab"
                    aria-selected={filter === item.key}
                    onClick={() => setFilter(item.key)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="finance-surface">
            {financeRecords.length === 0 && !financeLoading ? (
              <div className="empty-state"><div className="empty-state-icon">💸</div><p>{t('finance.emptyAll')}</p></div>
            ) : filteredRecords.length === 0 ? (
              <div className="empty-state"><div className="empty-state-icon">💳</div><p>{emptyMessage}</p></div>
            ) : (
              <div className="list-stack finance-list">
                {filteredRecords.map((record, index) => {
                  const status = getFinanceStatus(record);
                  const account = getFinanceCopyableAccount(record.accountText);
                  const hasMeta = Boolean(record.dueDateText || record.paidDateText);
                  const amount = financeAmount(record);
                  const showUnsettled = record.kind === 'remittance' && record.balanceValue > 0;

                  return (
                    <article
                      key={record.recordId || `${record.title || 'finance'}-${record.dueDateText || record.paidDateText || index}`}
                      className="finance-record-card"
                    >
                      <div className="finance-record-top">
                        <div className="finance-record-heading">
                          <div className="finance-record-title">{record.title || t('finance.recordFallback')}</div>
                          <div className={`finance-status-chip ${status}`}>{getFinanceStatusLabel(status, t)}</div>
                        </div>
                      </div>

                      {(amount || showUnsettled) && <div className="finance-record-metrics">
                        {amount && <div className="metric-card finance-record-metric">
                          <div className="metric-label">{t(amount.label)}</div>
                          <div className="metric-value finance-record-amount">{formatFinanceValue(amount.value, language, record.currency)}</div>
                        </div>}
                        {showUnsettled && <div className="metric-card finance-record-metric">
                          <div className="metric-label">{t('finance.statusOverpaid')}</div>
                          <div className="metric-value">{formatFinanceValue(record.balanceValue, language, record.currency)}</div>
                        </div>}
                      </div>}

                      {hasMeta && (
                        <div className="finance-meta-card">
                          {record.dueDateText && (
                            <div className="finance-meta-row">
                              <span>{t('finance.labelDueDate')}</span>
                              <strong>{record.dueDateText}</strong>
                            </div>
                          )}
                          {record.paidDateText && (
                            <div className="finance-meta-row">
                              <span>{t('finance.labelPaidDate')}</span>
                              <strong>{record.paidDateText}</strong>
                            </div>
                          )}
                        </div>
                      )}

                      {account && (
                        <button
                          type="button"
                          className="finance-account-card"
                          onClick={() => void handleCopyAccount(record)}
                        >
                          <span className="finance-account-head"><span className="finance-account-label">{t('finance.labelAccount')}</span>
                            <span className="finance-account-copy">{t('finance.copyAccount')}</span></span>
                          <span className="finance-account-value">{formatFinanceAccount(record.accountText)}</span>
                        </button>
                      )}

                      <div className="finance-record-actions">
                        <button type="button" className="finance-action-btn" onClick={() => void handleCopyDetails(record)}>
                          {t('finance.copyDetails')}
                        </button>
                        {status === 'due' && <button type="button" className="finance-action-btn" onClick={() => setQrOpen(true)}>
                          {t('finance.paymentQr')}
                        </button>}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>

          <div className={`finance-notice-card ${noticeOpen ? 'is-open' : ''}`}>
            <button
              type="button"
              className="finance-notice-toggle"
              onClick={() => setNoticeOpen((prev) => !prev)}
              aria-expanded={noticeOpen}
            >
              <span className="finance-notice-icon">i</span>
              <span className="finance-notice-copy">
                <span className="finance-notice-title">{t('finance.noticeTitle')}</span>
                <span className="finance-notice-date">{noticeDateText}</span>
              </span>
              <span className={`finance-notice-chevron ${noticeOpen ? 'open' : ''}`}><Ic n="chevR" /></span>
            </button>

            {noticeOpen && (
              <div className="finance-notice-content">
                <p>{noticeMain}</p>
                <p>{t('finance.noticeOverpaid')}</p>
                <p>{t('finance.noticeAssignments')}</p>
                <p>{t('finance.noticeContact')}</p>
                <p>{t('finance.copyAccountWarning')}</p>
              </div>
            )}
          </div>
        </>
      )}
      {qrOpen && <Sheet title={t('finance.paymentQr')} onClose={() => setQrOpen(false)}>
        <p>{t('finance.paymentQrSteps')}</p>
        <a className="secondary-btn" href="https://usosweb.zut.edu.pl/" target="_blank" rel="noopener noreferrer">{t('finance.openUsosweb')}</a>
      </Sheet>}
    </section>
  );
}

interface InfoScreenProps {
  session: SessionData | null;
  studies: Study[];
  activeStudyId: string | null;
  updateActiveStudy: (studyId: string | null) => void;
  studentPhotoBlobUrl: string | null;
  studentPhotoError: boolean;
  t: TranslateFn;
  infoLoading: boolean;
  details: StudyDetails | null;
  history: StudyHistoryItem[];
  els: ElsCard | null;
  calendarEvents: CalendarEvent[];
  credits: CreditSummary | null;
  onRefresh: () => void;
}

export function InfoScreen({
  session, studies, activeStudyId, updateActiveStudy, studentPhotoBlobUrl, studentPhotoError,
  t, infoLoading, details, history, els, calendarEvents, credits, onRefresh,
}: InfoScreenProps) {
  const hasSideColumn = !!session || studies.length > 0;
  const showSkeleton = infoLoading && !details && history.length === 0 && !els && calendarEvents.length === 0;
  const revealRef = useLoadingReveal<HTMLDivElement>(showSkeleton);
  const row = (label: string, value: string, className = '') => <div className="info-row" key={label}><div className="info-row-label">{label}</div><div className={`info-row-value ${className}`}>{value || '–'}</div></div>;
  return <section className={`screen info-screen${hasSideColumn ? '' : ' info-screen-full'}`} aria-busy={infoLoading}>
    {hasSideColumn && <aside className="info-side">
      {session && <div className="info-profile-card">
        {studentPhotoBlobUrl && !studentPhotoError ? <img src={studentPhotoBlobUrl} alt={t('info.photoAlt')} className="info-profile-photo" /> : <div className="info-profile-fallback">{initials(session.username || 'S')}</div>}
        <div className="info-profile-meta"><div className="info-profile-eyebrow">{t('screen.info')}</div><div className="info-profile-name">{session.username || t('info.studentNameFallback')}</div><div className="info-profile-id">{t('info.detailAlbum')}: {details?.album || session.userId || '–'}</div></div>
        <button className="icon-btn info-refresh-btn" onClick={onRefresh} disabled={infoLoading} aria-label={t('plan.refresh')} title={t('plan.refresh')}><Ic n="refresh" /></button>
      </div>}
      {studies.length > 0 && <label className="field-label info-study-select">{t('info.studyField')}<Select value={activeStudyId ?? ''} onChange={(event) => updateActiveStudy(event.target.value || null)}>{studies.map((study) => <option key={study.przynaleznoscId} value={study.przynaleznoscId}>{study.label}</option>)}</Select></label>}
    </aside>}
    {showSkeleton ? <InfoMainLoadingSkeleton /> : <div className="info-main" ref={revealRef}>
      {credits && (credits.programmeUsed !== null || credits.overallUsed !== null) && <div className="info-card ects-card"><div className="info-card-head">{t('info.ectsProgress')}</div>
        {row(t('info.ectsProgramme'), `${formatNullableNumber(credits.programmeUsed)} ECTS`)}
        {row(t('info.ectsOverall'), `${formatNullableNumber(credits.overallUsed)} ECTS`)}
      </div>}
      {els && <div className="info-card"><div className="info-card-head">{t('info.elsTitle')}</div>
        {row(t('info.detailStatus'), t(els.isActive ? 'info.elsActive' : 'info.elsInactive'), els.isActive ? 'status-success' : 'status-danger')}
        {row(t('info.elsExpires'), els.expirationDate)}
        {row(t('info.elsNumber'), els.id)}
      </div>}
      {details && <div className="info-card"><div className="info-card-head">{t('info.currentStudies')}</div>
        {([{ l: t('info.detailAlbum'), v: details.album }, { l: t('info.detailField'), v: details.kierunek }, { l: t('info.detailStatus'), v: details.status }, { l: t('info.detailFaculty'), v: details.wydzial }, { l: t('info.detailForm'), v: details.forma }, { l: t('info.detailLevel'), v: details.poziom }, { l: t('info.detailSpecialty'), v: details.specjalnosc }, { l: t('info.detailSpecialization'), v: details.specjalizacja }].filter((item) => item.v)).map((item) => row(item.l, item.v))}
        <div className="info-study-term">{details.rokAkademicki && <span>{t('info.detailYear')}: <strong>{details.rokAkademicki}</strong></span>}{details.semestrLabel && <span>{t('info.detailSem')}: <strong>{details.semestrLabel}</strong></span>}</div>
      </div>}
      {history.length > 0 && <div className="info-card info-history-card"><div className="info-card-head"><Ic n="grade" />{t('info.studyHistory')}</div>{history.map((item, index) => <div key={index} className="history-row"><span className="history-label">{item.label}</span><span className="history-status">{item.status}</span></div>)}</div>}
      {calendarEvents.length > 0 && <details className="info-calendar"><summary>{t('info.calendarTitle')}</summary>{calendarEvents.map((event) => <div className="history-row" key={event.id}><div><div className="history-label">{event.name}</div><div className="history-status">{event.startDate === event.endDate ? event.startDate : `${event.startDate} – ${event.endDate}`}</div></div>{event.isDayOff && <span className="status-success">{t('info.dayOff')}</span>}</div>)}</details>}
      {!infoLoading && !details && !els && !credits && <div className="empty-state"><Ic n="user" /><p>{t('info.empty')}</p></div>}
    </div>}
  </section>;
}
