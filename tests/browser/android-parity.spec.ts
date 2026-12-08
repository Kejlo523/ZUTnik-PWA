import { expect, test, type Page } from '@playwright/test';
import { fixture } from './fixtures';

async function openMore(page: Page, name: string) {
  await page.getByRole('button', { name: 'Więcej', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name, exact: true }).click();
}

test('displays the Android mark and one outstanding amount per corrected installment', async ({ page }) => {
  await fixture(page);
  await page.setViewportSize({ width: 393, height: 852 });
  await page.route('**/api/usos/finance', (route) => route.fulfill({ json: { records: [0, 1, 2].map((index) => ({
    recordId: `payment-${index}`, kind: 'payment', currency: 'PLN', status: 'due',
    title: 'Rata za powtarzanie', amountText: '140.00', amountValue: 140,
    balanceText: '-140.00', balanceValue: -140, accountText: '00123456789012345678901234',
    dueDateText: '2026-12-31', paidText: null, paidValue: 0, paidDateText: null,
  })) } }));
  await page.goto('');
  await openMore(page, 'Ustawienia');
  await page.getByLabel('Motyw').selectOption('light');
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  const mark = page.locator('.home-hero-logo');
  await expect(mark).toBeVisible();
  expect(await mark.evaluate(async (element: HTMLImageElement) => {
    await element.decode();
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d')!;
    context.drawImage(element, 0, 0);
    return context.getImageData(0, 0, 1, 1).data[3];
  })).toBe(0);
  await page.locator('.home-hero-card').screenshot({ path: 'test-results/android-parity-header.png' });

  await openMore(page, 'Finanse');
  await expect(page.locator('.finance-summary-grid .metric-value').first()).toHaveText('420,00 zł');
  const first = page.locator('.finance-record-card').first();
  await expect(first.locator('.finance-record-metrics .metric-value')).toHaveText(['140,00 zł']);
  await expect(first.getByText('Pozostało do zapłaty')).toBeVisible();
  await page.screenshot({ path: 'test-results/android-parity-finance.png' });
  await first.getByRole('button', { name: 'Kod QR w USOSweb' }).click();
  await expect(page.getByRole('link', { name: 'Otwórz USOSweb' })).toHaveAttribute('href', 'https://usosweb.zut.edu.pl/');
});

test('keeps ungraded current enrolments and an expandable previous semester offline', async ({ page, context }) => {
  await fixture(page);
  const ownGrade = { subjectName: 'Sieci', courseId: 'NET', grade: '4', type: 'Ocena końcowa', weight: 5, teacher: '', date: '2026-11-15', examId: 'net-1' };
  const oldGrade = { subjectName: 'Algorytmy', courseId: 'ALG', grade: '3.5', type: 'Ocena końcowa', weight: 4, teacher: '', date: '2026-11-28' };
  await page.route('**/api/usos/grades', (route) => route.fulfill({ json: {
    current: { id: 'Z', start: '2026-09-28', end: '2027-02-28', courses: [{ id: 'ALG', name: 'Algorytmy' }], grades: [ownGrade] },
    previous: { id: 'L', start: '2026-03-01', end: '2026-09-27', courses: [], grades: [oldGrade] },
  } }));
  await page.route('**/api/usos/grades/distribution', (route) => route.fulfill({ json: { distribution: [{ grade: '4', percentage: 32.5 }, { grade: '5', percentage: 67.5 }] } }));
  await page.goto('');
  const grades = page.locator('.primary-navigation').getByRole('button', { name: 'Oceny', exact: true });
  await grades.click();
  await expect(page.locator('.grade-group.is-empty-from-plan').first()).toContainText('Algorytmy');
  await expect(page.locator('.grades-header-wrapper .metric-value').first()).toHaveText('4,00');
  const showPrevious = page.getByRole('button', { name: 'Pokaż oceny z poprzedniego semestru' });
  await expect(page.locator('#grades-archive')).toBeHidden();
  await showPrevious.click();
  await expect(page.locator('#grades-archive')).toContainText('3.5');
  await page.getByRole('button', { name: 'Rozkład ocen' }).click();
  await expect(page.getByRole('dialog').getByText('32,5%')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await openMore(page, 'Ustawienia');
  await page.getByRole('checkbox', { name: 'Grupowanie ocen' }).uncheck();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await context.setOffline(true);
  await grades.click();
  await expect(page.locator('.grade-row-flat').filter({ hasText: 'Algorytmy' })).toContainText('Brak ocen');
  await showPrevious.click();
  await expect(page.locator('#grades-archive')).toContainText('3.5');
});

test('full sync can be retried after failure', async ({ page }) => {
  await fixture(page);
  let attempts = 0;
  await page.route('**/api/usos/timetable/catalog', (route) => {
    if (route.request().postDataJSON().force && ++attempts === 1) return route.fulfill({ status: 503, json: { error: 'test' } });
    return route.fallback();
  });
  await page.goto('');
  await openMore(page, 'Ustawienia');
  const fullSync = page.getByRole('button', { name: 'Wymuś pełną synchronizację planu' });
  await fullSync.click();
  await expect(page.locator('.toast')).toContainText('Spróbuj ponownie');
  await fullSync.click();
  await expect(page.locator('.toast')).toContainText('Plan zsynchronizowany');
  await fullSync.click();
  await expect(page.locator('.toast')).toContainText('Pełna synchronizacja będzie dostępna');
  expect(attempts).toBe(2);

});

test('album is first and can be saved and opened without suggestions', async ({ page }) => {
  const requests = await fixture(page);
  const albumWeeks: string[] = [];
  await page.route('**/api/usos/timetable/week', (route) => {
    const { category, query } = route.request().postDataJSON();
    if (category === 'album' && query) albumWeeks.push(query);
    return route.fallback();
  });
  await page.goto('');
  const nav = page.locator('.primary-navigation');
  await nav.getByRole('button', { name: 'Plan', exact: true }).click();
  await page.getByRole('button', { name: 'Szukaj w planie', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Szukaj w planie' });
  await expect(dialog.locator('option').first()).toHaveAttribute('value', 'album');
  await expect(dialog.getByLabel('Kategoria')).toHaveValue('album');
  const save = dialog.getByRole('button', { name: 'Zapisz skrót', exact: true });
  await expect(save).toBeDisabled();
  await dialog.getByRole('textbox', { name: 'Numer albumu' }).fill('0012345');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(dialog.getByRole('button', { name: 'Usuń skrót', exact: true })).toBeVisible();
  expect(albumWeeks).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  await nav.getByRole('button', { name: 'Start', exact: true }).click();
  await page.reload();
  await page.getByRole('button', { name: 'Numer albumu 0012345', exact: true }).click();
  await expect.poll(() => albumWeeks[0]).toBe('0012345');
  await expect(page.getByRole('dialog', { name: 'Szukaj w planie' })).toHaveCount(0);
  await expect(page.locator('.plan-filter-chip-label')).toHaveText('0012345');

  await page.getByRole('button', { name: 'Szukaj w planie', exact: true }).click();
  await dialog.getByRole('button', { name: 'Usuń skrót', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Zapisz skrót', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Szukaj', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(requests.some((path) => path.endsWith('/timetable/suggest'))).toBe(false);
});
