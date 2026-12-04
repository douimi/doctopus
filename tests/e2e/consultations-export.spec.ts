import fs from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import * as XLSX from 'xlsx';
import { eq } from 'drizzle-orm';
import { dbAdmin } from '@/db/client';
import { patients } from '@/db/schema';
import { closeDb } from './helpers/invite';
import { seedAuthedTenant, type AuthedUser } from '../fixtures/auth-users';
import { seedPatient } from '../fixtures/patients';
import { seedAppointment } from '../fixtures/appointments';
import { seedConsultation } from '../fixtures/consultations';

test.afterAll(async () => {
  await closeDb();
});

async function signInAs(page: Page, user: AuthedUser) {
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Mot de passe').fill('Realtime-test-password-42!');
  await page.getByRole('button', { name: /Se connecter/ }).click();
  await page.waitForURL('**/today');
}

test('doctor exports consultations to Excel; assistants cannot', async ({ browser }) => {
  test.setTimeout(90_000);
  const t = await seedAuthedTenant(`exp-${Date.now()}`);
  const p = await seedPatient(t.tenantId, { lastName: 'Excel', firstName: 'Karima' });
  await dbAdmin().update(patients).set({ coverageType: 'cnss', coverageId: '998877' }).where(eq(patients.id, p.id));
  const at = new Date('2026-11-15T10:00:00Z');
  const ap = await seedAppointment(t.tenantId, p.id, t.assistant.id, { status: 'done', kind: 'walkin', scheduledAt: null });
  await seedConsultation(t.tenantId, ap.id, p.id, t.doctor.id, {
    consultedAt: at,
    isFinalized: true,
    finalizedAt: at,
    diagnosis: 'Lombalgie',
    priceMad: '350.00',
    paymentStatus: 'paid',
    paymentMethod: 'especes',
    paidAt: at,
    paidBy: t.assistant.id,
  });

  const doctor = await (await browser.newContext({ acceptDownloads: true })).newPage();
  await signInAs(doctor, t.doctor);
  await doctor.goto('/consultations');
  await doctor.getByRole('button', { name: 'Exporter Excel' }).click();
  const dialog = doctor.getByRole('dialog', { name: 'Exporter les consultations' });
  await dialog.getByLabel('Du', { exact: true }).fill('2026-11-01');
  await dialog.getByLabel('Au', { exact: true }).fill('2026-11-30');
  const [download] = await Promise.all([
    doctor.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Télécharger' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('doctopus-consultations_2026-11-01_2026-11-30.xlsx');
  const wb = XLSX.read(fs.readFileSync((await download.path())!), { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets['Consultations']!, { defval: null });
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    Nom: 'Excel',
    'Couverture / assurance': 'CNSS',
    'N° immatriculation / adhérent': '998877',
    'Prix (MAD)': 350,
    'Mode de paiement': 'Espèces',
    Diagnostic: 'Lombalgie',
  });
  await expect(doctor.getByText('Export Excel téléchargé')).toBeVisible();

  // The export is recorded in the audit log.
  await doctor.goto('/settings/audit');
  await expect(doctor.getByText('Export Excel des consultations')).toBeVisible();

  // Assistants are redirected, never served a file.
  const assistant = await (await browser.newContext()).newPage();
  await signInAs(assistant, t.assistant);
  const res = await assistant.request.get('/api/consultations/export?from=2026-11-01&to=2026-11-30', {
    maxRedirects: 0,
  });
  expect(res.status()).toBe(307);
  expect(res.headers()['content-type'] ?? '').not.toContain('spreadsheet');
});
