import * as XLSX from 'xlsx';
import { coverageLabel } from '@/lib/patients/coverage';
import { PAYMENT_METHOD_LABELS, type PaymentMethod } from '@/lib/payments/schemas';
import { casablancaWallClock } from '@/lib/time';

/**
 * Consultations → Excel workbook for the cabinet's accountant.
 *
 * Pure (no DB, no request): takes rows from loadConsultationsForExport and
 * returns the .xlsx bytes, so the layout is unit-tested by reading the file
 * back (tests/unit/exports).
 *
 * Sheets:
 *  - "Consultations": one row per consultation (patient, coverage, payment,
 *    and — when included — the medical content).
 *  - "Synthèse": totals for the period, by payment method, by coverage and
 *    by month.
 *
 * Dates are written as real Excel dates in Casablanca wall-clock time
 * (spreadsheets have no time zones), amounts as numbers in MAD.
 */

export type ExportRow = {
  consultedAt: Date;
  isFinalized: boolean;
  finalizedAt: Date | null;
  isFollowUp: boolean;
  parentConsultedAt: Date | null;
  appointmentKind: 'scheduled' | 'walkin' | null;
  doctorName: string;
  patient: {
    lastName: string;
    firstName: string;
    gender: 'm' | 'f';
    dateOfBirth: string | null;
    cin: string | null;
    phone: string | null;
    address: string | null;
    coverageType: string | null;
    coverageId: string | null;
  };
  priceMad: number | null;
  isFree: boolean;
  paymentStatus: 'awaiting' | 'paid' | 'free';
  paymentMethod: string | null;
  paidAt: Date | null;
  paidByName: string | null;
  paymentNote: string | null;
  clinical: {
    motif: string | null;
    historyNotes: string | null;
    examNotes: string | null;
    diagnosis: string | null;
    followUpNotes: string | null;
    weightKg: number | null;
    heightCm: number | null;
    temperatureC: number | null;
    bpSystolic: number | null;
    bpDiastolic: number | null;
    heartRate: number | null;
    vitalsNotes: string | null;
    prescription: string | null;
  };
};

export type WorkbookOptions = {
  cabinetName: string;
  /** 'YYYY-MM-DD' inclusive bounds, Casablanca days. */
  from: string;
  to: string;
  includeClinical: boolean;
  generatedAt?: Date;
};

const FMT_DATE = 'dd/mm/yyyy';
const FMT_DATETIME = 'dd/mm/yyyy hh:mm';
const FMT_TIME = 'hh:mm';
const FMT_MONEY = '#,##0.00';

type Kind = 'text' | 'money' | 'number' | 'date' | 'datetime' | 'time';
type Value = string | number | Date | null;
type Column = { header: string; width: number; kind: Kind; get: (r: ExportRow) => Value };

/** Excel serial number for a Casablanca wall-clock instant. */
function excelSerial(at: Date, part: 'date' | 'datetime' | 'time'): number {
  const w = casablancaWallClock(at);
  const days = (Date.UTC(w.y, w.m - 1, w.d) - Date.UTC(1899, 11, 30)) / 86_400_000;
  const frac = (w.h * 60 + w.min) / 1440;
  if (part === 'date') return days;
  if (part === 'time') return frac;
  return days + frac;
}

function ageAt(dateOfBirth: string | null, at: Date): number | null {
  if (!dateOfBirth) return null;
  const [y, m, d] = dateOfBirth.split('-').map(Number);
  const w = casablancaWallClock(at);
  let age = w.y - y!;
  if (w.m < m! || (w.m === m && w.d < d!)) age -= 1;
  return age >= 0 && age < 150 ? age : null;
}

const STATUS_LABEL = { awaiting: 'À encaisser', paid: 'Payée', free: 'Gratuite' } as const;

