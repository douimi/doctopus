import { NextResponse, type NextRequest } from 'next/server';
import { eq } from 'drizzle-orm';
import { requireDoctor } from '@/lib/auth/guards';
import { dbAdmin } from '@/db/client';
import { tenants } from '@/db/schema';
import { recordAudit } from '@/lib/audit/record';
import { dayRangeBoundsUtc } from '@/lib/time';
import { EXPORT_MAX_ROWS, loadConsultationsForExport } from '@/lib/exports/consultations-query';
import { buildConsultationsWorkbook, exportFilename } from '@/lib/exports/consultations-workbook';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Longest period one export may cover (two years). */
const MAX_SPAN_DAYS = 731;

function bad(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

/**
 * GET /api/consultations/export?from=YYYY-MM-DD&to=YYYY-MM-DD&clinical=0|1
 *
 * Excel export of the cabinet's consultations for the accountant. Doctor
 * only (the file carries health data and prices); tenant comes from the
 * session; every export is written to the audit log.
 */
export async function GET(req: NextRequest) {
  const session = await requireDoctor();
  const params = req.nextUrl.searchParams;
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const includeClinical = params.get('clinical') !== '0';

  const period = dayRangeBoundsUtc(from, to);
  if (!period) return bad('Période invalide : dates au format AAAA-MM-JJ, début ≤ fin.');
  const spanDays = (period.endUtc.getTime() - period.startUtc.getTime()) / 86_400_000;
  if (spanDays > MAX_SPAN_DAYS + 1) return bad('Période trop longue : deux ans maximum par export.');

  const rows = await loadConsultationsForExport(session.tenantId, period);
  if (rows.length > EXPORT_MAX_ROWS) {
    return bad(`Plus de ${EXPORT_MAX_ROWS.toLocaleString('fr-FR')} consultations : réduisez la période.`, 413);
  }

  const [tenant] = await dbAdmin()
    .select({ name: tenants.name })
    .from(tenants)
    .where(eq(tenants.id, session.tenantId));

  const file = buildConsultationsWorkbook(rows, {
    cabinetName: tenant?.name ?? session.tenantName,
    from,
    to,
    includeClinical,
  });

  await recordAudit({
    tenantId: session.tenantId,
    actorUserId: session.userId,
    action: 'consultation.export',
    entityType: 'consultation',
    metadata: { from, to, count: rows.length, includeClinical },
  });

  return new NextResponse(new Uint8Array(file), {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${exportFilename(from, to)}"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
