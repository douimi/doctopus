import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { buildConsultationsWorkbook, type ExportRow } from '@/lib/exports/consultations-workbook';
import { dayRangeBoundsUtc, parseYmd } from '@/lib/time';

type RowOverrides = Partial<Omit<ExportRow, 'patient'>> & { patient?: Partial<ExportRow['patient']> };

function row(over: RowOverrides = {}): ExportRow {
  const { patient, ...rest } = over;
  return {
    consultedAt: new Date('2026-11-03T09:30:00Z'), // 10:30 in Casablanca (UTC+1)
    isFinalized: true,
    finalizedAt: new Date('2026-11-03T09:50:00Z'),
    isFollowUp: false,
    parentConsultedAt: null,
    appointmentKind: 'walkin',
    doctorName: 'Karim Alaoui',
    priceMad: 300,
    isFree: false,
    paymentStatus: 'paid',
    paymentMethod: 'especes',
    paidAt: new Date('2026-11-03T10:00:00Z'),
    paidByName: 'Salma Tazi',
    paymentNote: null,
    clinical: {
      motif: 'Toux',
      historyNotes: null,
      examNotes: 'Auscultation normale',
      diagnosis: 'Bronchite',
      followUpNotes: null,
      weightKg: 72.5,
      heightCm: 170,
      temperatureC: 37.8,
      bpSystolic: 120,
      bpDiastolic: 80,
      heartRate: 76,
      vitalsNotes: null,
      prescription: 'Amoxicilline 1 g — 1 cp matin et soir — 7 jours',
    },
    ...rest,
    patient: {
      lastName: 'Bennani',
      firstName: 'Ahmed',
      gender: 'm',
      dateOfBirth: '1985-11-04',
      cin: 'BK123456',
      phone: '+212600000001',
      address: null,
      coverageType: 'cnss',
      coverageId: '123456789',
      ...patient,
    },
  };
}

const opts = { cabinetName: 'Cabinet Test', from: '2026-11-01', to: '2026-11-30', includeClinical: true };

function read(buf: Buffer) {
  const wb = XLSX.read(buf, { type: 'buffer' });
  const sheet = wb.Sheets['Consultations']!;
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { raw: true, defval: null });
  return { wb, sheet, rows };
}

describe('consultations workbook', () => {
  const rows: ExportRow[] = [
    row(),
    row({
      paymentStatus: 'awaiting',
      paymentMethod: null,
      paidAt: null,
      paidByName: null,
      priceMad: 450,
      patient: { lastName: 'Tazi', firstName: 'Salma', gender: 'f', coverageType: 'axa_maroc', coverageId: 'AXA-1' },
    }),
    row({
      isFollowUp: true,
      parentConsultedAt: new Date('2026-10-20T10:00:00Z'),
      isFree: true,
      paymentStatus: 'free',
      priceMad: null,
      paymentMethod: null,
      paidAt: null,
      patient: { coverageType: null },
    }),
    row({ isFinalized: false, finalizedAt: null, paymentStatus: 'awaiting', priceMad: null, paymentMethod: null, paidAt: null }),
  ];

  it('writes one row per consultation with French headers and real values', () => {
    const { rows: out } = read(buildConsultationsWorkbook(rows, opts));
    expect(out).toHaveLength(4);
    const first = out[0]!;
    expect(first['Nom']).toBe('Bennani');
    expect(first['Couverture / assurance']).toBe('CNSS');
    expect(first['N° immatriculation / adhérent']).toBe('123456789');
    expect(first['Prix (MAD)']).toBe(300);
    expect(first['Encaissé (MAD)']).toBe(300);
    expect(first['Mode de paiement']).toBe('Espèces');
    expect(first['Statut du paiement']).toBe('Payée');
    expect(first['Âge']).toBe(40); // birthday is the day after
    expect(first['Ordonnance']).toContain('Amoxicilline');

    expect(out[1]!['Couverture / assurance']).toBe('AXA Assurance Maroc');
    expect(out[1]!['Reste à encaisser (MAD)']).toBe(450);
    expect(out[1]!['Facturé (MAD)']).toBe(450);
    expect(out[2]!['Type']).toBe('Suivi');
    expect(out[2]!['Gratuite']).toBe('Oui');
    expect(out[2]!['Couverture / assurance']).toBe('Non renseignée');
    expect(out[3]!['Statut du paiement']).toBe('Non clôturée');
    expect(out[3]!['Facturé (MAD)']).toBe(0);
  });

  it('stores dates as Excel dates in Casablanca time with formats', () => {
    const { sheet } = read(buildConsultationsWorkbook(rows, opts));
    const date = sheet['A2']!;
    const time = sheet['B2']!;
    expect(date.t).toBe('n');
    // 2026-11-03 → serial 46329
    expect(date.v).toBe(46329);
    expect(Math.round((time.v as number) * 1440)).toBe(10 * 60 + 30);
    const headers = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1 })[0]!;
    const priceCell = sheet[XLSX.utils.encode_cell({ r: 1, c: headers.indexOf('Prix (MAD)') })]!;
    expect(priceCell.t).toBe('n');
    expect(sheet['!autofilter']).toBeTruthy();
  });

  it('leaves the medical content out of the accountant copy', () => {
    const { rows: out } = read(buildConsultationsWorkbook(rows, { ...opts, includeClinical: false }));
    expect(Object.keys(out[0]!)).not.toContain('Diagnostic');
    expect(Object.keys(out[0]!)).not.toContain('Ordonnance');
    expect(out[0]!['Prix (MAD)']).toBe(300);
  });

  it('summary sheet totals billed / collected / outstanding and groups by coverage', () => {
    const { wb } = read(buildConsultationsWorkbook(rows, opts));
    const s = XLSX.utils.sheet_to_json<(string | number | null)[]>(wb.Sheets['Synthèse']!, { header: 1, defval: null });
    const find = (label: string) => s.find((r) => r[0] === label);
    expect(find('Consultations (toutes)')?.[1]).toBe(4);
    expect(find('Consultations clôturées')?.[1]).toBe(3);
    expect(find('Total facturé (MAD)')?.[1]).toBe(750);
    expect(find('Total encaissé (MAD)')?.[1]).toBe(300);
    expect(find('Reste à encaisser (MAD)')?.[1]).toBe(450);
    expect(find('Espèces')?.slice(0, 3)).toEqual(['Espèces', 1, 300]);
    expect(find('CNSS')?.[1]).toBe(2);
    expect(find('AXA Assurance Maroc')?.slice(0, 5)).toEqual(['AXA Assurance Maroc', 1, 450, 0, 450]);
    expect(find('2026-11')?.[1]).toBe(4);
  });
});

describe('day range bounds (Casablanca)', () => {
  it('covers whole local days and rejects bad input', () => {
    const b = dayRangeBoundsUtc('2026-11-01', '2026-11-30')!;
    expect(b.startUtc.toISOString()).toBe('2026-10-31T23:00:00.000Z');
    expect(b.endUtc.toISOString()).toBe('2026-11-30T23:00:00.000Z');
    expect(dayRangeBoundsUtc('2026-11-30', '2026-11-01')).toBeNull();
    expect(dayRangeBoundsUtc('2026-02-30', '2026-03-01')).toBeNull();
    expect(parseYmd('2026-13-01')).toBeNull();
  });
});
