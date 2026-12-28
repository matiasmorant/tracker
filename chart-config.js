export const METRICS = [
  { id: 'mean',    label: 'Mean',    color: '#4f46e5' },
  { id: 'dayMean', label: 'Day Mean', color: '#10b981' },
  { id: 'sum',     label: 'Sum',     color: '#10b981' },
  { id: 'count',   label: 'Count',   color: '#f59e0b' },
  { id: 'min',     label: 'Min',     color: '#ef4444' },
  { id: 'q1',      label: 'Q1',      color: '#8b5cf6' },
  { id: 'median',  label: 'Median',  color: '#ec4899' },
  { id: 'q3',      label: 'Q3',      color: '#06b6d4' },
  { id: 'max',     label: 'Max',     color: '#1e293b' },
  { id: 'first',   label: 'First',   color: '#6366f1' },
  { id: 'last',    label: 'Last',    color: '#6366f1' },
];

export const DEFAULT_CHART_SETTINGS = {
  period: 'none',
  logScale: false,
  runningMetric: '',
  window: 7,
  range: 'all',
  customDays: 30,
  compareSeriesIds: [],
};

const PERIOD_OPTIONS = ['none', 'day', 'week', 'month', 'quarter', 'year'];
export const DEFAULT_ANALYSIS_PERIODS = ['day'];

export const STAT_OPTIONS = METRICS.map(({ id, label, color }) => ({ value: id, label, color }));
export const PERIOD_SELECT_OPTIONS = PERIOD_OPTIONS.map(val => ({
  value: val,
  label: val === 'none' ? 'Raw Data' : val[0].toUpperCase() + val.slice(1),
}));

export function normalizeAnalysisSelection(raw, legacyPeriod = DEFAULT_ANALYSIS_PERIODS[0]) {
  if (!Array.isArray(raw)) return [];
  if (raw.every(item => typeof item === 'string')) {
    return raw.length
      ? [{ selection: [...raw], periods: [legacyPeriod] }]
      : [];
  }
  return raw
    .filter(item => item && typeof item === 'object')
    .map(item => ({
      selection: Array.isArray(item.selection) ? [...item.selection] : [],
      periods: Array.isArray(item.periods)
        ? [...item.periods]
        : [item.period ?? legacyPeriod],
      compensateEnds: Boolean(item.compensateEnds),
    }));
}

export function buildAnalysisPlan(analysisSelection) {
  const pairs = [];
  const byKey = new Map();
  let showRaw = analysisSelection.length === 0;

  for (const { selection, periods, compensateEnds } of analysisSelection) {
    for (const period of periods) {
      if (period === 'none') {
        showRaw = true;
        continue;
      }
      for (const mId of selection) {
        const compensated = Boolean(compensateEnds);
        const key = `${period}|${mId}|${compensated}`;
        if (byKey.has(key)) continue;
        const pair = { period, mId, compensateEnds: compensated };
        byKey.set(key, pair);
        pairs.push(pair);
      }
    }
  }

  return { pairs, showRaw, distinctPeriods: new Set(pairs.map(p => p.period)).size };
}

export function normalizeChartViews(raw, legacySettings, legacySelection) {
  if (Array.isArray(raw) && raw.length) {
    return raw.map(v => ({
      chartSettings: {
        ...DEFAULT_CHART_SETTINGS,
        ...(v.chartSettings ?? {}),
        compareSeriesIds: v.chartSettings?.compareSeriesIds ?? [],
      },
      analysisSelection: normalizeAnalysisSelection(
        v.analysisSelection,
        v.chartSettings?.period ?? legacySettings?.period
      ),
    }));
  }
  return [{
    chartSettings: {
      ...DEFAULT_CHART_SETTINGS,
      ...(legacySettings ?? {}),
      compareSeriesIds: legacySettings?.compareSeriesIds ?? [],
    },
    analysisSelection: normalizeAnalysisSelection(legacySelection, legacySettings?.period),
  }];
}
