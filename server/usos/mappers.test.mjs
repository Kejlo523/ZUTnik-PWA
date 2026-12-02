import assert from 'node:assert/strict';
import {
  mapCourseTests,
  mapCreditSummary,
  mapFinanceRecords,
  academicTermDates,
  mapGradeSection,
  mapGradeDistribution,
  selectGradeTerms,
  mapGrades,
  mapInfoPayload,
  mapNewsItems,
  mapSemesters,
  mapStudentProgramme,
  mapSurveyItems,
  missingRequiredScopes,
  sanitizeHtml,
} from './mappers.mjs';

function test(name, fn) {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    console.error(`not ok - ${name}`);
    throw error;
  }
}

test('validates required OAuth scopes exactly', () => {
  assert.deepEqual(missingRequiredScopes('studies|grades|payments|cards|photo|crstests|offline_access'), []);
  assert.deepEqual(missingRequiredScopes('studies|grades|photo'), ['payments', 'cards', 'crstests', 'offline_access']);
});

test('maps student programme id separately from programme id', () => {
  const programme = mapStudentProgramme({
    id: 'SP-123',
    programme: {
      id: 'PRG-456',
      name: { pl: 'Informatyka' },
      faculty: { id: 'WI', name: { pl: 'Wydzial Informatyki' } },
      mode_of_studies: { pl: 'Stacjonarne' },
      level_of_studies: { pl: 'I stopien' },
    },
    status: 'active',
    admission_date: '2024-10-01',
    is_primary: true,
  });

  assert.equal(programme.studentProgrammeId, 'SP-123');
  assert.equal(programme.programmeId, 'PRG-456');
  assert.equal(programme.name, 'Informatyka');
  assert.equal(programme.facultyId, 'WI');
  assert.equal(programme.statusLabel, 'Aktywny');
});

test('sorts semesters chronologically with newest last', () => {
  const semesters = mapSemesters({
    terms: [
      { id: '2024Z', name: { pl: 'Semestr zimowy 2024/25' }, start_date: '2024-10-01' },
      { id: '2023L', name: { pl: 'Semestr letni 2023/24' }, start_date: '2024-02-19' },
      { id: '2024L', name: { pl: 'Semestr letni 2024/25' }, start_date: '2025-02-17', is_active: true },
    ],
  });

  assert.deepEqual(semesters.map((semester) => semester.listaSemestrowId), ['2023L', '2024Z', '2024L']);
  assert.equal(semesters.at(-1)?.status, 'Aktywny');
});

test('maps grades and ignores empty activity grades', () => {
  const grades = mapGrades({
    termId: '2024Z',
    coursesResponse: {
      course_editions: {
        '2024Z': [
          { course_id: 'ALG', course_name: { pl: 'Algebra' }, term_id: '2024Z' },
          { course_id: 'ALG-CW', course_name: { pl: 'Algebra' }, term_id: '2024Z' },
          { course_id: 'MTH', course_name: { pl: 'Matematyka' }, term_id: '2024Z' },
          { course_id: 'PHY', course_name: { pl: 'Fizyka' }, term_id: '2024Z' },
          { course_id: 'PHY-CW', course_name: { pl: 'Fizyka' }, term_id: '2024Z' },
        ],
      },
    },
    ectsResponse: {
      '2024Z': { ALG: '5', 'ALG-CW': '5', MTH: '4', PHY: '3', 'PHY-CW': '3' },
    },
    gradesResponse: {
      '2024Z': {
        ALG: {
          course_grades: [{ value_symbol: '4.5', date_acquisition: '2025-01-30 10:00:00' }],
          course_units_grades: {
            ALG_C: [{ value_symbol: 'zal' }],
          },
        },
        'ALG-CW': {
          course_grades: [],
        },
        PHY: {
          course_grades: [],
        },
        'PHY-CW': {
          course_grades: [],
        },
      },
    },
  });

  assert.equal(grades.length, 2);
  assert.deepEqual(grades.map((grade) => grade.subjectName), ['Algebra', 'Algebra']);
  assert.equal(grades[0].type, 'Ocena końcowa');
  assert.equal(grades[1].type, 'Zaliczenie');
});

test('maps course-user grade fallback when terms2 has no grade rows', () => {
  const grades = mapGrades({
    termId: '2024Z',
    coursesResponse: {
      course_editions: {
        '2024Z': [
          {
            course_id: 'ALG',
            course_name: { pl: 'Algebra' },
            grades: [{ value_symbol: '5.0', date_acquisition: '2025-01-30 10:00:00' }],
          },
        ],
      },
    },
    ectsResponse: {},
    gradesResponse: { '2024Z': {} },
  });

  assert.equal(grades.length, 1);
  assert.equal(grades[0].subjectName, 'Algebra');
  assert.equal(grades[0].grade, '5.0');
  assert.equal(grades[0].type, 'Ocena końcowa');
});