/** Amount the consultation was billed: finalized, priced, not free. */
function billed(r: ExportRow): number {
  if (!r.isFinalized || r.isFree || r.paymentStatus === 'free') return 0;
  return r.priceMad ?? 0;
}
const collected = (r: ExportRow) => (r.paymentStatus === 'paid' ? (r.priceMad ?? 0) : 0);
const outstanding = (r: ExportRow) => (r.isFinalized && r.paymentStatus === 'awaiting' ? (r.priceMad ?? 0) : 0);

function methodLabel(m: string | null): string | null {
  return m ? (PAYMENT_METHOD_LABELS[m as PaymentMethod] ?? m) : null;
}

function coverage(r: ExportRow): string {
  return r.patient.coverageType ? coverageLabel(r.patient.coverageType) : 'Non renseignée';
}

const ADMIN_COLUMNS: Column[] = [
  { header: 'Date', width: 11, kind: 'date', get: (r) => r.consultedAt },
  { header: 'Heure', width: 7, kind: 'time', get: (r) => r.consultedAt },
  { header: 'Type', width: 13, kind: 'text', get: (r) => (r.isFollowUp ? 'Suivi' : 'Consultation') },
  {
    header: 'Venue',
    width: 10,
    kind: 'text',
    get: (r) => (r.appointmentKind === 'walkin' ? 'Sans RDV' : r.appointmentKind === 'scheduled' ? 'Sur RDV' : null),
  },
  { header: 'Statut', width: 10, kind: 'text', get: (r) => (r.isFinalized ? 'Clôturée' : 'En cours') },
  { header: 'Clôturée le', width: 16, kind: 'datetime', get: (r) => r.finalizedAt },
  { header: 'Suivi de la consultation du', width: 14, kind: 'date', get: (r) => r.parentConsultedAt },
  { header: 'Médecin', width: 20, kind: 'text', get: (r) => r.doctorName },
  { header: 'Nom', width: 18, kind: 'text', get: (r) => r.patient.lastName },
  { header: 'Prénom', width: 16, kind: 'text', get: (r) => r.patient.firstName },
  { header: 'Sexe', width: 6, kind: 'text', get: (r) => (r.patient.gender === 'f' ? 'F' : 'M') },
  { header: 'Âge', width: 5, kind: 'number', get: (r) => ageAt(r.patient.dateOfBirth, r.consultedAt) },
  {
    header: 'Date de naissance',
    width: 12,
    kind: 'date',
    get: (r) => (r.patient.dateOfBirth ? new Date(`${r.patient.dateOfBirth}T12:00:00Z`) : null),
  },
  { header: 'CIN', width: 11, kind: 'text', get: (r) => r.patient.cin },
  { header: 'Téléphone', width: 15, kind: 'text', get: (r) => r.patient.phone },
  { header: 'Adresse', width: 28, kind: 'text', get: (r) => r.patient.address },
  { header: 'Couverture / assurance', width: 22, kind: 'text', get: coverage },
  { header: 'N° immatriculation / adhérent', width: 18, kind: 'text', get: (r) => r.patient.coverageId },
  { header: 'Prix (MAD)', width: 11, kind: 'money', get: (r) => r.priceMad },
  { header: 'Gratuite', width: 8, kind: 'text', get: (r) => (r.isFree || r.paymentStatus === 'free' ? 'Oui' : 'Non') },
  { header: 'Facturé (MAD)', width: 12, kind: 'money', get: billed },
  { header: 'Encaissé (MAD)', width: 12, kind: 'money', get: collected },
  { header: 'Reste à encaisser (MAD)', width: 13, kind: 'money', get: outstanding },
  {
    header: 'Statut du paiement',
    width: 13,
    kind: 'text',
    get: (r) => (r.isFinalized ? STATUS_LABEL[r.paymentStatus] : 'Non clôturée'),
  },
  { header: 'Mode de paiement', width: 13, kind: 'text', get: (r) => methodLabel(r.paymentMethod) },
  { header: 'Encaissé le', width: 16, kind: 'datetime', get: (r) => r.paidAt },
  { header: 'Encaissé par', width: 18, kind: 'text', get: (r) => r.paidByName },
  { header: 'Note de paiement', width: 24, kind: 'text', get: (r) => r.paymentNote },
];

