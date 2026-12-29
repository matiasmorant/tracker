import db from './db.js';
import { format } from './utils.js';
import { calculateSeriesSummary } from './analytics.js';
import {PeriodSelector, StatSelect} from './period-selector.js'
import GroupCard from './groupcard.js';

function getSummaryPreviews(series, entries) {
    if (!series || !entries.length) return [];

    const summaries = series.config?.summaries;

    if (Array.isArray(summaries) && summaries.length > 0) {
        return summaries.map(cfg =>
            calculateSeriesSummary(series, entries, format.duration, cfg) || 'No Data'
        );
    }

    // Legacy fallback
    const legacyCfg = {
        period: 'all',
        operation: series.config?.stat || 'mean',
    };
    return [calculateSeriesSummary(series, entries, format.duration, legacyCfg) || 'No Data'];
}

function SeriesConfiguration() {
    let seriesId;
    let series = null;
    let groups = [];
    let entries = [];
    let loading = true;

    async function _load() {
        if (!seriesId) return;
        loading = true;
        m.redraw();
        const id = parseInt(seriesId);
        series  = await db.series.get(id);
        groups  = await db.groups.toArray();
        entries = await db.entries.where({seriesId: id}).toArray();
        entries.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
        loading = false;
        m.redraw();
    }

    async function _save() {
        if (!series) return;
        await db.series.put(series);
        m.redraw();
    }

    function _ensureConfig() {
        if (!series.config) series.config = {};
    }

    function _ensureSummaries() {
        _ensureConfig();
        if (!Array.isArray(series.config.summaries) || !series.config.summaries.length) {
            series.config.summaries = [{ period: 'all', operation: 'mean' }];
        }
    }

    function _updateSummary(index, key, value) {
        _ensureSummaries();
        series.config.summaries[index][key] = value;
        _save();
    }

    function _addSummary() {
        _ensureSummaries();
        series.config.summaries.push({ period: 'all', operation: 'mean' });
        _save();
    }

    function _removeSummary(index) {
        _ensureSummaries();
        if (series.config.summaries.length <= 1) return;
        series.config.summaries.splice(index, 1);
        _save();
    }

    function _viewSummaryRow(summary, index, total) {
        const periodSettings = {
            range: summary.period,
            customDays: summary.customDays ?? 30,
        };

        return [

            m(StatSelect, {
                value: summary.operation,
                onchange: e => _updateSummary(index, 'operation', e.target.value),
            }),

            m(PeriodSelector, {
                settings: periodSettings,
                onSettingChange: (key, value) => {
                    const updateKey = key === 'range' ? 'period' : key;
                    _updateSummary(index, updateKey, value);
                },
            }),

            m([button,'.plain.small.danger'], {
                onclick: () => _removeSummary(index),
            }, m(icon`trash`+'[label=delete]')),
        ];
    }

    return {
        oninit({attrs}) {
            seriesId = attrs['series-id'];
            _load();
        },

        onupdate({attrs}) {
            if (attrs['series-id'] !== seriesId) {
                seriesId = attrs['series-id'];
                _load();
            }
        },

        view() {

            const cfg = series?.config ?? {};

            const summaries = cfg?.summaries?.length
                ? cfg.summaries
                : [{ period: 'all', operation: 'mean' }];
            const previews  = getSummaryPreviews(series, entries);
            const previewSeries = { ...series, summaries: previews };
            const group = series?.group ? groups.find(g => g.name === series.group) : null;

            return loading
            ? m('.wa-cluster.p-6.text-quiet', [ m('wa-spinner'), m('span','Loading…'), ])
            : !series
            ? m('.p-6.text-quiet', 'No series selected.')
            : m([panel,'[title=Configuration]'], 
                m('.masonry-md/3', [

                    m([section,'[title=Preview][icon=eye]'],
                        m([GroupCard,'.mx-1/6.zoom-200'], {
                            group: group ? JSON.stringify(group) : null,
                            seriesList: [previewSeries],
                        })),

                    m([section,'[title="Main"]'], [
                        m('.grid.grid-cols-2-auto.gap-2.py-2', [
                            m(select, {
                                label: 'Type',
                                value: series.type ?? 'number',
                                onchange: e => { series.type = e.target.value; _save(); },
                                options: [
                                    { value: 'number', label: 'Number' },
                                    { value: 'time', label: 'Time' },
                                ],
                            }),

                            m(select, {
                                label: 'Group',
                                value: series.group ?? '',
                                onchange: e => { series.group = e.target.value; _save(); },
                                options: [
                                    { value: '', label: 'No Group' },
                                    ...groups.map(g => ({ value: g.name, label: g.name })),
                                ],
                            }),
                        ]),
                    ]),

                    m([section,'[title="Dashboard Summary"][icon=calculator]'], [
                        m('.grid.grid-cols-3-auto.gap-2.py-2',
                            summaries.flatMap((s, i) => _viewSummaryRow(s, i, summaries.length))
                        ),
                        m([button, '.plain.brand.small'], 
                            { onclick: _addSummary, }, 
                            m(icon`plus`),
                            'Add Summary',
                        ),
                    ]),

                    m([section,'[title="Quick Add (+) Action"][icon=bolt]'],
                        m('.wa-stack',
                            m(select, {
                                value: cfg.quickAddAction ?? 'manual',
                                onchange: e => {
                                    _ensureConfig();
                                    series.config.quickAddAction = e.target.value;
                                    _save();
                                },
                                options: [
                                    { value: 'manual', label: 'Manual' },
                                    ...(series.type === 'number' ? [{ value: 'increment', label: '+1' }] : []),
                                    ...(series.type === 'time' ? [
                                        { value: 'currentTime', label: 'Stamp Current Time' },
                                        { value: 'chronometer', label: 'Start/Stop Chronometer' },
                                        { value: 'exclusiveChronometer', label: 'Exclusive Chronometer' },
                                    ] : []),
                                ],
                            }),

                            m([callout, '.neutral.filled'], 
                                m('p.text-xs.text-quiet.font-bold.uppercase.mb-1', 'How it works'),
                                m('p.text-xs.text-quiet', 
                                    'Sets the action triggered by the ',
                                    m('strong.text-brand', 'plus (+)'),
                                    ' icon on your dashboard for this series.',
                                ),
                                m('ul.text-xs.text-quiet.mt-2.pl-4.list-disc',
                                    (series.type === 'number' ? [
                                        m('li', [m('strong', 'Manual'), ': opens the entry form.']),
                                        m('li', [m('strong', '+1'), ': increments today\'s value (or creates it).']),
                                    ] : [
                                        m('li', [m('strong', 'Manual'), ': opens the entry form.']),
                                        m('li', [m('strong', 'Stamp Current Time'), ': saves the current time of day as a duration.']),
                                        m('li', [m('strong', 'Start/Stop Chronometer'), ': starts or stops this timer and saves elapsed time when stopped.']),
                                        m('li', [m('strong', 'Exclusive Chronometer'), ': like chronometer, but starting it stops other running exclusive chronometers.']),
                                    ])
                                ),
                            ),
                        )
                    ),
                ]),
            );
        },
    };
}

export default SeriesConfiguration;