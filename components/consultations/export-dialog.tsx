'use client';

import { useState } from 'react';
import { Download, FileSpreadsheet, ShieldAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { showToast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';

type Preset = 'month' | 'lastMonth' | 'year' | 'custom';
type Range = { from: string; to: string };

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** Today in Casablanca (the cabinet's calendar), whatever the browser's zone. */
function casablancaToday(): { y: number; m: number; d: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Casablanca',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return { y: get('year'), m: get('month'), d: get('day') };
}

function presetRange(p: Exclude<Preset, 'custom'>): Range {
  const t = casablancaToday();
  if (p === 'month') return { from: ymd(t.y, t.m, 1), to: ymd(t.y, t.m, lastDay(t.y, t.m)) };
  if (p === 'lastMonth') {
    const y = t.m === 1 ? t.y - 1 : t.y;
    const m = t.m === 1 ? 12 : t.m - 1;
    return { from: ymd(y, m, 1), to: ymd(y, m, lastDay(y, m)) };
  }
  return { from: ymd(t.y, 1, 1), to: ymd(t.y, 12, 31) };
}

const PRESETS: ReadonlyArray<{ key: Preset; label: string }> = [
  { key: 'month', label: 'Ce mois' },
  { key: 'lastMonth', label: 'Mois dernier' },
  { key: 'year', label: 'Cette année' },
  { key: 'custom', label: 'Personnalisée' },
];

/**
 * "Exporter Excel" button + dialog: pick a period, optionally leave out the
 * medical content (accountant copy), download the .xlsx. Doctor-only pages.
 */
export function ExportConsultationsButton({
  defaultRange,
  variant = 'secondary',
}: {
  /** Pre-selects a custom period (e.g. the month shown on /stats). */
  defaultRange?: Range;
  variant?: 'secondary' | 'outline';
}) {
  const [open, setOpen] = useState(false);
  const [preset, setPreset] = useState<Preset>(defaultRange ? 'custom' : 'month');
  const [range, setRange] = useState<Range>(() => defaultRange ?? presetRange('month'));
  const [clinical, setClinical] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function pick(p: Preset) {
    setPreset(p);
    setError(null);
    if (p !== 'custom') setRange(presetRange(p));
  }

  const invalid = !range.from || !range.to || range.from > range.to;

  async function download() {
    if (invalid) return;
    setPending(true);
    setError(null);
    const qs = new URLSearchParams({ from: range.from, to: range.to, clinical: clinical ? '1' : '0' });
    try {
      const res = await fetch(`/api/consultations/export?${qs}`, { cache: 'no-store' });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(body?.error ?? 'Export impossible. Réessayez.');
        return;
      }
      const blob = await res.blob();
      const name =
        /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ??
        `doctopus-consultations_${range.from}_${range.to}.xlsx`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setOpen(false);
      showToast({ variant: 'success', title: 'Export Excel téléchargé', description: name });
    } catch {
      setError('Connexion perdue. Réessayez.');
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <Button type="button" variant={variant} onClick={() => setOpen(true)}>
        <FileSpreadsheet aria-hidden />
        Exporter Excel
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="md">
          <form
            className="flex min-h-0 flex-1 flex-col"
            onSubmit={(e) => {
              e.preventDefault();
              void download();
            }}
          >
            <DialogHeader>
              <DialogTitle>Exporter les consultations</DialogTitle>
              <DialogDescription>
                Fichier Excel (.xlsx) : une ligne par consultation avec patient, couverture, prix et paiement,
                plus une feuille de synthèse pour la comptabilité.
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <div className="space-y-2">
                <Label>Période</Label>
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Période">
                  {PRESETS.map((p) => (
                    <button
                      key={p.key}
                      type="button"
                      onClick={() => pick(p.key)}
                      aria-pressed={preset === p.key}
                      className={cn(
                        'inline-flex h-8 items-center rounded-md border px-3 text-small font-medium transition-colors',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                        preset === p.key
                          ? 'border-primary/40 bg-primary-tint text-primary-ink'
                          : 'border-border bg-card text-foreground hover:bg-muted',
                      )}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="export-from" className="text-small font-normal text-muted-foreground">
                      Du
                    </Label>
                    <Input
                      id="export-from"
                      type="date"
                      value={range.from}
                      onChange={(e) => {
                        setPreset('custom');
                        setRange((r) => ({ ...r, from: e.target.value }));
                      }}
                      required
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="export-to" className="text-small font-normal text-muted-foreground">
                      Au
                    </Label>
                    <Input
                      id="export-to"
                      type="date"
                      value={range.to}
                      min={range.from || undefined}
                      onChange={(e) => {
                        setPreset('custom');
                        setRange((r) => ({ ...r, to: e.target.value }));
                      }}
                      required
                    />
                  </div>
                </div>
                {range.from && range.to && range.from > range.to ? (
                  <p className="text-small text-danger-ink">La date de fin doit suivre la date de début.</p>
                ) : null}
              </div>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border p-3">
                <input
                  type="checkbox"
                  checked={clinical}
                  onChange={(e) => setClinical(e.target.checked)}
                  className="mt-0.5 size-4 accent-(--color-primary)"
                />
                <span className="text-body">
                  Inclure le contenu médical
                  <span className="block text-small text-muted-foreground">
                    Motif, histoire, examen, diagnostic, constantes et ordonnance. Décochez pour une copie
                    destinée au comptable.
                  </span>
                </span>
              </label>

              {clinical ? (
                <p className="flex items-start gap-2 rounded-lg bg-warning-tint px-3 py-2 text-small text-warning-ink">
                  <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                  Ce fichier contient des données de santé : conservez-le en lieu sûr et ne le transmettez qu’à des
                  personnes autorisées.
                </p>
              ) : null}

              {error ? (
                <p role="alert" className="text-small text-danger-ink">
                  {error}
                </p>
              ) : null}
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                Annuler
              </Button>
              <Button type="submit" loading={pending} disabled={invalid}>
                {pending ? null : <Download aria-hidden />}
                Télécharger
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