const CLINICAL_COLUMNS: Column[] = [
  { header: 'Motif', width: 30, kind: 'text', get: (r) => r.clinical.motif },
  { header: 'Histoire de la maladie', width: 36, kind: 'text', get: (r) => r.clinical.historyNotes },
  { header: 'Examen clinique', width: 36, kind: 'text', get: (r) => r.clinical.examNotes },
  { header: 'Diagnostic', width: 30, kind: 'text', get: (r) => r.clinical.diagnosis },
  { header: 'Suite / prochain contrôle', width: 30, kind: 'text', get: (r) => r.clinical.followUpNotes },
  { header: 'Poids (kg)', width: 8, kind: 'number', get: (r) => r.clinical.weightKg },
  { header: 'Taille (cm)', width: 8, kind: 'number', get: (r) => r.clinical.heightCm },
  {
    header: 'TA (mmHg)',
    width: 9,
    kind: 'text',
    get: (r) =>
      r.clinical.bpSystolic && r.clinical.bpDiastolic ? `${r.clinical.bpSystolic}/${r.clinical.bpDiastolic}` : null,
  },
  { header: 'FC (bpm)', width: 7, kind: 'number', get: (r) => r.clinical.heartRate },
  { header: 'Temp. (°C)', width: 8, kind: 'number', get: (r) => r.clinical.temperatureC },
  { header: 'Notes constantes', width: 24, kind: 'text', get: (r) => r.clinical.vitalsNotes },
  { header: 'Ordonnance', width: 48, kind: 'text', get: (r) => r.clinical.prescription },
];

const FORMAT: Record<Kind, string | null> = {
  text: null,
  number: null,
  money: FMT_MONEY,
  date: FMT_DATE,
  datetime: FMT_DATETIME,
  time: FMT_TIME,
};

function cellValue(kind: Kind, v: Value): string | number | null {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return excelSerial(v, kind === 'time' ? 'time' : kind === 'date' ? 'date' : 'datetime');
  return v;
}

function consultationsSheet(rows: ExportRow[], includeClinical: boolean): XLSX.WorkSheet {
  const columns = includeClinical ? [...ADMIN_COLUMNS, ...CLINICAL_COLUMNS] : ADMIN_COLUMNS;
  const aoa: (string | number | null)[][] = [columns.map((c) => c.header)];
  for (const r of rows) aoa.push(columns.map((c) => cellValue(c.kind, c.get(r))));
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  // Number formats (dates and money are numbers underneath, so Excel can sum/sort them).
  columns.forEach((c, ci) => {
    const fmt = FORMAT[c.kind];
    if (!fmt) return;
    for (let ri = 1; ri <= rows.length; ri++) {
      const cell = ws[XLSX.utils.encode_cell({ r: ri, c: ci })];
      if (cell && cell.t === 'n') cell.z = fmt;
    }
  });
  ws['!cols'] = columns.map((c) => ({ wch: c.width }));
  ws['!autofilter'] = {
    ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(rows.length, 1), c: columns.length - 1 } }),
  };
  return ws;
}

type Totals = { count: number; billed: number; collected: number; outstanding: number };
const zero = (): Totals => ({ count: 0, billed: 0, collected: 0, outstanding: 0 });
function add(t: Totals, r: ExportRow) {
  t.count += 1;
  t.billed += billed(r);
  t.collected += collected(r);
  t.outstanding += outstanding(r);
}
const round2 = (n: number) => Math.round(n * 100) / 100;

function groupBy(rows: ExportRow[], key: (r: ExportRow) => string): [string, Totals][] {
  const map = new Map<string, Totals>();
  for (const r of rows) {
    const k = key(r);
    const t = map.get(k) ?? zero();
    add(t, r);
    map.set(k, t);
  }
  return [...map.entries()];
}

