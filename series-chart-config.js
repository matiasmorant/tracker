import db from './db.js';
import {PeriodSelector} from './period-selector.js';
import MultiSelect from './multiselect.js';
import MultiSelectWa from './multiselect-wa.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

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

const DEFAULT_SETTINGS = {
  period: 'none',
  logScale: false,
  runningMetric: '',
  window: 7,
  range: 'all',
  customDays: 30,
  compareSeriesIds: [],
};

const PERIOD_OPTIONS = ['none', 'day', 'week', 'month', 'quarter', 'year'];
const DEFAULT_ANALYSIS_PERIODS = ['day'];

const STAT_OPTIONS = METRICS.map(({ id, label, color }) => ({ value: id, label, color }));
const PERIOD_SELECT_OPTIONS = PERIOD_OPTIONS.map(val => ({
  value: val,
  label: val === 'none' ? 'Raw Data' : val[0].toUpperCase() + val.slice(1),
}));

let sentenceSeq = 0;
const newSentenceId = () => `analysis-${++sentenceSeq}`;

export function normalizeAnalysisSelection(raw, legacyPeriod = DEFAULT_ANALYSIS_PERIODS[0]) {
  if (!Array.isArray(raw)) return [];
  if (raw.every(item => typeof item === 'string')) {
    return raw.length
      ? [{ id: newSentenceId(), selection: [...raw], periods: [legacyPeriod] }]
      : [];
  }
  return raw
    .filter(item => item && typeof item === 'object')
    .map(item => ({
      id: item.id ?? newSentenceId(),
      selection: Array.isArray(item.selection) ? [...item.selection] : [],
      periods: Array.isArray(item.periods)
        ? [...item.periods]
        : [item.period ?? legacyPeriod],
    }));
}

// ---------------------------------------------------------------------------
// SeriesChartConfig  –  attrs: { seriesId, onConfigUpdated? }
// ---------------------------------------------------------------------------

