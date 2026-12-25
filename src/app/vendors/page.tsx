import { scope } from "@/lib/vertical";
import { labelsFor, type VerticalLabels } from "@/lib/vertical-labels";
import Link from "next/link";
import { redirect } from "next/navigation";
import { buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { VendorListFilters } from "@/components/vendor-list-filters";
import { RankBadge } from "@/components/rank-badge";
import {
  STATUS_COLORS,
  MARKET_LEVEL_COLORS,
  VENDOR_STATUS_LABELS,
  VENDOR_TYPE_LABELS,
  type VendorStatus,
  type VendorType,
  type MarketLevel,
} from "@/lib/enums";
import { formatDistanceToNow } from "date-fns";
import { WhatsAppButton } from "@/components/whatsapp-button";
import { CallButton } from "@/components/call-button";
import { CallOutcomeButtons } from "@/components/call-outcome-buttons";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

// compact drift indicator — only for the meaningful states
function DriftTag({ s, labels }: { s: string; labels: VerticalLabels }) {
  if (s === "YES_CONFIRMED")
    return (
      <span className="shrink-0 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
        {labels.fitChipConfirmed}
      </span>
    );
  if (s === "LIKELY")
    return (
      <span className="shrink-0 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-700">
        {labels.fitChipLikely}
      </span>
    );
  return null;
}

// Call-outcome chip: how many unanswered calls, and the latest quality verdict.
function CallTag({ outcomes }: { outcomes: (string | null)[] }) {
  const noAnswer = outcomes.filter((o) => o === "NO_ANSWER").length;
  const verdict = outcomes.find((o) => o === "QUALITY" || o === "WASTE");
  return (
    <>
      {noAnswer > 0 && (
        <span className="shrink-0 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
          📵 ×{noAnswer}
        </span>
      )}
      {verdict === "QUALITY" && (
        <span className="shrink-0 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
          ⭐ Quality
        </span>
      )}
      {verdict === "WASTE" && (
        <span className="shrink-0 rounded-full bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-700">
          🗑 Waste
        </span>
      )}
    </>
  );
}

export default async function VendorsListPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    state?: string;
    tier?: string;
    type?: string;
    status?: string;
    drift?: string;
    marketLevel?: string;
    supply?: string;
    call?: string;
    sort?: string;
    page?: string;
  }>;
}) {
  const { db, verticalId } = await scope();
  const labels = labelsFor(verticalId);
  const params = await searchParams;
  // Default landing view = "Pending to connect" (status NEW). A bare /vendors
  // visit (e.g. from the bottom nav) redirects so the pending filter is on by
  // default; any explicit filter/param skips this.
  if (Object.keys(params).length === 0) redirect("/vendors?status=NEW");
  const page = Math.max(1, parseInt(params.page ?? "1", 10) || 1);
  const skip = (page - 1) * PAGE_SIZE;

  const where: Record<string, unknown> = {};
  if (params.state) where.state = params.state;
  if (params.tier) where.tier = params.tier;
  if (params.type) where.type = params.type;
  // Wrong suppliers are pulled out of every type view — only shown when explicitly filtered.
  if (params.status) where.status = params.status;
  else where.status = { not: "WRONG_SUPPLIER" };
  if (params.drift) where.driftStatus = params.drift;
  if (params.marketLevel) where.marketLevel = params.marketLevel;
  if (params.supply === "1") where.rank = { not: null };
  // Call-outcome filter: vendors with at least one logged call of that outcome.
  if (params.call && ["NO_ANSWER", "QUALITY", "WASTE"].includes(params.call))
    where.interactions = { some: { outcome: params.call } };
  if (params.q) {
    const q = params.q;
    where.OR = [
      { name: { contains: q, mode: "insensitive" } },
      { city: { contains: q, mode: "insensitive" } },
      { phones: { some: { phone: { contains: q } } } },
    ];
  }

  // Default sort = supply rank (ranked suppliers first, #1 at top), then volume.
  const sort = params.sort ?? "rank";
  const orderBy =
    sort === "volume"
      ? [{ volumeScore: { sort: "desc", nulls: "last" } as const }, { updatedAt: "desc" as const }]
      : sort === "recent"
        ? [{ updatedAt: "desc" as const }]
        : [
            { rank: { sort: "asc", nulls: "last" } as const },
            { volumeScore: { sort: "desc", nulls: "last" } as const },
            { bchRelevance: "desc" as const },
          ];

  const [vendors, total, distinctStates, typeGroups, statusGroups] = await Promise.all([
    db.vendor.findMany({
      where,
      orderBy,
      skip,
      take: PAGE_SIZE,
      include: {
        phones: { take: 1, orderBy: [{ verified: "desc" }, { id: "asc" }] },
        emails: { take: 1, orderBy: [{ id: "asc" }] },
        interactions: { select: { outcome: true }, orderBy: { occurredAt: "desc" }, take: 20 },
      },
    }),
    db.vendor.count({ where }),
    db.vendor.findMany({
      where: { state: { not: null } },
      select: { state: true },
      distinct: ["state"],
      orderBy: { state: "asc" },
    }),
    // Per-type totals for the quick-filter chips (wrong suppliers are excluded everywhere).
    db.vendor.groupBy({
      by: ["type"],
      where: { status: { not: "WRONG_SUPPLIER" } },
      _count: { _all: true },
    }),
    // Per-status totals for the funnel chips (New → Contacted → Order placed → Active),
    // plus the Wrong-supplier bucket.
    db.vendor.groupBy({
      by: ["status"],
      _count: { _all: true },
    }),
  ]);

  const states = distinctStates
    .map((s) => s.state)
    .filter((s): s is string => Boolean(s));

  const typeCounts: Record<string, number> = {};
  for (const g of typeGroups) typeCounts[g.type] = g._count._all;
  const statusCounts: Record<string, number> = {};
  for (const g of statusGroups) statusCounts[g.status] = g._count._all;
  // "Pending to connect" = vendors still at the top of the funnel (status NEW).
  const pendingCount = statusCounts["NEW"] ?? 0;
  const wrongCount = statusCounts["WRONG_SUPPLIER"] ?? 0;

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="px-4 pt-5 pb-28 space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-neutral-100">Vendors</h1>
          <p className="text-sm text-slate-500 dark:text-neutral-400">
            {total.toLocaleString()} supply-side vendors · page {page} of{" "}
            {pages}
          </p>
        </div>
        <div className="flex gap-2">
          <Link
            href="/vendors/new"
            className={buttonVariants()}
          >
            Add vendor
          </Link>
        </div>
      </div>

      <Card>
        <CardContent className="p-4">
          <VendorListFilters
            states={states}
            pendingCount={pendingCount}
            typeCounts={typeCounts}
            wrongCount={wrongCount}
            statusCounts={statusCounts}
            verticalId={verticalId}
          />
        </CardContent>
      </Card>

      {vendors.length === 0 ? (
        <Card>
          <CardContent className="p-12 text-center text-sm text-slate-500 dark:text-neutral-400">
            No vendors match these filters.{" "}
            <Link
              href="/vendors"
              className="text-red-600 underline"
            >
              Clear filters
            </Link>{" "}
            or{" "}
            <Link
              href="/vendors/new"
              className="text-red-600 underline"
            >
              add one manually
            </Link>
            .
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Stacked vendor cards: everything sits vertically below the name — no horizontal swiping on mobile or narrow desktop columns. */}
          <div className="space-y-3">
            {vendors.map((v) => {
              const location = [v.city, v.state].filter(Boolean).join(", ");
              const phone = v.phones[0]?.phone;
              const email = v.emails[0]?.email;
              return (
                <div
                  key={v.id}
                  className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs"
                >
                  <Link
                    href={`/vendors/${v.id}`}
                    className="block min-w-0 rounded-lg focus-visible:outline-2 focus-visible:outline-red-500"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-start gap-2">
                        {v.rank ? (
                          <RankBadge rank={v.rank} className="shrink-0 mt-0.5" />
                        ) : null}
                        <div className="min-w-0">
                          <div className="font-semibold leading-snug text-slate-900">
                            {v.name}
                          </div>
                          <div className="mt-0.5 text-xs text-slate-500">
                            {location || "Location not recorded"}
                          </div>
                        </div>
                      </div>
                      {v.marketLevel ? (
                        <Badge
                          variant="outline"
                          className={`shrink-0 ${MARKET_LEVEL_COLORS[v.marketLevel as MarketLevel] ?? ""}`}
                        >
                          {labels.marketShort[v.marketLevel as MarketLevel] ?? v.marketLevel}
                        </Badge>
                      ) : null}
                    </div>

                    <div className="mt-2.5 space-y-0.5 text-xs text-slate-700">
                      <div className="font-mono">
                        {phone ?? "No phone listed"}
                      </div>
                      {email ? (
                        <div className="truncate text-slate-500">{email}</div>
                      ) : null}
                    </div>

                    {v.notes ? (
                      <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-slate-600">
                        {v.notes}
                      </p>
                    ) : null}

                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className="bg-slate-50 text-slate-600">
                        {VENDOR_TYPE_LABELS[v.type as VendorType] ?? v.type}
                      </Badge>
                      <Badge
                        variant="outline"
                        className={STATUS_COLORS[v.status as VendorStatus] ?? ""}
                      >
                        {VENDOR_STATUS_LABELS[v.status as VendorStatus] ?? v.status}
                      </Badge>
                      <DriftTag s={v.driftStatus} labels={labels} />
                      <CallTag outcomes={v.interactions.map((i) => i.outcome)} />
                      {v.volumeScore != null ? (
                        <span className="text-[11px] font-medium text-slate-400">
                          vol {v.volumeScore}
                        </span>
                      ) : null}
                      <span className="ml-auto text-[11px] text-slate-400">
                        {formatDistanceToNow(v.updatedAt, { addSuffix: true })}
                      </span>
                    </div>
                  </Link>

                  <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                    <CallButton phone={phone} vendorName={v.name} />
                    <WhatsAppButton phone={phone} vendorName={v.name} />
                    <CallOutcomeButtons vendorId={v.id} compact />
                    <Link
                      href={`/vendors/${v.id}`}
                      className="ml-auto inline-flex min-h-9 items-center text-xs font-semibold text-slate-700 underline underline-offset-4 hover:text-slate-900"
                    >
                      Details →
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>

          {pages > 1 && (
            <div className="flex justify-center gap-2 pt-4">
              {page > 1 && (
                <Link
                  href={`/vendors?${new URLSearchParams({
                    ...(params as Record<string, string>),
                    page: String(page - 1),
                  })}`}
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  ← Prev
                </Link>
              )}
              <span className="px-3 py-1.5 text-sm text-slate-500 dark:text-neutral-400">
                Page {page} of {pages}
              </span>
              {page < pages && (
                <Link
                  href={`/vendors?${new URLSearchParams({
                    ...(params as Record<string, string>),
                    page: String(page + 1),
                  })}`}
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  Next →
                </Link>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
