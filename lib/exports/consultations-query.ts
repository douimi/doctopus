import 'server-only';
import { sql } from 'drizzle-orm';
import { withTenantTx } from '@/db/with-tenant';
import type { StatsPeriod } from '@/lib/time';
import type { ExportRow } from './consultations-workbook';

/** Hard cap so one click can't build a multi-hundred-MB workbook. */
export const EXPORT_MAX_ROWS = 20_000;

type Raw = {
  id: string;
  consulted_at: Date | string;
  is_finalized: boolean;
  finalized_at: Date | string | null;
  parent_consulted_at: Date | string | null;
  motif: string | null;
  history_notes: string | null;
  exam_notes: string | null;
  diagnosis: string | null;
  follow_up_notes: string | null;
  price_mad: string | null;
  is_free: boolean;
  payment_status: 'awaiting' | 'paid' | 'free';
  payment_method: string | null;
  paid_at: Date | string | null;
  paid_by_name: string | null;
  payment_note: string | null;
  doctor_name: string;
  appointment_kind: 'scheduled' | 'walkin' | null;
  last_name: string;
  first_name: string;
  gender: 'm' | 'f';
  date_of_birth: string | null;
  cin: string | null;
  phone: string | null;
  address: string | null;
  coverage_type: string | null;
  coverage_id: string | null;
  weight_kg: string | null;
  height_cm: string | null;
  temperature_c: string | null;
  bp_systolic: number | null;
  bp_diastolic: number | null;
  heart_rate: number | null;
  vitals_notes: string | null;
  prescription: string | null;
};

const asDate = (v: Date | string | null): Date | null => (v === null ? null : v instanceof Date ? v : new Date(v));
const asNum = (v: string | number | null): number | null => (v === null || v === '' ? null : Number(v));

/**
 * Every consultation of the cabinet whose consulted_at falls in `period`,
 * with patient, coverage, payment, vitals and prescription — tenant-scoped
 * by RLS (withTenantTx). Returns at most EXPORT_MAX_ROWS + 1 rows so the
 * caller can tell the cap was hit.
 */
export async function loadConsultationsForExport(tenantId: string, period: StatsPeriod): Promise<ExportRow[]> {
  const rows = await withTenantTx(tenantId, (tx) =>
    tx.execute<Raw>(sql`
      SELECT c.id, c.consulted_at, c.is_finalized, c.finalized_at,
             par.consulted_at AS parent_consulted_at,
             c.motif, c.history_notes, c.exam_notes, c.diagnosis, c.follow_up_notes,
             c.price_mad, c.is_free, c.payment_status, c.payment_method, c.paid_at,
             pb.full_name AS paid_by_name, c.payment_note,
             d.full_name AS doctor_name,
             a.kind AS appointment_kind,
             p.last_name, p.first_name, p.gender, p.date_of_birth::text AS date_of_birth,
             p.cin, p.phone, p.address, p.coverage_type, p.coverage_id,
             v.weight_kg, v.height_cm, v.temperature_c, v.bp_systolic, v.bp_diastolic,
             v.heart_rate, v.notes AS vitals_notes,
             (SELECT string_agg(
                       concat_ws(' — ', pi.medication_label_snapshot, NULLIF(pi.posologie, ''),
                                 NULLIF(pi.duration, ''), NULLIF(pi.quantity, ''),
                                 NULLIF(pi.instructions, '')),
                       E'\n' ORDER BY pr.created_at, pi.position)
                FROM prescriptions pr
                JOIN prescription_items pi ON pi.prescription_id = pr.id
               WHERE pr.consultation_id = c.id) AS prescription
      FROM consultations c
      JOIN patients p ON p.id = c.patient_id
      JOIN user_profiles d ON d.id = c.doctor_id
      LEFT JOIN user_profiles pb ON pb.id = c.paid_by
      LEFT JOIN appointments a ON a.id = c.appointment_id
      LEFT JOIN consultations par ON par.id = c.parent_consultation_id
      LEFT JOIN consultation_vitals v ON v.consultation_id = c.id
      WHERE c.consulted_at >= ${period.startUtc.toISOString()}::timestamptz
        AND c.consulted_at < ${period.endUtc.toISOString()}::timestamptz
      ORDER BY c.consulted_at, c.id
      LIMIT ${EXPORT_MAX_ROWS + 1}
    `),
  );

  return rows.map((r) => ({
    consultedAt: asDate(r.consulted_at)!,
    isFinalized: r.is_finalized,
    finalizedAt: asDate(r.finalized_at),
    isFollowUp: r.parent_consulted_at !== null,
    parentConsultedAt: asDate(r.parent_consulted_at),
    appointmentKind: r.appointment_kind,
    doctorName: r.doctor_name,
    patient: {
      lastName: r.last_name,
      firstName: r.first_name,
      gender: r.gender,
      dateOfBirth: r.date_of_birth,
      cin: r.cin,
      phone: r.phone,
      address: r.address,
      coverageType: r.coverage_type,
      coverageId: r.coverage_id,
    },
    priceMad: asNum(r.price_mad),
    isFree: r.is_free,
    paymentStatus: r.payment_status,
    paymentMethod: r.payment_method,
    paidAt: asDate(r.paid_at),
    paidByName: r.paid_by_name,
    paymentNote: r.payment_note,
    clinical: {
      motif: r.motif,
      historyNotes: r.history_notes,
      examNotes: r.exam_notes,
      diagnosis: r.diagnosis,
      followUpNotes: r.follow_up_notes,
      weightKg: asNum(r.weight_kg),
      heightCm: asNum(r.height_cm),
      temperatureC: asNum(r.temperature_c),
      bpSystolic: r.bp_systolic,
      bpDiastolic: r.bp_diastolic,
      heartRate: r.heart_rate,
      vitalsNotes: r.vitals_notes,
      prescription: r.prescription,
    },
  }));
}