test('maps account-level grades with activity labels only for real grades', () => {
  const grades = mapGrades({
    coursesResponse: {
      terms: [{ id: '2025L' }],
      course_editions: {
        '2025L': [
          { course_id: 'GRAF-CW', course_name: { pl: 'Grafika i wizualizacja' }, term_id: '2025L' },
          { course_id: 'GRAF-LB', course_name: { pl: 'Grafika i wizualizacja' }, term_id: '2025L' },
          { course_id: 'GRAF-WK', course_name: { pl: 'Grafika i wizualizacja' }, term_id: '2025L' },
        ],
      },
    },
    ectsResponse: {
      '2025L': { 'GRAF-CW': '4', 'GRAF-LB': '4', 'GRAF-WK': '4' },
    },
    gradesResponse: {
      '2025L': {
        'GRAF-CW': {
          course_grades: {
            1: { value_symbol: '3.5', date_acquisition: '2026-06-01 12:00:00' },
            2: { value_symbol: '' },
          },
        },
        'GRAF-LB': {
          course_grades: [],
        },
        'GRAF-WK': {
          course_grades: [],
        },
      },
    },
  });

  assert.equal(grades.length, 1);
  assert.equal(grades[0].type, 'Ćwiczenia');
  assert.equal(grades[0].grade, '3.5');
});

test('keeps account-level grades scoped to selected terms', () => {
  const grades = mapGrades({
    termIds: ['2025L'],
    coursesResponse: {
      terms: [{ id: '2024Z' }, { id: '2025L' }],
      course_editions: {
        '2024Z': [
          { course_id: 'OLD-WK', course_name: { pl: 'Stary przedmiot' }, term_id: '2024Z' },
        ],
        '2025L': [
          { course_id: 'NEW-WK', course_name: { pl: 'Aktualny przedmiot' }, term_id: '2025L' },
        ],
      },
    },
    ectsResponse: {},
    gradesResponse: {
      '2024Z': {
        'OLD-WK': { course_grades: { 1: { value_symbol: '5' } } },
      },
      '2025L': {
        'NEW-WK': { course_grades: { 1: { value_symbol: '' } } },
      },
    },
  });

  assert.deepEqual(grades, []);
});

test('uses confirmed ZUT settlement math, account remittances and object currencies', () => {
  const payments = Array.from({ length: 3 }, (_, i) => ({
    id: String(i), description: { pl: 'Rata za powtarzanie' },
    saldo_amount: '-139.00', total_amount: '1.00',
    currency: { id: 'PLN', name: { pl: 'PLN' } }, payment_deadline: '2026-11-30',
    account_number: '1234567890',
  }));
  const records = mapFinanceRecords([
    ...payments,
    { total_amount: '10', saldo_amount: '10', currency: 'PLN' },
    { total_amount: '20', saldo_amount: '25', currency: 'PLN' },
    { total_amount: '30', saldo_amount: null, currency: 'PLN' },
  ], [{ description: { pl: 'Wpłata' }, amount: '160.00', remaining: '4.20', date: '2026-11-15', currency: { id: 'EUR' } }]);

  assert.deepEqual(records.slice(0, 3).map((record) => record.amountText), ['140.00', '140.00', '140.00']);
  assert.equal(records.slice(0, 3).reduce((sum, record) => sum + record.amountValue, 0), 420);
  assert.equal(records[0].currency, 'PLN');
  assert.equal(records[0].paidValue, 0);
  assert.deepEqual(records.slice(3).map((record) => record.status), ['paid', 'overpaid', 'unknown', 'overpaid']);
  assert.equal(records[4].balanceValue, 5);
  assert.equal(records[6].currency, 'EUR');
  assert.equal(records[6].paidValue, 160);
  assert.equal(records[6].balanceValue, 4.2);
  assert.equal(records[6].paidDateText, '2026-11-15');
  assert.throws(() => mapFinanceRecords({ error: 'down' }), /Invalid USOS finance response/);
});

test('separates repeated courses by semester, including a late archive grade and an ungraded current enrolment', () => {
  const terms = [
    { id: 'old', start_date: '2026-03-01', finish_date: '2026-10-15' },
    { id: 'current', start_date: '2026-10-01', finish_date: '2027-02-28' },
    { id: 'future', start_date: '2027-03-01', finish_date: '2027-09-30' },
  ].map(academicTermDates);
  const { current, previous } = selectGradeTerms(terms, '2026-10-03');
  const courses = { course_editions: {
    old: [{ course_id: 'repeat', course_name: { pl: 'Algorytmy' } }],
    current: [{ course_id: 'repeat', course_name: { pl: 'Algorytmy' } }],
  } };
  const grades = {
    old: { repeat: { course_grades: [{ value_symbol: '3.5', date_modified: '2026-10-03', exam_id: 12 }] } },
    current: {},
  };
  assert.equal(current.id, 'current');
  assert.equal(previous.id, 'old');
  assert.deepEqual(mapGradeSection(current, courses, {}, grades).grades, []);
  assert.deepEqual(mapGradeSection(current, courses, {}, grades).courses, [{ id: 'repeat', name: 'Algorytmy' }]);
  assert.equal(mapGradeSection(previous, courses, {}, grades).grades[0].grade, '3.5');
  assert.equal(mapGradeSection(previous, courses, {}, grades).grades[0].examId, '12');
});

