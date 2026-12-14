export interface OffsetPageExhaustionInput {
  offset: number;
  pageRows: number;
  requestedLimit: number;
  reportedLimit?: number;
  total: number | null;
  totalIsRowCount?: boolean;
  shortPageExhaustsWithoutTotal?: boolean;
}

export function isOffsetPageExhausted({
  offset,
  pageRows,
  requestedLimit,
  reportedLimit,
  total,
  totalIsRowCount = true,
  shortPageExhaustsWithoutTotal = true,
}: OffsetPageExhaustionInput): boolean {
  if (pageRows === 0) return true;
  const effectiveLimit = reportedLimit !== undefined ? Math.min(requestedLimit, reportedLimit) : requestedLimit;
  const fullPage = pageRows >= effectiveLimit;
  if (total === null) return shortPageExhaustsWithoutTotal ? !fullPage : false;
  const nextOffset = offset + pageRows;
  if (nextOffset < total) return false;
  if (!totalIsRowCount && fullPage) return false;
  if (nextOffset > total && fullPage) return false;
  return true;
}
