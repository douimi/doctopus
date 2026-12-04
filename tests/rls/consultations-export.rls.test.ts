import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { dbAdmin } from '@/db/client';
import { patients } from '@/db/schema';
import { loadConsultationsForExport } from '@/lib/exports/consultations-query';
import { dayRangeBoundsUtc } from '@/lib/time';
import { seedTenant } from '../fixtures/tenants';
import { seedPatient } from '../fixtures/patients';
import { seedAppointment } from '../fixtures/appointments';
import { seedConsultation, seedVitals } from '../fixtures/consultations';
import { seedPrescription, seedPrescriptionItem } from '../fixtures/prescriptions';
import { registerDbCleanup } from './setup';

registerDbCleanup();

describe('Consultations export query', () => {
  it('returns the period’s consultations with coverage, payment, vitals and prescription — never another cabinet’s', async () => {
    const a = await seedTenant('exp-a');
    const b = await seedTenant('exp-b');
    const pa = await seedPatient(a.tenantId, { lastName: 'Export', firstName: 'Alpha' });
    await dbAdmin().update(patients).set({ coverageType: 'cnops', coverageId: 'CN-42' }).where(eq(patients.id, pa.id));

    const inside = new Date('2026-11-10T09:00:00Z');
    const outside = new Date('2026-12-02T09:00:00Z');
    const ap1 = await seedAppointment(a.tenantId, pa.id, a.assistantId, { status: 'done', kind: 'walkin', scheduledAt: null });
    const c1 = await seedConsultation(a.tenantId, ap1.id, pa.id, a.doctorId, {
      consultedAt: inside,
      isFinalized: true,
      finalizedAt: inside,
      diagnosis: 'Angine',
      paymentStatus: 'paid',
      paymentMethod: 'carte',
      paidAt: inside,
      paidBy: a.assistantId,
    });
    await seedVitals(a.tenantId, c1.id, { bpSystolic: 130, bpDiastolic: 85 });
    const rx = await seedPrescription(a.tenantId, c1.id, pa.id, a.doctorId);
    await seedPrescriptionItem(a.tenantId, rx.id, { position: 0, medicationLabelSnapshot: 'Paracétamol 1 g' });
    await seedPrescriptionItem(a.tenantId, rx.id, { position: 1, medicationLabelSnapshot: 'Ibuprofène 400 mg' });

    const ap2 = await seedAppointment(a.tenantId, pa.id, a.assistantId, { status: 'done', kind: 'walkin', scheduledAt: null });
    await seedConsultation(a.tenantId, ap2.id, pa.id, a.doctorId, { consultedAt: outside });

    const pb = await seedPatient(b.tenantId);
    const apb = await seedAppointment(b.tenantId, pb.id, b.assistantId, { status: 'done', kind: 'walkin', scheduledAt: null });
    await seedConsultation(b.tenantId, apb.id, pb.id, b.doctorId, { consultedAt: inside });

    const rows = await loadConsultationsForExport(a.tenantId, dayRangeBoundsUtc('2026-11-01', '2026-11-30')!);
    expect(rows).toHaveLength(1);
    const r = rows[0]!;
    expect(r.patient).toMatchObject({ lastName: 'Export', coverageType: 'cnops', coverageId: 'CN-42' });
    expect(r.priceMad).toBe(300);
    expect(r.paymentMethod).toBe('carte');
    expect(r.paidByName).toContain('Asst');
    expect(r.clinical.diagnosis).toBe('Angine');
    expect(r.clinical.bpSystolic).toBe(130);
    expect(r.clinical.prescription).toBe('Paracétamol 1 g\nIbuprofène 400 mg');
  });
});