const SeriesChartConfig = () => {
  // ── state ─────────────────────────────────────────────────────────────────
  let series            = null;
  let allSeries         = [];
  let chartSettings     = {};
  let analysisSelection = [];
  let loadedSeriesId    = null;
  let onConfigUpdated   = null;

  // ── data ──────────────────────────────────────────────────────────────────

  async function loadData(seriesId) {
    series    = await db.series.get(parseInt(seriesId));
    allSeries = await db.series.toArray();
    chartSettings     = series.config?.chartSettings     ?? {};
    analysisSelection = normalizeAnalysisSelection(
      series.config?.analysisSelection,
      chartSettings.period ?? undefined
    );
    m.redraw();
  }

  async function save() {
    if (!series) return;

    series.config = {
      ...series.config,
      analysisSelection: analysisSelection.map(({ id, selection, periods }) => ({
        id,
        selection: [...selection],
        periods: [...periods],
      })),
      chartSettings: { ...chartSettings },
    };

    await db.series.put(series);
    m.redraw();

    onConfigUpdated?.({ series });
  }

  // ── event handlers ────────────────────────────────────────────────────────

  const onAnalysisChange = (index, sel) => {
    if (index === analysisSelection.length) {
      if (sel.length) {
        analysisSelection = [
          ...analysisSelection,
          { id: newSentenceId(), selection: [...sel], periods: [...DEFAULT_ANALYSIS_PERIODS] },
        ];
        save();
      }
      return;
    }
    if (sel.length === 0) {
      onRemoveSentence(index);
      return;
    }
    analysisSelection = analysisSelection.map((s, i) =>
      i === index ? { ...s, selection: [...sel] } : s
    );
    save();
  };
  const onPeriodsChange       = (index, periods) => {
    if (periods.length === 0) {
      onRemoveSentence(index);
      return;
    }
    analysisSelection = analysisSelection.map((s, i) =>
      i === index ? { ...s, periods: [...periods] } : s
    );
    save();
  };
  const onRemoveSentence      = index => { analysisSelection              = analysisSelection.filter((_, i) => i !== index); save(); };
  const onRunningMetricChange = e      => { chartSettings.runningMetric    = e.target.value;                save(); };
  const onWindowChange        = e      => { chartSettings.window           = parseInt(e.target.value) || 7; save(); };
  const onCompareChange       = sel    => { chartSettings.compareSeriesIds = sel;                           save(); };
  const onSettingChange       = (k, v) => { chartSettings[k]               = v;                             save(); };

  // ── component ─────────────────────────────────────────────────────────────

  return {
    oninit({ attrs }) {
      if (attrs.seriesId) {
        loadedSeriesId = attrs.seriesId;
        loadData(attrs.seriesId);
      }
    },

    onbeforeupdate({ attrs }) {
      if (attrs.seriesId && attrs.seriesId !== loadedSeriesId) {
        loadedSeriesId = attrs.seriesId;
        loadData(attrs.seriesId);
      }
    },

    view({ attrs }) {
      onConfigUpdated = attrs.onConfigUpdated;

      if (!series) {
        return m('.p-4.text-quiet', 'Loading configuration...');
      }

      const otherSeries = allSeries.filter(s => s.id !== series.id);
      const settings    = { ...DEFAULT_SETTINGS, ...chartSettings };
      const Sentence = '.wa-cluster.items-center.gap-2.text-(sm quiet)';

      return m('#configPanel.wa-stack.gap-4.p-4.bg-lowered',

          // ── Axis ──────────────────────────────────────────────────────────
          m([section,'[title=Axis][icon=ruler-combined]'],
            m('.wa-stack.gap-3',
              m([field,'[label=Scale]'],
                m(radioGroup, {
                  value: settings.logScale ? 'log' : 'linear',
                  onchange: e => onSettingChange('logScale', e.target.value === 'log'),
                  options: [
                    { value: 'linear', label: 'Linear' },
                    { value: 'log',    label: 'Log'    },
                  ],
                })
              ),
              m([field,'[label=Range]'],
                m(PeriodSelector, {
                  settings,
                  onSettingChange,
                })
              )
            )
          ),

          // ── Statistics ──────────────────────────────────────────────────
          m([section,'[title=Statistics][icon=chart-line]'],
            m('.wa-stack.gap-9',
              [
                ...analysisSelection,
                { id: 'add-statistic', selection: [], periods: DEFAULT_ANALYSIS_PERIODS },
              ].map((sentence, index) =>
                m(Sentence, { key: sentence.id },
                  index < analysisSelection.length ? 'Show' : 'Add Statistic',
                  m([MultiSelectWa,'[placeholder="Select statistic"][data-setting=analysisSelection].max-w-68'], {
                    options:          STAT_OPTIONS,
                    selectedIds:      sentence.selection,
                    onchange:         sel => onAnalysisChange(index, sel),
                    closeOnChange:    index === analysisSelection.length,
                  }),
                  index < analysisSelection.length && [
                    'for each',
                    m([MultiSelectWa,'[placeholder="Select period"][data-setting=periods].max-w-64'], {
                      options:      PERIOD_SELECT_OPTIONS,
                      selectedIds:  sentence.periods,
                      onchange:     periods => onPeriodsChange(index, periods),
                    }),
                    m('wa-dropdown',
                      m([button, '.plain[slot=trigger]'], m(icon`ellipsis-vertical`)),
                      m('wa-dropdown-item[variant=danger]', {
                        onclick: () => onRemoveSentence(index),
                      }, [m(icon`trash`+'[slot=icon]'), 'Delete']),
                    ),
                  ]
                )
              ),
              m(Sentence,
                settings.runningMetric ? 'Show running' : 'Add running statistic',
                m([select,'[data-setting=runningMetric]'], {
                    value: settings.runningMetric || '',
                    onchange: onRunningMetricChange,
                    options: [
                      { value: '', label: 'None' },
                      ...METRICS.map(({ id, label }) => ({ value: id, label })),
                    ],
                  }),
                settings.runningMetric && [
                  'over last',
                  m('wa-number-input.w-24[data-setting=window]', {
                    value: settings.window,
                    min: 2,
                    step: 1,
                    placeholder: 'Win',
                    oninput: onWindowChange,
                  }),
                  'entries',
                ]
              )
            )
          ),

          // ── Compare with other series ────────────────────────────────────
          m([section,'[title="Compare with other series"][icon=code-compare]'],
            m(MultiSelect, {
              items: otherSeries.map(({ id, name }) => ({ id, label: name })),
              selectedIds: settings.compareSeriesIds ?? [],
              onchange: onCompareChange,
            })
          )
        );
    },
  };
};

export default SeriesChartConfig;