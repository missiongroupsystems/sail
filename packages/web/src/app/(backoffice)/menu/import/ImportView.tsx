"use client";

import { Button, Checkbox, DataTable, DescriptionList, EmptyState, Icon, InlineError, LinkButton, Select, Stat, TextField, type DataTableColumn, useLocale, Pill } from "@sail/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Upload, X } from "lucide-react";
import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { Warnings } from "@/components/backoffice/Warnings";
import { Group, Quiet, SectionLabel } from "@/components/office/parts";
import { req, type ApiError } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { ImportEntity, ImportJob, ImportJobSummary, ImportMapping, ImportReport } from "@/lib/api/types";
import { keys } from "@/lib/query";
import { useSession } from "@/lib/session-context";
import { autoMap, csvHeader, csvRowCount, decodeUtf8, ENTITY_LABEL, ENTITY_ORDER, fieldsFor, guessEntity, mapCourseColumns, requirements, templateCsv, unmapped } from "./import-fields";
import { useCourseNames } from "@/components/backoffice/use-course-names";
import { useCan } from "@/lib/can";

type Upload = { name: string; text: string; headers: string[]; rows: number; entity: ImportEntity | null; columns: Record<string, string> };

const NONE = "__none__";
const ANY = "__any__";
const RUNNING = new Set(["queued", "running"]);
/** An import the server refused over renames (error_code renames_not_confirmed), in this page's words; the server's own sentence speaks of a dry run and apply.
 *  True in both of the server's cases: the renames changed since the check, or the check listed none and the data changed since. */
const RENAMES_REFUSED = { message: "Nothing was imported. The products this would rename have changed since you checked." };
/** The renames a refusal lists, read out of the server's message: `(file row N: "old" → "new"; …; and N more)`. */
function refusedRenames(error: string): { renames: { file: string | null; row: number; old_name: string; new_name: string }[]; more: number } {
  const renames = [...error.matchAll(/(?:\(|; )(?:(.+?) )?row (\d+): "(.*?)" → "(.*?)"(?=; |\))/g)].map((m) => ({ file: m[1] ?? null, row: Number(m[2]), old_name: m[3] ?? "", new_name: m[4] ?? "" }));
  return { renames, more: Number(/; and (\d+) more\)/.exec(error)?.[1] ?? 0) };
}

const STATUS_LABEL: Record<ImportJob["status"], string> = { queued: "Queued", running: "Running", dry_run_complete: "Checked", applied: "Imported", failed: "Failed" };

function statusDot(j: { status: ImportJob["status"]; dry_run: boolean }) {
  switch (j.status) {
    case "queued":
    case "running":
      return <Pill size="sm" tone="sent">{STATUS_LABEL[j.status]}</Pill>;
    case "dry_run_complete":
      return <Pill size="sm" tone="seated">{STATUS_LABEL.dry_run_complete}</Pill>;
    case "applied":
      return <Pill size="sm" tone="paid">{STATUS_LABEL.applied}</Pill>;
    case "failed":
      return <Pill size="sm" tone="alert">Failed</Pill>;
  }
}

/**
 * The legacy POS importer (summary first). Upload CSVs, map
 * columns, queue a dry run, read the report, then apply. Every number on this
 * page comes from the register's report.
 */