function frDate(ymd: string): string {
  const [y, m, d] = ymd.split('-');
  return `${d}/${m}/${y}`;
}

function summarySheet(rows: ExportRow[], opts: WorkbookOptions): XLSX.WorkSheet {
  const finalized = rows.filter((r) => r.isFinalized);
  const all = zero();
  for (const r of rows) add(all, r);
  const free = finalized.filter((r) => r.isFree || r.paymentStatus === 'free').length;
  const generated = opts.generatedAt ?? new Date();
  const g = casablancaWallClock(generated);

  type Row = (string | number | null)[];
  const out: Row[] = [
    [`Export des consultations — ${opts.cabinetName}`],
    ['Période', `du ${frDate(opts.from)} au ${frDate(opts.to)}`],
    [
      'Généré le',
      `${String(g.d).padStart(2, '0')}/${String(g.m).padStart(2, '0')}/${g.y} à ${String(g.h).padStart(2, '0')}:${String(g.min).padStart(2, '0')}`,
    ],
    [],
    ['Consultations (toutes)', rows.length],
    ['Consultations clôturées', finalized.length],
    ['dont gratuites', free],
    ['Consultations non clôturées', rows.length - finalized.length],
    ['Total facturé (MAD)', round2(all.billed)],
    ['Total encaissé (MAD)', round2(all.collected)],
    ['Reste à encaisser (MAD)', round2(all.outstanding)],
    [],
  ];
  const moneyRows: number[] = [8, 9, 10];

  const table = (title: string, firstHeader: string, groups: [string, Totals][]) => {
    out.push([title]);
    out.push([firstHeader, 'Consultations', 'Facturé (MAD)', 'Encaissé (MAD)', 'Reste à encaisser (MAD)']);
    for (const [k, t] of groups) {
      out.push([k, t.count, round2(t.billed), round2(t.collected), round2(t.outstanding)]);
      moneyRows.push(-(out.length - 1)); // negative = money in columns C–E
    }
    out.push([]);
  };

  const paidRows = rows.filter((r) => r.paymentStatus === 'paid');
  out.push(['Encaissements par mode de paiement']);
  out.push(['Mode', 'Paiements', 'Montant (MAD)']);
  for (const [k, t] of groupBy(paidRows, (r) => methodLabel(r.paymentMethod) ?? 'Non précisé').sort(
    (a, b) => b[1].collected - a[1].collected,
  )) {
    out.push([k, t.count, round2(t.collected)]);
    moneyRows.push(-(out.length - 1));
  }
  out.push([]);

  table(
    'Par couverture / assurance',
    'Couverture',
    groupBy(rows, coverage).sort((a, b) => b[1].count - a[1].count),
  );
  table(
    'Par mois',
    'Mois',
    groupBy(rows, (r) => {
      const w = casablancaWallClock(r.consultedAt);
      return `${w.y}-${String(w.m).padStart(2, '0')}`;
    }).sort((a, b) => a[0].localeCompare(b[0])),
  );

  const ws = XLSX.utils.aoa_to_sheet(out);
  for (const ref of moneyRows) {
    const r = Math.abs(ref);
    const cols = ref > 0 ? [1] : [2, 3, 4];
    for (const c of cols) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })];
      if (cell && cell.t === 'n') cell.z = FMT_MONEY;
    }
  }
  ws['!cols'] = [{ wch: 34 }, { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 22 }];
  return ws;
}

export function buildConsultationsWorkbook(rows: ExportRow[], opts: WorkbookOptions): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, consultationsSheet(rows, opts.includeClinical), 'Consultations');
  XLSX.utils.book_append_sheet(wb, summarySheet(rows, opts), 'Synthèse');
  wb.Props = { Title: `Consultations ${opts.from} → ${opts.to}`, Author: 'Doctopus' };
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true }) as Buffer;
}

export function exportFilename(from: string, to: string): string {
  return `doctopus-consultations_${from}_${to}.xlsx`;
}
