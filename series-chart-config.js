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
  normalizeAnalysisSelection,
} from './chart-config.js';

// ---------------------------------------------------------------------------
// SeriesChartConfig  –  attrs: { seriesId, chartSettings?, analysisSelection?, onChange?, onConfigUpdated? }
// ---------------------------------------------------------------------------

const SeriesChartConfig = () => {
  // ── state ─────────────────────────────────────────────────────────────────
  let series            = null;
  let allSeries         = [];
  let chartSettings     = {};
  let analysisSelection = [];
  let loadedSeriesId    = null;
  let onConfigUpdated   = null;
  let onChange          = null;
  let controlled        = false;

  // ── data ──────────────────────────────────────────────────────────────────

  async function loadData(seriesId) {
    series    = await db.series.get(parseInt(seriesId));
    allSeries = await db.series.toArray();
    if (!controlled) {
      chartSettings     = series.config?.chartSettings     ?? {};
      analysisSelection = normalizeAnalysisSelection(
        series.config?.analysisSelection,
        chartSettings.period ?? undefined
      );
    }
    m.redraw();
  }

  async function save() {
    if (controlled) {
      onChange?.({ chartSettings: { ...chartSettings }, analysisSelection: [...analysisSelection] });
      return;
    }
    if (!series) return;

    series.config = {
      ...series.config,
      analysisSelection: [...analysisSelection],
      chartSettings: { ...chartSettings },
    };

    await db.updateSeries(series.id, series);
    m.redraw();

    onConfigUpdated?.({ series });
  }

  // ── event handlers ────────────────────────────────────────────────────────

  function updateSentence(index, patch) {
    if (index === analysisSelection.length) {
      const next = {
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
      analysisSelection = analysisSelection.filter((_, i) => i !== index);
      save();
      return;
    }
    analysisSelection = analysisSelection.map((s, i) => i === index ? next : s);
    save();
  }

  const onRunningMetricChange = e                => { chartSettings.runningMetric    = e.target.value;                save(); };
  const onWindowChange        = e                => { chartSettings.window           = parseInt(e.target.value) || 7; save(); };
  const onCompareChange       = sel              => { chartSettings.compareSeriesIds = sel;                           save(); };
  const onSettingChange       = (k, v)           => { chartSettings[k]               = v;                             save(); };

  // ── component ─────────────────────────────────────────────────────────────

  return {
    oninit({ attrs }) {
      controlled = !!(attrs.chartSettings || attrs.analysisSelection);
      onChange = attrs.onChange;
      if (controlled) {
        chartSettings = { ...DEFAULT_SETTINGS, ...(attrs.chartSettings ?? {}) };
        analysisSelection = normalizeAnalysisSelection(attrs.analysisSelection, chartSettings.period);
      }
      if (attrs.seriesId) {
        loadedSeriesId = attrs.seriesId;
        loadData(attrs.seriesId);
      }
    },

    onbeforeupdate({ attrs }) {
      controlled = !!(attrs.chartSettings || attrs.analysisSelection);
      onChange = attrs.onChange;
      if (controlled) {
        chartSettings = { ...DEFAULT_SETTINGS, ...(attrs.chartSettings ?? {}) };
        analysisSelection = normalizeAnalysisSelection(attrs.analysisSelection, chartSettings.period);
      }
      if (attrs.seriesId && attrs.seriesId !== loadedSeriesId) {
        loadedSeriesId = attrs.seriesId;
        loadData(attrs.seriesId);
      }
    },

    view({ attrs }) {
      onConfigUpdated = attrs.onConfigUpdated;
      onChange = attrs.onChange;

      if (!series) {
        return m('.p-4.text-quiet', 'Loading configuration...');
      }

      const otherSeries = allSeries.filter(s => s.id !== series.id);
      const settings = { ...DEFAULT_SETTINGS, ...chartSettings };
      const Sentence = '.wa-cluster.items-center.gap-2.text-(sm quiet)';
      const Grid     = '.grid.grid-cols-5-auto.gap-x-2.items-center.justify-items-center.text-(sm quiet)';
      const Suffix   = '.inline-flex.items-center.gap-1';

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
            m('.wa-stack.gap-6.w-max',
              m(Grid,
                analysisSelection.map((sentence, index) => [
                  index === 0 ? 'Show' : 'and',
                  m([MultiSelectWa,'[placeholder="Select statistic"][data-setting=analysisSelection].max-w-68'], {
                    options:      STAT_OPTIONS,
                    selectedIds:  sentence.selection,
                    onchange:     sel => updateSentence(index, { selection: [...sel] }),
                  }),
                  'for each',
                  m([MultiSelectWa,'[placeholder="Select period"][data-setting=periods].max-w-64'], {
                    options:      PERIOD_SELECT_OPTIONS,
                    selectedIds:  sentence.periods,
                    onchange:     periods => updateSentence(index, { periods: [...periods] }),
                  }),
                  m(Suffix,
                    ',',
                    m('wa-dropdown', {
                      'onwa-select': e => {
                        const action = e.detail?.item?.value;
                        if (action === 'compensate') {
                          updateSentence(index, { compensateEnds: !sentence.compensateEnds });
                        } else if (action === 'delete') {
                          analysisSelection = analysisSelection.filter((_, i) => i !== index);
                          save();
                        }
                      },
                    },
                      m([button, '.plain[slot=trigger]'], m(icon`ellipsis-vertical`)),
                      m('wa-dropdown-item[value=compensate]', [
                        sentence.compensateEnds ? m(icon`check`+'[slot=icon]') : null,
                        'Compensate ends',
                      ]),
                      m('wa-divider'),
                      m('wa-dropdown-item[variant=danger][value=delete]', [
                        m(icon`trash`+'[slot=icon]'), 'Delete',
                      ]),
                    ),
                  ),
                ]),
                analysisSelection.length ? 'and' : 'Show',
                m([select, '[appearance=filled].w-40'], {
                  placeholder: 'Select statistic',
                  onchange: e => {
                    const value = e.target.value;
                    if (!value) return;
                    e.target.value = '';
                    updateSentence(analysisSelection.length, { selection: [value] });
                  },
                  options: STAT_OPTIONS,
                }),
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