export function ImportView({ initialJobs }: { initialJobs: ImportJobSummary[] }) {
  const noteId = useId();
  const { dayClock } = useLocale();
  const { me } = useSession();
  // An import (even its dry run) is an Admin's: a role below sees the reason by the button (R new 1).
  const canImport = useCan("imports.create");
  const qc = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [brandLegacyId, setBrandLegacyId] = useState("");
  const [outletLegacyId, setOutletLegacyId] = useState("");
  const [jobId, setJobId] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);

  const jobs = useQuery({
    queryKey: keys.imports,
    queryFn: () => req(api.GET("/v1/imports")).then((r) => r.data),
    initialData: initialJobs,
    refetchInterval: (q) => (q.state.data?.some((j) => RUNNING.has(j.status)) ? 3_000 : false),
  });

  const job = useQuery({
    queryKey: keys.importJob(jobId ?? ""),
    queryFn: () => req(api.GET("/v1/imports/{id}", { params: { path: { id: jobId! } } })).then((r) => r.data),
    enabled: jobId !== null,
    refetchInterval: (q) => (q.state.data && RUNNING.has(q.state.data.status) ? 2_000 : false),
  });

  // The report and the history row are two reads of one job: when the report sees it finish, the history follows at
  // once rather than at its next poll, so the two never disagree (A P13).
  const finished = job.data && !RUNNING.has(job.data.status) ? `${job.data.id}:${job.data.status}` : null;
  useEffect(() => {
    if (finished) void qc.invalidateQueries({ queryKey: keys.imports, exact: true });
  }, [finished, qc]);

  const hasCourses = useCourseNames().length > 0;
  // What a file read now is mapped with: the settings query can resolve while a file is still being read.
  const hasCoursesNow = useRef(hasCourses);
  useEffect(() => {
    hasCoursesNow.current = hasCourses;
    // A file dropped before the merchant's settings arrived was mapped without the course column: map it now.
    if (!hasCourses) return;
    setUploads((prev) => {
      const next = prev.map((u) => {
        const columns = u.entity ? mapCourseColumns(u.entity, u.headers, u.columns) : u.columns;
        return columns === u.columns ? u : { ...u, columns };
      });
      return next.some((u, i) => u !== prev[i]) ? next : prev;
    });
  }, [hasCourses]);
  const addFiles = async (files: FileList | null) => {
    if (!files) return;
    setReadError(null);
    try {
      const next: Upload[] = [];
      const notUtf8: string[] = [];
      for (const f of Array.from(files)) {
        // Only UTF-8: a file in another encoding would arrive with its accented and Chinese names garbled.
        const text = decodeUtf8(await f.arrayBuffer());
        if (text === null) {
          notUtf8.push(f.name);
          continue;
        }
        const headers = csvHeader(text);
        const entity = guessEntity(f.name);
        next.push({ name: f.name, text, headers, rows: csvRowCount(text), entity, columns: entity ? autoMap(fieldsFor(entity, hasCoursesNow.current), headers) : {} });
      }
      // One file per entity: a file chosen for an entity already here replaces the earlier one (final2 A P-A6). A refused
      // file drops the earlier one of its name too, so an old copy is not mapped and run in its place.
      setUploads((prev) => [...prev.filter((u) => !notUtf8.includes(u.name) && !next.some((n) => n.name === u.name || (n.entity && n.entity === u.entity))), ...next]);
      if (notUtf8.length) setReadError(`${notUtf8.join(", ")} ${notUtf8.length === 1 ? "is" : "are"} not UTF-8. Save as CSV UTF-8 and choose again.`);
    } catch (e) {
      setReadError(e instanceof Error ? e.message : "The file could not be read");
    }
    if (fileInput.current) fileInput.current.value = "";
  };

  const update = (name: string, patch: Partial<Upload>) => setUploads((prev) => prev.map((u) => (u.name === name ? { ...u, ...patch } : u)));

  const problems = useMemo(() => {
    const out: string[] = [];
    for (const u of uploads) {
      // Two files for one entity would apply in turn, the later silently winning where they disagree.
      const first = uploads.find((x) => x.entity && x.entity === u.entity);
      if (first && first !== u) out.push(`${first.name} and ${u.name} both hold ${ENTITY_LABEL[u.entity!].toLowerCase()}: keep one.`);
      if (!u.entity) out.push(`${u.name}: choose what the file contains.`);
      else for (const need of unmapped(fieldsFor(u.entity, hasCourses), u.columns)) out.push(`${u.name}: map ${need.split(" or ").map((n) => `"${n}"`).join(" or ")}.`);
    }
    return out;
  }, [uploads, hasCourses]);

  const mapping = (): ImportMapping => ({
    files: uploads.map((u) => ({ name: u.name, entity: u.entity!, columns: u.columns })),
    options: { ...(brandLegacyId.trim() ? { brand_legacy_id: brandLegacyId.trim() } : {}), ...(outletLegacyId.trim() ? { outlet_legacy_id: outletLegacyId.trim() } : {}) },
  });

  const dryRun = useMutation<{ data: ImportJob }, ApiError>({
    mutationFn: () => req(api.POST("/v1/imports", { body: { mapping: mapping(), files: Object.fromEntries(uploads.map((u) => [u.name, u.text])), dry_run: true } })),
    onSuccess: async (r) => {
      setJobId(r.data.id);
      await qc.invalidateQueries({ queryKey: keys.imports });
    },
  });
  const apply = useMutation<{ data: ImportJob }, ApiError, { id: string; confirmRenames: boolean }>({
    mutationFn: ({ id, confirmRenames }) => req(api.POST("/v1/imports/{id}/apply", { params: { path: { id } }, body: { confirm_renames: confirmRenames } })),
    onSuccess: async (r) => {
      setJobId(r.data.id);
      await qc.invalidateQueries({ queryKey: keys.imports });
    },
  });

  const historyColumns: DataTableColumn<ImportJobSummary>[] = [
    { key: "created_at", header: "When", isRowHeader: true, render: (j) => <span className="tabular whitespace-nowrap">{dayClock(j.created_at)}</span> },
    {
      key: "kind",
      header: "Run",
      render: (j) =>
        j.dry_run ? (
          <Pill size="sm" tone="neutral">
            Check
          </Pill>
        ) : (
          <Pill size="sm" tone="paid">
            Import
          </Pill>
        ),
    },
    { key: "status", header: "Status", render: (j) => statusDot(j) },
    { key: "files", header: "Files", render: (j) => <Quiet className="font-mono text-[12.5px]">{j.file_names.join(", ")}</Quiet> },
    { key: "summary", header: "Result", render: (j) => <span className="text-ink-2 tabular">{j.report ? summarise(j.report) : summariseCounts(j.report_summary) ?? (j.error_code === "renames_not_confirmed" ? RENAMES_REFUSED.message : j.error) ?? "—"}</span> },
  ];

  return (
    // One column: the history table needs the page's width for its five columns (A P13).
    <div className="flex flex-col gap-10">
      <section className="flex min-w-0 flex-col gap-6">
        <div className="flex flex-col gap-4 rounded-panel border border-rule bg-surface p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 className="flex items-center gap-2 font-heading text-[16px] leading-[1.35] font-semibold text-ink">
            <Icon icon={Upload} size={16} className="text-ink-3" /> New import
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <input ref={fileInput} type="file" accept=".csv,text/csv" multiple hidden onChange={(e) => void addFiles(e.target.files)} />
          <Button onPress={() => fileInput.current?.click()}>
            <Icon icon={Upload} size={16} /> Choose CSV files
          </Button>
        </div>
        <InlineError error={readError} />

        {uploads.length === 0 ? (
          <div className="flex flex-col gap-2">
            <SectionLabel>Required columns</SectionLabel>
            <dl className="grid max-w-xl grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-6 text-[13px]">
              {ENTITY_ORDER.map((e) => (
                <Fragment key={e}>
                  <dt className="text-ink">{ENTITY_LABEL[e]}</dt>
                  <dd className="font-mono text-[12.5px] text-ink-2 [overflow-wrap:anywhere]">{requirements(fieldsFor(e, hasCourses)).join(", ")}</dd>
                  <dd>
                    <LinkButton size="sm" variant="quiet" href={`data:text/csv;charset=utf-8,${encodeURIComponent(templateCsv(fieldsFor(e, hasCourses)))}`} download={`${e}.csv`} aria-label={`Download ${ENTITY_LABEL[e].toLowerCase()} template`}>
                      Template
                    </LinkButton>
                  </dd>
                </Fragment>
              ))}
            </dl>
          </div>
        ) : null}

        {uploads.map((u, ui) => (
          <div key={u.name} className="flex flex-col gap-4 rounded-panel border border-rule-subtle bg-surface-2/40 p-4">
            <div className="flex flex-wrap items-center gap-3">
              <span className="min-w-0 font-mono text-[13px] text-ink [overflow-wrap:anywhere]">{u.name}</span>
              <span className="text-[12.5px] text-ink-3 tabular">
                {u.rows} {u.rows === 1 ? "row" : "rows"} · {u.headers.length} {u.headers.length === 1 ? "column" : "columns"}
              </span>
              <Select
                aria-label={`What ${u.name} contains`}
                variant="toolbar"
                selectedKey={u.entity}
                onSelectionChange={(k) => {
                  const entity = (k as ImportEntity | null) ?? null;
                  update(u.name, { entity, columns: entity ? autoMap(fieldsFor(entity, hasCourses), u.headers) : {} });
                }}
                placeholder="What does this file contain?"
                items={ENTITY_ORDER.map((e) => ({ id: e, label: ENTITY_LABEL[e] }))}
              />
              <Button variant="quiet" iconOnly aria-label={`Remove ${u.name}`} className="ml-auto" onPress={() => setUploads((prev) => prev.filter((x) => x.name !== u.name))}>
                <Icon icon={X} size={16} />
              </Button>
            </div>
            {u.entity ? (
              <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
                {fieldsFor(u.entity, hasCourses).map((f) => (
                  // A field's format note shows only while its select is in use (focused or open), so the grid stays light. It is
                  // always the select's description, and sits out of flow under the name (one line), so nothing moves when it shows.
                  <div key={f.name} className="group grid grid-cols-[minmax(120px,1fr)_minmax(140px,1.2fr)] items-center gap-3 py-1">
                    <span className="relative min-w-0">
                      <span className="font-mono text-[12.5px] text-ink">{f.name}</span>
                      {f.required ? <span className="ml-1 text-[12px] text-status-alert">required</span> : null}
                      {f.hint ? (
                        <span title={f.hint} className="absolute inset-x-0 top-full truncate text-[12px] text-ink-3">
                          <span id={`${noteId}-${ui}-${f.name}`} className="sr-only group-focus-within:not-sr-only group-has-[[aria-expanded=true]]:not-sr-only">{f.hint}</span>
                        </span>
                      ) : null}
                    </span>
                    <Select
                      aria-label={`Column for ${f.name}`}
                      aria-describedby={f.hint ? `${noteId}-${ui}-${f.name}` : undefined}
                      selectedKey={u.columns[f.name] ?? NONE}
                      onSelectionChange={(k) => {
                        const columns = { ...u.columns };
                        if (!k || k === NONE) delete columns[f.name];
                        else columns[f.name] = k;
                        update(u.name, { columns });
                      }}
                      isInvalid={(f.required || f.oneOf) && unmapped(fieldsFor(u.entity!, hasCourses), u.columns).some((need) => need.split(" or ").includes(f.name))}
                      items={[{ id: NONE, label: "Not mapped" }, ...u.headers.map((h) => ({ id: h, label: h }))]}
                    />
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ))}

        {uploads.length ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField label="Brand legacy ID (optional)" value={brandLegacyId} onChange={setBrandLegacyId} mono />
              <TextField label="Outlet legacy ID (optional)" value={outletLegacyId} onChange={setOutletLegacyId} mono />
            </div>
            <Warnings warnings={problems} tone="blocking" />
            <div className="flex flex-wrap items-center justify-end gap-3">
              {/* Once a report offers Apply, that is the page's one primary action and a new dry run steps back. */}
              <Button variant={job.data?.dry_run && job.data.status === "dry_run_complete" ? undefined : "primary"} isDisabled={problems.length > 0 || !canImport.ok} isPending={dryRun.isPending} onPress={() => dryRun.mutate()}>
                Check {uploads.length} {uploads.length === 1 ? "file" : "files"}
              </Button>
            </div>
            {canImport.reason ? <p className="text-[13px] text-ink-2">{canImport.reason}</p> : null}
            <InlineError error={dryRun.error} />
          </>
        ) : null}
        </div>

        {jobId ? (
          <div className="flex flex-col gap-3">
            <div className="flex items-baseline justify-between gap-3">
              <SectionLabel as="h2">Report</SectionLabel>
              {job.data ? <span className="font-mono text-[12px] text-ink-3">{jobId.slice(0, 8)}</span> : null}
            </div>
            {job.isPending ? <p className="text-ink-2">Loading the job…</p> : null}
            {job.data ? (
              <JobReport
                key={job.data.id}
                job={job.data}
                canApply={me.role === "admin"}
                onApply={(confirmRenames) => apply.mutate({ id: job.data!.id, confirmRenames })}
                onDryRun={uploads.length && problems.length === 0 && canImport.ok ? () => dryRun.mutate() : undefined}
                dryRunning={dryRun.isPending}
                applying={apply.isPending}
                applyError={apply.error}
              />
            ) : null}
            <InlineError error={job.error} />
          </div>
        ) : null}
      </section>

      <section className="flex min-w-0 flex-col gap-3">
        <div className="flex items-baseline justify-between gap-3">
          <SectionLabel as="h2">History</SectionLabel>
          {jobs.data.length ? <span className="text-[12.5px] text-ink-3 tabular">{`${jobs.data.length} ${jobs.data.length === 1 ? "job" : "jobs"}`}</span> : null}
        </div>
        <DataTable
          aria-label="Import jobs"
          columns={historyColumns}
          rows={jobs.data}
          rowKey={(j) => j.id}
          onRowAction={(j) => setJobId(j.id)}
          rowClassName={(j) => (j.id === jobId ? "bg-surface-2/60" : undefined)}
          emptyState={<EmptyState variant="centred" title="No imports yet" hint="Choose CSV files above to check them." />}
        />
        <InlineError error={jobs.error} />
      </section>
    </div>
  );
}

/** The list endpoint carries `report_summary` (counts per entity) instead of the full report. */
function summariseCounts(summary: unknown): string | null {
  if (!summary || typeof summary !== "object") return null;
  let c = 0,
    u = 0,
    r = 0;
  for (const v of Object.values(summary as Record<string, unknown>)) {
    if (!v || typeof v !== "object") continue;
    const e = v as { creates?: number; updates?: number; rejected?: number | unknown[] };
    c += e.creates ?? 0;
    u += e.updates ?? 0;
    r += Array.isArray(e.rejected) ? e.rejected.length : (e.rejected ?? 0);
  }
  return `${c} new · ${u} updated · ${r} rejected`;
}

function summarise(report: ImportReport): string {
  let c = 0,
    u = 0,
    r = 0;
  for (const e of Object.values(report.entities)) {
    c += e.creates;
    u += e.updates;
    r += e.rejected.length;
  }
  return `${c} new · ${u} updated · ${r} rejected`;
}

function RefusedRenames({ error }: { error: string }) {
  const { renames, more } = refusedRenames(error);
  if (!renames.length) return null;
  return (
    <div className="w-full">
    <SectionLabel className="mb-1.5">Would rename</SectionLabel>
    <ul aria-label="Would rename" className="flex max-h-60 w-full flex-col overflow-y-auto text-[14px]">
      {renames.map((r, i) => (
        <li key={`${i}:${r.file ?? ""}:${r.row}`} className="flex flex-wrap gap-x-2 border-b border-rule-subtle py-1.5 last:border-b-0">
          <span className="min-w-14 shrink-0 text-ink-3 tabular">
            {r.file ? `${r.file} · ` : ""}Row {r.row}
          </span>
          <span className="min-w-0 text-ink-2 [overflow-wrap:anywhere]">{r.old_name}</span>
          <span aria-hidden className="text-ink-3">→</span>
          <span className="min-w-0 text-ink [overflow-wrap:anywhere]">{r.new_name}</span>
        </li>
      ))}
      {more ? <li className="py-1.5 text-ink-3">and {more} more</li> : null}
    </ul>
    </div>
  );
}

function JobReport({ job, canApply, onApply, onDryRun, dryRunning, applying, applyError }: { job: ImportJob; canApply: boolean; onApply: (confirmRenames: boolean) => void; onDryRun?: () => void; dryRunning: boolean; applying: boolean; applyError: ApiError | null }) {
  const { dayClock } = useLocale();
  const [entityFilter, setEntityFilter] = useState<string>(ANY);
  const report = job.report;
  const entities = useMemo(() => (report ? ENTITY_ORDER.filter((e) => report.entities[e]) : []), [report]);
  const rejected = useMemo(() => {
    if (!report) return [];
    return entities.flatMap((e) => (report.entities[e]?.rejected ?? []).map((r, i) => ({ id: `${e}-${r.row}-${i}`, entity: e, ...r }))).filter((r) => entityFilter === ANY || r.entity === entityFilter);
  }, [report, entities, entityFilter]);

  const totals = entities.reduce(
    (acc, e) => {
      const x = report!.entities[e]!;
      return { creates: acc.creates + x.creates, updates: acc.updates + x.updates, unchanged: acc.unchanged + x.unchanged, rejected: acc.rejected + x.rejected.length };
    },
    { creates: 0, updates: 0, unchanged: 0, rejected: 0 },
  );

  const nothingToApply = totals.creates + totals.updates === 0;
  // Rows that would give a product another name: an old file's SKU can now be on a product made by hand.
  const renames = report?.renamed_products ?? [];
  const [renamesChecked, setRenamesChecked] = useState(false);

  const rejectedColumns: DataTableColumn<(typeof rejected)[number]>[] = [
    {
      key: "entity",
      header: "Type",
      render: (r) => (
        <Pill size="sm" tone="neutral">
          {ENTITY_LABEL[r.entity]}
        </Pill>
      ),
    },
    { key: "row", header: "Row", numeric: true, render: (r) => r.row },
    { key: "reason", header: "Reason", render: (r) => <span className="text-ink break-words">{r.reason}</span> },
    {
      key: "data",
      header: "Data",
      render: (r) => (
        <span className="font-mono text-[12px] text-ink-2 break-words" title={JSON.stringify(r.data, null, 2)}>
          {Object.entries(r.data ?? {})
            .slice(0, 4)
            .map(([k, v]) => `${k}=${String(v)}`)
            .join("  ")}
        </span>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-6 rounded-panel border border-rule bg-surface p-4">
      <DescriptionList
        layout="grid"
        items={[
          { term: "Status", detail: statusDot(job) },
          { term: "Run", detail: job.dry_run ? "Check: nothing was changed" : "Import" },
          { term: "Files", detail: job.file_names.join(", ") },
          { term: "Finished", detail: job.finished_at ? dayClock(job.finished_at) : "—" },
        ]}
      />
      {RUNNING.has(job.status) ? <p className="text-ink-2">The files are being processed. This page refreshes every few seconds.</p> : null}
      {/* An apply the server refused over renames (not confirmed, or not in the dry run it applies). */}
      {job.error && job.error_code === "renames_not_confirmed" ? (
        // Said in this page's words (Check, Import); a fresh check lists the renames as they are now.
        <div className="flex flex-col items-start gap-3">
          <InlineError error={RENAMES_REFUSED} />
          <RefusedRenames error={job.error} />
          {onDryRun ? <Button isPending={dryRunning} isDisabled={dryRunning} onPress={onDryRun}>Check again</Button> : <p className="text-[13px] text-ink-2">Choose the files and check again.</p>}
        </div>
      ) : job.error ? (
        <InlineError error={{ message: job.error, remedy: "Fix the export or the mapping and check again." }} />
      ) : null}

      {report ? (
        <>
          <div>
            <SectionLabel className="mb-2.5">Summary</SectionLabel>
            <div className="flex flex-wrap gap-x-8 gap-y-3 rounded-panel bg-surface-2/60 px-4 py-3">
              <Stat label="New" value={totals.creates} tone="paid" />
              <Stat label="Updated" value={totals.updates} />
              <Stat label="Unchanged" value={totals.unchanged} />
              <Stat label="Rejected" value={totals.rejected} tone={totals.rejected ? "alert" : "default"} />
              <Stat label="Warnings" value={report.warnings.length} tone={report.warnings.length ? "alert" : "default"} />
            </div>
            <Group className="mt-3 overflow-x-auto">
            <table className="w-full text-[14px] leading-5">
              <thead>
                <tr className="text-left text-[12.5px] text-ink-3">
                  <th className="px-3 py-2 font-medium border-b border-rule-subtle">Type</th>
                  <th className="px-3 py-2 text-right font-medium border-b border-rule-subtle">New</th>
                  <th className="px-3 py-2 text-right font-medium border-b border-rule-subtle">Updated</th>
                  <th className="px-3 py-2 text-right font-medium border-b border-rule-subtle">Unchanged</th>
                  <th className="px-3 py-2 text-right font-medium border-b border-rule-subtle">Rejected</th>
                </tr>
              </thead>
              <tbody>
                {entities.map((e) => {
                  const x = report.entities[e]!;
                  return (
                    <tr key={e} className="border-b border-rule-subtle tabular last:border-b-0">
                      <td className="px-3 py-2 text-ink">{ENTITY_LABEL[e]}</td>
                      <td className="px-3 py-2 text-right">{x.creates}</td>
                      <td className="px-3 py-2 text-right">{x.updates}</td>
                      <td className="px-3 py-2 text-right text-ink-2">{x.unchanged}</td>
                      <td className={`px-3 py-2 text-right ${x.rejected.length ? "text-status-alert" : "text-ink-2"}`}>{x.rejected.length}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </Group>
          </div>

          {report.warnings.length ? (
            <div>
              <SectionLabel className="mb-2.5">Warnings</SectionLabel>
              <Warnings warnings={report.warnings} />
            </div>
          ) : null}

          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
              <SectionLabel>Rejected rows</SectionLabel>
              <Select
                aria-label="Filter rejected rows by type"
                variant="toolbar"
                selectedKey={entityFilter}
                onSelectionChange={(k) => setEntityFilter(k ?? ANY)}
                items={[{ id: ANY, label: "Every type" }, ...entities.map((e) => ({ id: e, label: ENTITY_LABEL[e] }))]}
              />
            </div>
            <DataTable aria-label="Rejected rows" columns={rejectedColumns} rows={rejected} rowKey={(r) => r.id} emptyState={<EmptyState variant="centred" title="No rejected rows" hint="Every row was accepted." />} />
          </div>

          {job.dry_run && job.status === "dry_run_complete" ? (
            <div className="flex flex-wrap items-center gap-3 rounded-panel border border-rule bg-surface-2/40 px-4 py-3">
              {renames.length ? (
                <div className="flex basis-full flex-col gap-2">
                  <SectionLabel>Renamed products</SectionLabel>
                  <ul aria-label="Renamed products" className="flex max-h-60 flex-col overflow-y-auto text-[14px]">
                    {renames.map((r, i) => (
                      <li key={`${i}:${r.file ?? ""}:${r.row}`} className="flex flex-wrap gap-x-2 border-b border-rule-subtle py-1.5 last:border-b-0">
                        <span className="min-w-14 shrink-0 text-ink-3 tabular">
                          {r.file ? `${r.file} · ` : ""}Row {r.row}
                        </span>
                        <span className="min-w-0 text-ink-2 [overflow-wrap:anywhere]">{r.old_name}</span>
                        <span aria-hidden className="text-ink-3">→</span>
                        <span className="min-w-0 text-ink [overflow-wrap:anywhere]">{r.new_name}</span>
                      </li>
                    ))}
                  </ul>
                  <Checkbox isSelected={renamesChecked} onChange={setRenamesChecked} isDisabled={!canApply}>
                    Rename {renames.length === 1 ? "this product" : `these ${renames.length} products`}
                  </Checkbox>
                </div>
              ) : null}
              <div className="min-w-0 flex-1 basis-[220px]">
                <p className="font-medium text-ink">Ready to import</p>
                <p className="text-[13px] text-ink-2">{!canApply ? "Only an Admin can import." : nothingToApply ? "Nothing to import: every row is unchanged or rejected." : "Imports the same files with the same mapping. Rejected rows stay out."}</p>
              </div>
              <Button variant="primary" isDisabled={!canApply || nothingToApply || (renames.length > 0 && !renamesChecked)} isPending={applying} onPress={() => onApply(renames.length > 0 && renamesChecked)}>
                Import {totals.creates + totals.updates} {totals.creates + totals.updates === 1 ? "change" : "changes"}
              </Button>
              <InlineError error={applyError} className="basis-full" />
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
