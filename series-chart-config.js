import db from './db.js';
import {PeriodSelector} from './period-selector.js';
import MultiSelect from './multiselect.js';
import MultiSelectWa from './multiselect-wa.js';
import {
  METRICS,
  DEFAULT_CHART_SETTINGS as DEFAULT_SETTINGS,
  STAT_OPTIONS,
  PERIOD_SELECT_OPTIONS,
  DEFAULT_ANALYSIS_PERIODS,
  newSentenceId,
  normalizeAnalysisSelection,
} from './chart-config.js';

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
      analysisSelection: [...analysisSelection],
      chartSettings: { ...chartSettings },
    };

    await db.series.put(series);
    m.redraw();

    onConfigUpdated?.({ series });
  }

  // ── event handlers ────────────────────────────────────────────────────────

  function removeSentence(index) {
    analysisSelection = analysisSelection.filter((_, i) => i !== index);
    save();
  }

  function updateSentence(index, patch) {
    if (index === analysisSelection.length) {
      const next = {
        id: newSentenceId(),
        selection: [],
        periods: [...DEFAULT_ANALYSIS_PERIODS],
        ...patch,
      };
      if (next.selection.length && next.periods.length) {
        analysisSelection = [...analysisSelection, next];
        save();
      }
      return;
    }
    const next = { ...analysisSelection[index], ...patch };
    if (!next.selection.length || !next.periods.length) {
      removeSentence(index);
      return;
    }
    analysisSelection = analysisSelection.map((s, i) => i === index ? next : s);
    save();
  }

  const onAnalysisChange      = (index, sel)     => updateSentence(index, { selection: [...sel] });
  const onPeriodsChange       = (index, periods) => updateSentence(index, { periods: [...periods] });
  const onRemoveSentence      = removeSentence;
  const onRunningMetricChange = e                => { chartSettings.runningMetric    = e.target.value;                save(); };
  const onWindowChange        = e                => { chartSettings.window           = parseInt(e.target.value) || 7; save(); };
  const onCompareChange       = sel              => { chartSettings.compareSeriesIds = sel;                           save(); };
  const onSettingChange       = (k, v)           => { chartSettings[k]               = v;                             save(); };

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