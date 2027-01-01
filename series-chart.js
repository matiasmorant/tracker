import { format } from './utils.js';
import { calculateStat, calculateRunningMetric, PERIOD_DAYS } from './analytics.js';
import db from './db.js';
import SeriesChartConfig from './series-chart-config.js';
import {
  METRICS,
  DEFAULT_CHART_SETTINGS,
  normalizeAnalysisSelection,
  normalizeChartViews,
  buildAnalysisPlan,
} from './chart-config.js';
import ChronosChart from './chronos-chart.js';

const RANGE_DAYS = { day: 1, week: 7, month: 30, quarter: 90, year: 365 };
const COMPARISON_COLORS = ['#ec4899', '#10b981', '#f59e0b', '#06b6d4', '#8b5cf6', '#14b8a6', '#f97316'];

function isDarkMode() {
  return document.documentElement.classList.contains('dark');
}

const toChartPoint = p => ({
  x: p.timestamp,
  y: p.value,
  ...(p.estimated ? { estimated: true, actual: p.actual } : {}),
});

const SeriesChart = () => {
  // ── state ─────────────────────────────────────────────────────────────────
  let series         = null;
  let entries        = [];
  let allSeries      = [];
  let views          = normalizeChartViews();
  let activeView     = 0;
  let collapsed      = true;
  let isDark         = isDarkMode();
  let loadedSeriesId = null;
  let chartData      = { datasets: [] };
  let chartOptions   = {};
  let themeObserver  = null;

  const currentView = () => views[activeView] ?? views[0];

  // ── data ──────────────────────────────────────────────────────────────────

  async function loadData(seriesId) {
    series    = await db.series.get(parseInt(seriesId));
    entries   = await db.entries.where({seriesId: parseInt(seriesId)}).toArray();
    entries.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
    allSeries = await db.series.toArray();

    views = normalizeChartViews(
      series.config?.chartViews,
      series.config?.chartSettings,
      series.config?.analysisSelection
    );
    activeView = Math.min(Math.max(0, series.config?.activeChartView ?? 0), views.length - 1);
    m.redraw();
  }

  async function persistViews() {
    if (!series) return;
    series.config = {
      ...series.config,
      chartViews: views,
      activeChartView: activeView,
      chartSettings: currentView().chartSettings,
      analysisSelection: currentView().analysisSelection,
    };
    await db.updateSeries(series.id, series);
  }

  async function updateChart() {
    if (!entries.length) {
      chartData = { datasets: [] };
      m.redraw();
      return;
    }

    const { chartSettings, analysisSelection } = currentView();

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
    const { pairs, showRaw, distinctPeriods } = buildAnalysisPlan(analysisSelection);
    const baseWidth = 2;
    const minDays = Math.min(...(pairs.length ? pairs.map(p => PERIOD_DAYS[p.period] || 1) : [1]));
    const periodStyle = (period) => {
      const ratio = (PERIOD_DAYS[period] || 1) / minDays;
      // Thickness scales with duration ratio (cube-root to stay usable); shortest = baseWidth.
      const borderWidth = baseWidth * Math.pow(ratio, .9);
      // Opacity decreases with longer periods; year/day lands ~0.13 (within ~0.1-0.3).
      const opacity = Math.max(0.12, Math.min(1, Math.pow(ratio, -0.35)));
      return { borderWidth, opacity };
    };

    function addSeries(seriesEntries, label, color, isComparison = false) {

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
        const { period, compensateEnds } = pairs[0];
        const points = calculateStat(seriesEntries, 'mean', period, { compensateEnds })
          .map(toChartPoint);
        const { borderWidth, opacity } = periodStyle(period);

        if (points.length > 0) {
          datasets.push({
            label: `${label} (mean)`,
            data: points,
            borderColor: color,
            borderWidth,
            borderDash: [10, 2],
            tension: 0.2,
            opacity,
          });
        }
        return;
      }

      if (showRaw) pushRaw();

      const orderedPairs = [...pairs].sort((a, b) => Number(a.compensateEnds) - Number(b.compensateEnds));
      for (const { period, mId, compensateEnds } of orderedPairs) {
        const metric = METRICS.find(x => x.id === mId);
        if (!metric) continue;
        const points = calculateStat(seriesEntries, mId, period, { compensateEnds });
        const chartPoints = points.map(toChartPoint);
        const { borderWidth, opacity } = periodStyle(period);

        if (chartPoints.length > 0) {
          const metricLabel = [
            metric.label,
            ...(distinctPeriods > 1 ? [`(${period})`] : []),
            ...(compensateEnds ? ['(compensated)'] : []),
          ].join(' ');
          datasets.push({
            label: metricLabel,
            data: chartPoints,
            borderColor: metric.color,
            borderWidth,
            tension: 0.2,
            opacity,
          });

          if (rId && win >= 2) {
            const runningPoints = calculateRunningMetric(
              points, rId, win
            ).map(p => ({ x: p.timestamp, y: p.value }));

            if (runningPoints.length > 0) {
              datasets.push({
                label: `Rolling ${metricLabel} (${rId})`,
                data: runningPoints,
                borderColor: metric.color,
                borderDash: [8, 4],
                borderWidth: Math.max(1.5, borderWidth * 0.75),
                pointRadius: 0,
                hidePoints: true,
                opacity,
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
    const v = views[activeView];
    if (updatedSeries.config && v) {
      if (updatedSeries.config.chartSettings) {
        v.chartSettings = { ...v.chartSettings, ...updatedSeries.config.chartSettings };
      }
      if (updatedSeries.config.analysisSelection) {
        v.analysisSelection = normalizeAnalysisSelection(
          updatedSeries.config.analysisSelection,
          v.chartSettings.period
        );
      }
      persistViews();
    }
    updateChart();
  }

  function goView(index) {
    activeView = (index + views.length) % views.length;
    persistViews();
    updateChart();
  }

  function addView() {
    const v = currentView();
    views = [...views, {
      chartSettings: { ...v.chartSettings, compareSeriesIds: [...(v.chartSettings.compareSeriesIds ?? [])] },
      analysisSelection: v.analysisSelection.map(s => ({
        ...s,
        selection: [...(s.selection ?? [])],
        periods: [...(s.periods ?? [])],
      })),
    }];
    activeView = views.length - 1;
    collapsed = false;
    persistViews();
    updateChart();
  }

  function removeView() {
    if (views.length <= 1) return;
    views = views.filter((_, i) => i !== activeView);
    activeView = Math.min(activeView, views.length - 1);
    persistViews();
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

      const view = currentView();
      const multi = views.length > 1;

      return m('.wa-stack.gap-0.bg-default.overflow-hidden.h-full',

        // ── Chart ──────────────────────────────────────────────────────────
        m(ChronosChart, {
          data:    chartData,
          options: chartOptions,
        }),

        // ── Toolbar ────────────────────────────────────────────────────────
        m('.wa-cluster.px-4.py-0.gap-2.items-center',
          m([button, '.plain.small'], { onclick: handleToggleCollapsed, },
            m(icon(collapsed ? 'chevron-down' : 'chevron-up')),
            m(Label, collapsed ? 'Statistics' : 'Hide')
          ),
          m('.wa-cluster.gap-1.items-center.ml-auto',
            multi && m([button, '.plain.small'], { onclick: () => goView(activeView - 1), 'aria-label': 'Previous view' },
              m(icon`chevron-left`)
            ),
            multi && m('.wa-cluster.gap-1.items-center',
              views.map((_, i) =>
                m('span', {
                  onclick: () => goView(i),
                  title: `View ${i + 1}`,
                  style: {
                    width: '6px', height: '6px', borderRadius: '50%', cursor: 'pointer', display: 'inline-block',
                    background: i === activeView ? 'var(--wa-color-brand-fill-loud, #4f46e5)' : 'currentColor',
                    opacity: i === activeView ? '1' : '0.35',
                  },
                })
              )
            ),
            multi && m([button, '.plain.small'], { onclick: () => goView(activeView + 1), 'aria-label': 'Next view' },
              m(icon`chevron-right`)
            ),
            m([button, '.plain.small'], { onclick: addView, title: 'Add view' },
              m(icon`plus`)
            ),
            multi && m([button, '.plain.small.danger'], { onclick: removeView, title: 'Delete view' },
              m(icon`trash`)
            ),
          ),
        ),

        // ── Config panel ───────────────────────────────────────────────────
        collapsed
          ? null
          : m(SeriesChartConfig, {
              seriesId: attrs.seriesId,
              chartSettings: view.chartSettings,
              analysisSelection: view.analysisSelection,
              onChange: ({ chartSettings, analysisSelection }) => {
                const v = views[activeView];
                v.chartSettings = chartSettings;
                v.analysisSelection = normalizeAnalysisSelection(analysisSelection, chartSettings.period);
                persistViews();
                updateChart();
              },
            })
      );
    },
  };
};

export default SeriesChart;