test('keeps zero and fractional percentages from exam reports', () => {
  assert.deepEqual(mapGradeDistribution({ grades_distribution: [
    { grade_symbol: '2', percentage: 0 },
    { grade_symbol: '4.5', percentage: '33,33' },
    { grade_symbol: '5', percentage: 105 },
    { grade_symbol: '3', percentage: null },
  ] }), [{ grade: '2', percentage: 0 }, { grade: '4.5', percentage: 33.33 }]);
});

test('keeps fallback student details visible without programme data', () => {
  const payload = mapInfoPayload({
    user: { studentNumber: '57796' },
    selectedProgramme: null,
    programmes: [],
    cards: [],
    calendarEvents: [],
    activeTerm: null,
  });

  assert.equal(payload.details.album, '57796');
  assert.equal(payload.details.kierunek, '');
  assert.deepEqual(payload.history, []);
});

test('maps ECTS credit summary', () => {
  const summary = mapCreditSummary({
    studentProgrammeId: '130712',
    programmeUsed: '73',
    overallUsed: '91.5',
  });

  assert.equal(summary.studentProgrammeId, '130712');
  assert.equal(summary.programmeUsed, 73);
  assert.equal(summary.overallUsed, 91.5);
});

test('maps and sanitizes surveys to fill', () => {
  const surveys = mapSurveyItems([
    {
      id: 'survey-1',
      survey_type: 'course',
      name: { pl: 'Ankieta zajęć' },
      headline_html: { pl: '<p>Wypełnij <strong>krótko</strong><script>x()</script></p>' },
      end_date: '2026-06-01 12:00:00',
      can_i_fill_out: true,
      group: {
        course_unit: {
          course: { name: { pl: 'Algorytmy' } },
        },
      },
      lecturer: { first_name: 'Jan', last_name: 'Kowalski' },
    },
  ]);

  assert.equal(surveys.length, 1);
  assert.equal(surveys[0].title, 'Ankieta zajęć');
  assert.equal(surveys[0].courseName, 'Algorytmy');
  assert.equal(surveys[0].lecturerName, 'Jan Kowalski');
  assert.equal(surveys[0].headlineHtml.includes('<script'), false);
});

test('maps course test points and grades', () => {
  const tests = mapCourseTests({
    termId: '2025Z',
    tests: [
      {
        id: 'test-1',
        course_edition: { course_id: 'ALG', course_name: { pl: 'Algorytmy' }, term_id: '2025Z' },
        root: { node_id: 'r1', name: { pl: 'Kolokwia' }, type: 'root' },
      },
    ],
    nodeTreesByRootId: {
      r1: {
        node_id: 'r1',
        name: { pl: 'Kolokwia' },
        type: 'root',
        subnodes: [
          { node_id: 'p1', name: { pl: 'Kolokwium 1' }, type: 'task', order: 1, points_max: 20 },
          { node_id: 'g1', name: { pl: 'Ocena' }, type: 'grade', order: 2 },
        ],
      },
    },
    pointsByRootId: {
      r1: [{ node_id: 'p1', points: '17.5', comment: 'OK', last_changed: '2026-01-01 10:00:00' }],
    },
    gradesByRootId: {
      r1: [{ node_id: 'g1', grade: { value_symbol: '4.5' } }],
    },
  });

  assert.equal(tests.length, 1);
  assert.equal(tests[0].courseName, 'Algorytmy');
  assert.equal(tests[0].scores.length, 2);
  assert.equal(tests[0].scores[0].points, 17.5);
  assert.equal(tests[0].scores[1].value, '4.5');
});

test('sanitizes dangerous news HTML', () => {
  const html = sanitizeHtml('<p onclick="x()">Hej <a href="javascript:alert(1)">link</a><script>alert(1)</script><img src="https://usosapi.zut.edu.pl/a.jpg" onerror="x()"></p>');

  assert.equal(html.includes('onclick'), false);
  assert.equal(html.includes('javascript:'), false);
  assert.equal(html.includes('<script'), false);
  assert.equal(html.includes('onerror'), false);
  assert.equal(html.includes('https://usosapi.zut.edu.pl/a.jpg'), true);
});

test('maps and sanitizes USOS news items', () => {
  const items = mapNewsItems({
    items: [
      {
        article: {
          id: 42,
          publication_date: '2026-05-13 12:00:00',
          title: { pl: 'Komunikat' },
          headline_html: { pl: '<p>Krótki <strong>opis</strong></p>' },
          content_html: { pl: '<p>Treść</p><script>alert(1)</script>' },
          image_urls: { '720x405': 'https://usosapi.zut.edu.pl/news.jpg' },
        },
      },
    ],
  });

  assert.equal(items.length, 1);
  assert.equal(items[0].id, 42);
  assert.equal(items[0].title, 'Komunikat');
  assert.equal(items[0].contentHtml.includes('<script'), false);
  assert.equal(items[0].thumbUrl, 'https://usosapi.zut.edu.pl/news.jpg');
});
