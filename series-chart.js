import { format } from './utils.js';
import { calculateStat, calculateRunningMetric } from './analytics.js';
import db from './db.js';
import SeriesChartConfig, { normalizeAnalysisSelection } from './series-chart-config.js';
import ChronosChart from './chronos-chart.js';

const METRICS = [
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

const DEFAULT_CHART_SETTINGS = {
  period: 'none',
  logScale: false,
  runningMetric: '',
  window: 7,
  range: 'all',
  customDays: 30,
  compareSeriesIds: [],
};

const RANGE_DAYS = { day: 1, week: 7, month: 30, quarter: 90, year: 365 };
const COMPARISON_COLORS = ['#ec4899', '#10b981', '#f59e0b', '#06b6d4', '#8b5cf6', '#14b8a6', '#f97316'];

function isDarkMode() {
  return document.documentElement.classList.contains('dark');
}

const SeriesChart = () => {
  // ── state ─────────────────────────────────────────────────────────────────
  let series            = null;
  let entries           = [];
  let allSeries         = [];
  let chartSettings     = { ...DEFAULT_CHART_SETTINGS };
  let analysisSelection = [];
  let collapsed         = true;
  let isDark            = isDarkMode();
  let loadedSeriesId    = null;
  let chartData         = { datasets: [] };
  let chartOptions      = {};
  let themeObserver     = null;

  // ── data ──────────────────────────────────────────────────────────────────

  async function loadData(seriesId) {
    series    = await db.series.get(parseInt(seriesId));
    entries   = await db.entries.where({seriesId: parseInt(seriesId)}).toArray();
    entries.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
    allSeries = await db.series.toArray();

    if (series.config?.chartSettings) {
      chartSettings = {
        ...DEFAULT_CHART_SETTINGS,
        ...series.config.chartSettings,
        compareSeriesIds: series.config.chartSettings.compareSeriesIds ?? [],
      };
    }
    analysisSelection = normalizeAnalysisSelection(
      series.config?.analysisSelection,
      chartSettings.period
    );
    m.redraw();
  }

  async function updateChart() {
    if (!entries.length) {
      chartData = { datasets: [] };
      m.redraw();
      return;
    }

    // Compute viewDays
    let viewDays = 0;
    if (chartSettings.range !== 'all') {
      viewDays = (chartSettings.range === 'custom' && chartSettings.customDays)
        ? chartSettings.customDays
        : ( RANGE_DAYS[chartSettings.range] ?? 0 );
    } else if (entries.length > 0) {
      const first = new Date(entries[0].timestamp);
      const last  = new Date(entries[entries.length - 1].timestamp);
      viewDays = Math.max(1, Math.ceil((last - first) / 864e5));
    }

    const datasets = [];
    const rId = chartSettings.runningMetric;
    const win = chartSettings.window;

    function addSeries(seriesEntries, label, color, isComparison = false) {
      const pairs = [];
      const seen = new Set();
      let showRaw = analysisSelection.length === 0;

      for (const { selection, periods } of analysisSelection) {
        for (const period of periods) {
          if (period === 'none') {
            showRaw = true;
            continue;
          }
          for (const mId of selection) {
            const key = `${period}|${mId}`;
            if (seen.has(key)) continue;
            seen.add(key);
            pairs.push({ period, mId });
          }
        }
      }

      const distinctPeriods = new Set(pairs.map(p => p.period)).size;
      const suffix = period => (period === 'day' ? '' : ' 12:00:00.000Z');

      const pushRaw = () => {
        datasets.push({
          label,
          data: seriesEntries.map(e => ({ x: e.timestamp, y: e.value })),
          borderColor: color,
          borderWidth: isComparison ? 1.5 : 2,
          tension: 0.2,
          borderDash: isComparison ? [10, 2] : [],
        });

        if (!isComparison && rId && win >= 2) {
          const runningPoints = calculateRunningMetric(
            seriesEntries, rId, win
          ).map(p => ({ x: p.timestamp, y: p.value }));

          if (runningPoints.length > 0) {
            datasets.push({
              label: `Rolling ${METRICS.find(m => m.id === rId)?.label ?? rId}`,
              data: runningPoints,
              borderColor: '#f59e0b',
              borderDash: [10, 2],
              borderWidth: 1.5,
              pointRadius: 0,
              hidePoints: true,
            });
          }
        }
      };

      if (isComparison) {
        if (!pairs.length) {
          pushRaw();
          return;
        }
        const period = pairs[0].period;
        const points = calculateStat(seriesEntries, 'mean', period)
          .map(p => ({ x: p.timestamp + suffix(period), y: p.value }));

        if (points.length > 0) {
          datasets.push({
            label: `${label} (mean)`,
            data: points,
            borderColor: color,
            borderWidth: 1.5,
            borderDash: [10, 2],
            tension: 0.2,
          });
        }
        return;
      }

      if (showRaw) pushRaw();

      for (const { period, mId } of pairs) {
        const metric = METRICS.find(x => x.id === mId);
        if (!metric) continue;
        const points = calculateStat(seriesEntries, mId, period);
        const chartPoints = points.map(p => ({ x: p.timestamp + suffix(period), y: p.value }));

        if (chartPoints.length > 0) {
          const metricLabel = distinctPeriods > 1
            ? `${metric.label} (${period})`
            : metric.label;
          datasets.push({
            label: metricLabel,
            data: chartPoints,
            borderColor: metric.color,
            borderWidth: 2,
            tension: 0.2,
          });

          if (rId && win >= 2) {
            const runningPoints = calculateRunningMetric(
              points, rId, win
            ).map(p => ({ x: p.timestamp + suffix(period), y: p.value }));

            if (runningPoints.length > 0) {
              datasets.push({
                label: `Rolling ${metricLabel} (${rId})`,
                data: runningPoints,
                borderColor: metric.color,
                borderDash: [8, 4],
                borderWidth: 1.5,
                pointRadius: 0,
                hidePoints: true,
              });
            }
          }
        }
      }
    }

    // Primary series
    addSeries(entries, series.name, '#4f46e5', false);

    // Comparison series
    if (chartSettings.compareSeriesIds?.length) {
      let colorIndex = 0;
      for (const compareId of chartSettings.compareSeriesIds) {
        const compareSeries = allSeries.find(s => s.id === compareId);
        if (!compareSeries) continue;

        const compareEntries = await db.entries.where({seriesId: compareId}).toArray();
        if (!compareEntries.length) continue;

        const allGroups    = await db.groups.toArray();
        const compareGroup = allGroups.find(g => g.name === compareSeries.group);
        const color        = compareGroup
          ? compareGroup.color
          : COMPARISON_COLORS[colorIndex % COMPARISON_COLORS.length];

        addSeries(compareEntries, compareSeries.name, color, true);
        colorIndex++;
      }
    }

    isDark = isDarkMode();
    chartOptions = {
      logScale: chartSettings.logScale,
      darkMode: isDark,
      viewDays,
      grid: {
        show: true,
        color: isDark ? '#334155' : '#e5e7eb',
      },
      axis: {
        show: true,
        color: isDark ? '#cbd5e1' : '#6b7280',
        fontSize: 11,
      },
      valueFormatter: value => {
        if (series?.type === 'time') return format.duration(value, true);
        return Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 });
      },
    };

    chartData = { datasets };
    m.redraw();
  }

  // ── event handlers ────────────────────────────────────────────────────────

  function handleToggleCollapsed() {
    collapsed = !collapsed;
    m.redraw();
  }

  function handleConfigUpdated({ series: updatedSeries }) {
    if (updatedSeries.config) {
      if (updatedSeries.config.chartSettings) {
        chartSettings = { ...chartSettings, ...updatedSeries.config.chartSettings };
      }
      if (updatedSeries.config.analysisSelection) {
        analysisSelection = normalizeAnalysisSelection(
          updatedSeries.config.analysisSelection,
          chartSettings.period
        );
      }
    }
    updateChart();
  }

  // ── lifecycle ─────────────────────────────────────────────────────────────

  return {
    async oninit({ attrs }) {
      if (attrs.seriesId) {
        loadedSeriesId = attrs.seriesId;
        await loadData(attrs.seriesId);
        updateChart();
      }
    },

    async onbeforeupdate({ attrs }) {
      if (attrs.seriesId && attrs.seriesId !== loadedSeriesId) {
        loadedSeriesId = attrs.seriesId;
        await loadData(attrs.seriesId);
        updateChart();
      }
    },

    oncreate() {
      themeObserver = new MutationObserver(() => {
        const wasDark = isDark;
        isDark = isDarkMode();
        if (wasDark !== isDark) updateChart();
      });
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class'],
      });
    },

    onremove() {
      themeObserver?.disconnect();
    },

    view({ attrs }) {
      if (!series) {
        return m('.wa-cluster.p-6.text-quiet', [m('wa-spinner'), m('span','Loading…')] );
      }

      return m('.wa-stack.gap-0.bg-default.overflow-hidden.h-full',

        // ── Chart ──────────────────────────────────────────────────────────
        m(ChronosChart, {
          data:    chartData,
          options: chartOptions,
        }),

        // ── Toolbar ────────────────────────────────────────────────────────
        m('.wa-cluster.px-4.py-0',
          m([button, '.plain.small'], { onclick: handleToggleCollapsed, },
            m(icon(collapsed ? 'chevron-down' : 'chevron-up')),
            m(Label, collapsed ? 'Statistics' : 'Hide')
          )
        ),

        // ── Config panel ───────────────────────────────────────────────────
        collapsed
          ? null
          : m(SeriesChartConfig, {
              seriesId: attrs.seriesId,
              onConfigUpdated: handleConfigUpdated,
            })
      );
    },
  };
};

export default SeriesChart;