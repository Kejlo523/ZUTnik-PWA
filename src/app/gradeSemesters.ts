import type { Grade, GradeSemesterSection, PlanResult, SemesterGrades } from '../types';
import type { GroupedGradeView } from './viewTypes';
import { extractGradeBaseSubject, gradeMatchesHiddenPlanFilter, isFinalGradeType, planSubjectFilterSubject } from './helpers';
import { normalizePlanFilterString } from '../planFilters';

export function availableGradeSemesters(snapshot: SemesterGrades | null, today: string): SemesterGrades {
  const current = snapshot?.current ?? null;
  const previous = snapshot?.previous ?? null;
  if (current && current.end < today) return { current: null, previous: current };
  return { current, previous };
}

export function currentGradePlaceholders(
  term: GradeSemesterSection | null, grades: Grade[], filters: PlanResult['subjectFilters'], hiddenKeys: string[],
): Grade[] {
  const normalized = (name: string) => normalizePlanFilterString(extractGradeBaseSubject(name));
  const visible = new Set(grades.map((grade) => normalized(grade.subjectName)));
  const courseIds = new Set(grades.map((grade) => grade.courseId));
  const hidden = new Set(hiddenKeys);
  const hiddenFilters = filters.filter((item) => hidden.has(item.key));
  const rows: Grade[] = [];
  function add(name: string, courseId?: string) {
    const key = normalized(name);
    if (!key || visible.has(key) || (courseId && courseIds.has(courseId))) return;
    const row: Grade = { subjectName: name, courseId, grade: '', weight: 0, type: '', teacher: '', date: '' };
    if (courseId && hiddenFilters.some((item) => gradeMatchesHiddenPlanFilter(row, item))) return;
    visible.add(key);
    rows.push(row);
  }
  for (const course of term?.courses ?? []) add(course.name, course.id);
  for (const item of filters) if (item.key && !hidden.has(item.key)) add(planSubjectFilterSubject(item));
  return rows;
}

export function groupGradeRows(grades: Grade[], placeholders: Grade[] = []): GroupedGradeView[] {
  const grouped = new Map<string, GroupedGradeView>();
  for (const grade of grades) {
    const subject = extractGradeBaseSubject(grade.subjectName);
    if (!subject) continue;
    const group = grouped.get(subject) ?? { subject, finalGradeItem: null, finalGrade: '', ects: 0, items: [] };
    if (!group.finalGradeItem && isFinalGradeType(grade.type, grade.subjectName)) {
      group.finalGradeItem = grade;
      group.finalGrade = grade.grade;
    } else group.items.push(grade);
    group.ects = Math.max(group.ects, grade.weight);
    grouped.set(subject, group);
  }
  for (const placeholder of placeholders) {
    const subject = extractGradeBaseSubject(placeholder.subjectName);
    if (!grouped.has(subject)) grouped.set(subject, {
      subject, finalGradeItem: null, finalGrade: '', ects: 0, items: [], emptyFromPlanFilter: true,
    });
  }
  for (const group of grouped.values()) {
    group.items.sort((a, b) => Number(!isFinalGradeType(a.type, a.subjectName)) - Number(!isFinalGradeType(b.type, b.subjectName))
      || a.type.localeCompare(b.type, 'pl'));
  }
  return [...grouped.values()].sort((a, b) => a.subject.localeCompare(b.subject, 'pl'));
}
