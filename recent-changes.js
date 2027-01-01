import { format } from './utils.js';
import db, { flattenFields, changedKeys } from './db.js';
import { State, Actions } from './mithril-state-actions.js';
import { METRICS } from './chart-config.js';

const STAT_LABELS = Object.fromEntries(METRICS.map(({ id, label }) => [id, label]));
STAT_LABELS.dayMean = 'Daily Avg';

const PERIOD_LABELS = {
    all: 'All Time', none: 'Raw', day: 'Day', week: 'Week',
    month: 'Month', quarter: 'Quarter', year: 'Year', custom: 'Custom',
};

const QUICK_ACTIONS = {
    manual: 'Manual', increment: '+1', currentTime: 'Stamp Current Time',
    chronometer: 'Start/Stop Chronometer', exclusiveChronometer: 'Exclusive Chronometer',
};

const LABELS = {
    timestamp: 'Date & Time', value: 'Value', notes: 'Notes',
    name: 'Name', type: 'Type', group: 'Group', color: 'Color',
    startTime: 'Start Time',
    'config.quickAddAction': 'Quick Add',
    'config.activeChartView': 'Active Chart',
    'config.chartViews': 'Chart Views',
    'config.chartSettings.period': 'Chart Period',
    'config.chartSettings.logScale': 'Log Scale',
    'config.chartSettings.runningMetric': 'Running Metric',
    'config.chartSettings.window': 'Running Window',
    'config.chartSettings.range': 'Chart Range',
    'config.chartSettings.customDays': 'Custom Days',
    'config.chartSettings.compareSeriesIds': 'Compare Series',
    'config.analysisSelection': 'Analysis',
    'config.summaries': 'Summaries',
    'config.summaryMetrics': 'Summary Metrics',
    'config.stat': 'Summary Stat',
    'config.period': 'Summary Period',
};

const VARIANTS = { create: 'success', update: 'brand', delete: 'danger', import: 'neutral' };
const BADGE_LABELS = { create: 'Create', update: 'Update', delete: 'Delete', import: 'Import' };
const BADGE_ENTITIES = { series: ' Series', group: ' Group', mixed: '' };

let ops = [];
let seriesTypes = new Map();
let seriesNames = new Map();

const loadRecentChanges = async () => {
    ops = await db.getOperations();
    seriesTypes = new Map((State.series ?? []).map(s => [s.id, s.type]));
    seriesNames = new Map((State.series ?? []).map(s => [s.id, s.name]));
    for (const op of ops) {
        for (const ch of op.changes ?? []) {
            if (ch.table !== 'series') continue;
            if (ch.before?.id != null && ch.before?.name) seriesNames.set(ch.before.id, ch.before.name);
            if (ch.after?.id != null && ch.after?.name) seriesNames.set(ch.after.id, ch.after.name);
        }
    }
    m.redraw();
};

const badgeText = (op) => (BADGE_LABELS[op.action] ?? op.action ?? 'Change') + (BADGE_ENTITIES[op.entity] ?? '');

const seriesLabel = (op) => {
    if (op.entity === 'series' || op.entity === 'entry') {
        const id = op.seriesId ?? op.entityId;
        return id != null ? (seriesNames.get(id) ?? `#${id}`) : null;
    }
    const names = [...new Set((op.changes ?? [])
        .filter(ch => ch.table === 'series')
        .map(ch => seriesNames.get(ch.id))
        .filter(Boolean))];
    if (names.length === 1) return names[0];
    if (names.length > 1) return `${names.length} series`;
    return null;
};

const labelFor = (key) => LABELS[key] ?? key
    .replace(/^config\.(chartSettings\.)?/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^./, c => c.toUpperCase());

const getPath = (obj, path) => path.split('.').reduce((cur, key) => cur?.[key], obj);

const parseDurationText = (text) => {
    const s = String(text ?? '').trim().toLowerCase();
    if (!s) return NaN;
    if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
    const units = { d: 86400, h: 3600, m: 60, s: 1 };
    let total = 0;
    let found = false;
    for (const match of s.matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/g)) {
        total += Number(match[1]) * units[match[2]];
        found = true;
    }
    if (!found || s.replace(/(\d+(?:\.\d+)?)\s*[dhms]/g, '').trim()) return NaN;
    return Math.round(total);
};

const summaryItem = (s) => {
    if (!s || typeof s !== 'object') return String(s);
    const period = PERIOD_LABELS[s.period] ?? s.period ?? 'All Time';
    const detail = s.period === 'custom' ? ` (${s.customDays ?? 30}d)` : '';
    return `${STAT_LABELS[s.operation] ?? s.operation ?? 'Mean'} · ${period}${detail}`;
};

const analysisItem = (a) => {
    if (!a || typeof a !== 'object') return String(a);
    const metrics = (a.selection ?? []).map(m => STAT_LABELS[m] ?? m).join(', ') || 'Raw';
    const periods = (a.periods ?? []).map(p => PERIOD_LABELS[p] ?? p).join(', ') || 'None';
    return `${metrics} (${periods})${a.compensateEnds ? ' compensated' : ''}`;
};

const viewItem = (v) => {
    const s = v?.chartSettings ?? {};
    const bits = [
        s.range ? `Range: ${PERIOD_LABELS[s.range] ?? s.range}` : null,
        s.logScale ? 'Log' : null,
        s.runningMetric ? `Running: ${STAT_LABELS[s.runningMetric] ?? s.runningMetric}` : null,
        s.compareSeriesIds?.length ? `Compare: ${s.compareSeriesIds.length}` : null,
        (v?.analysisSelection ?? []).length ? v.analysisSelection.map(analysisItem).join('; ') : null,
    ].filter(Boolean);
    return bits.join(', ') || 'Default';
};

const formatArrayItem = (key, item, seriesType, entityType) => {
    if (key === 'config.summaries') return summaryItem(item);
    if (key === 'config.summaryMetrics') return STAT_LABELS[item] ?? String(item);
    if (key === 'config.analysisSelection') return analysisItem(item);
    if (key === 'config.chartViews') return viewItem(item);
    if (key.endsWith('Ids')) return seriesNames.get(item) ?? `#${item}`;
    return formatValue(key, item, seriesType, entityType);
};

const formatArray = (key, arr, seriesType, entityType) => arr.length
    ? arr.map(item => formatArrayItem(key, item, seriesType, entityType)).join(', ')
    : 'None';

const formatValue = (key, value, seriesType, entityType) => {
    if (Array.isArray(value)) return formatArray(key, value, seriesType, entityType);
    if (value === undefined || value === null || value === '') return '—';
    if (typeof value === 'boolean') return value ? 'On' : 'Off';
    if (typeof value === 'object') {
        const text = JSON.stringify(value);
        return text.length > 60 ? `${text.slice(0, 57)}…` : text;
    }
    if (key === 'value' && seriesType === 'time') return format.duration(Number(value) || 0);
    if (key === 'config.quickAddAction') return QUICK_ACTIONS[value] ?? value;
    if (key === 'type') return value === 'time' ? 'Time' : 'Number';
    if (key === 'config.chartSettings.runningMetric' || key === 'config.stat') return STAT_LABELS[value] ?? value;
    if (key === 'config.chartSettings.period' || key === 'config.period' || key === 'period') return PERIOD_LABELS[value] ?? value;
    if (key === 'config.chartSettings.range' || key === 'range') return PERIOD_LABELS[value] ?? value;
    if (key === 'config.chartSettings.customDays') return `${value} days`;
    if (key === 'config.chartSettings.window') return `${value} points`;
    if (key === 'startTime') {
        try { return format.dateTime(new Date(value)); } catch { return String(value); }
    }
    if (key.endsWith('Ids')) return seriesNames.get(value) ?? `#${value}`;
    if (key === 'color') return String(value).toUpperCase();
    return String(value);
};

const arrayDiffParts = (key, before, after, seriesType, entityType) => {
    const a = Array.isArray(before) ? before : [];
    const b = Array.isArray(after) ? after : [];
    const aKeys = a.map(item => JSON.stringify(item));
    const bKeys = b.map(item => JSON.stringify(item));
    let start = 0;
    while (start < aKeys.length && start < bKeys.length && aKeys[start] === bKeys[start]) start++;
    let aEnd = aKeys.length;
    let bEnd = bKeys.length;
    while (aEnd > start && bEnd > start && aKeys[aEnd - 1] === bKeys[bEnd - 1]) {
        aEnd--;
        bEnd--;
    }
    const fmt = slice => slice.length
        ? slice.map(item => formatArrayItem(key, item, seriesType, entityType)).join(', ')
        : 'None';
    return { before: fmt(a.slice(start, aEnd)), after: fmt(b.slice(start, bEnd)) };
};

const describeField = (key, before, after, seriesType, entityType, editable) => {
    const parts = (Array.isArray(before) || Array.isArray(after))
        ? arrayDiffParts(key, before, after, seriesType, entityType)
        : {
            before: formatValue(key, before, seriesType, entityType),
            after: formatValue(key, after, seriesType, entityType),
        };
    return { key, label: labelFor(key), before: parts.before, after: parts.after, editable };
};

export const describeFields = (op) => {
    const type = seriesTypes.get(op.seriesId);
    const editable = db.editableFields(op);
    return (op.changes ?? []).flatMap(ch => {
        const skipEmpty = f => !(f.before === '—' && f.after === '—');
        const entityType = ch.table === 'series' ? 'series' : null;
        if (ch.action === 'create' || ch.action === 'delete') {
            const row = ch.action === 'create' ? ch.after : ch.before;
            if (!row) return [describeField('id', '—', `#${ch.id ?? '?'}`, type, entityType, false)];
            return Object.entries(flattenFields(row))
                .slice(0, 4)
                .map(([key, value]) => describeField(
                    key,
                    ch.action === 'create' ? undefined : value,
                    ch.action === 'create' ? value : undefined,
                    type, entityType,
                    ch.action === 'create' && editable.includes(key),
                ))
                .filter(skipEmpty);
        }
        return changedKeys(ch.before, ch.after)
            .map(key => describeField(
                key,
                getPath(ch.before, key),
                getPath(ch.after, key),
                type, entityType,
                editable.includes(key),
            ));
    });
};

const runChange = async (fn, message) => {
    await fn();
    await Actions.refreshAll();
    await loadRecentChanges();
    if (message) Actions.showToast(message);
};

const ChangeRow = {
    oninit(vnode) {
        vnode.state.draft = null;
        vnode.state.error = '';
        vnode.state.lastOp = vnode.attrs.op;
    },

    onupdate(vnode) {
        if (vnode.state.lastOp !== vnode.attrs.op) {
            vnode.state.lastOp = vnode.attrs.op;
            vnode.state.draft = null;
            vnode.state.error = '';
        }
    },

    view(vnode) {
        const { op, onAction } = vnode.attrs;
        const state = vnode.state;
        const action = op.action ?? 'update';
        const fields = describeFields(op);
        const editableKeys = db.editableFields(op);
        const series = seriesLabel(op);
        const seriesType = seriesTypes.get(op.seriesId);
        const isTime = op.entity === 'entry' && seriesType === 'time';
        const initialDraft = Object.fromEntries(editableKeys.map(key => {
            const raw = getPath(op.changes?.[0]?.after, key) ?? '';
            return [key, key === 'value' && isTime ? format.duration(Number(raw) || 0) : raw];
        }));
        const draft = state.draft ?? initialDraft;

        const setField = (key, value) => {
            state.draft = { ...draft, [key]: value };
            state.error = '';
        };

        const handleInput = (e) => {
            const id = e.target?.id;
            if (id && editableKeys.includes(id)) setField(id, e.target.value);
        };

        const save = async () => {
            const payload = {};
            for (const key of editableKeys) {
                let value = draft[key];
                if (key === 'value' && isTime) {
                    value = parseDurationText(value);
                    if (isNaN(value)) {
                        state.error = 'Use a duration like 1h 30m.';
                        return;
                    }
                } else if (key === 'value' || key === 'config.activeChartView') {
                    value = Number(value);
                    if (isNaN(value)) {
                        state.error = 'Enter a valid number.';
                        return;
                    }
                } else if (key === 'timestamp' && !String(value ?? '').trim()) {
                    state.error = 'Enter a valid date.';
                    return;
                }
                payload[key] = value;
            }
            state.draft = null;
            state.error = '';
            await runChange(() => db.editOperationFields(op.id, payload), 'Change updated');
        };

        const cancel = () => {
            state.draft = null;
            state.error = '';
        };

        const compactInput = (key) => {
            const common = { id: key, value: draft[key] };
            if (key === 'config.quickAddAction') {
                const options = seriesType === 'time'
                    ? ['manual', 'currentTime', 'chronometer', 'exclusiveChronometer']
                    : ['manual', 'increment'];
                return m([select, '.w-44.small'], {
                    id: key,
                    value: draft[key],
                    options: options.map(value => ({ value, label: QUICK_ACTIONS[value] })),
                });
            }
            if (key === 'color')
                return m('input[type=color]', {
                    ...common,
                    style: 'width: 2rem; height: 1.5rem; border: none; padding: 0; background: none;',
                });
            if (key === 'value' && isTime)
                return m('wa-input[size=small][placeholder="1h 30m"]', { ...common, style: 'width: 7rem;' });
            if (key === 'value' || key === 'config.activeChartView')
                return m('wa-number-input[size=small][step=1]', { ...common, style: 'width: 6rem;' });
            if (key === 'timestamp')
                return m('wa-input[size=small]', { ...common, style: 'width: 12rem;' });
            return m('wa-input[size=small]', { ...common, style: 'min-width: 6rem; max-width: 16rem; flex: 1;' });
        };

        return m('.flex.flex-nowrap.items-start.justify-between.gap-3.py-1.border-b', {
            class: op.undone ? 'opacity-50' : '',
        }, [
            m('.min-w-0.flex-1', {
                oninput: handleInput,
                onchange: handleInput,
            }, [
                m('.wa-cluster.wa-gap-2.flex-wrap', [
                    m('span.text-2xs.text-quiet', op.timestamp),
                    series && m('span.text-xs.font-bold.text-brand.truncate', { title: series }, series),
                    m('wa-badge[pill]', {
                        variant: VARIANTS[action] ?? 'neutral',
                        appearance: 'filled-outlined',
                    }, badgeText(op)),
                    op.undone && m('wa-badge[pill]', { variant: 'warning', appearance: 'outlined' }, 'undone'),
                ]),
                ...fields.slice(0, 5).map(f => m('.flex.flex-nowrap.items-center.gap-2.text-xs.py-0.5', [
                    m('span.text-quiet.shrink-0', `${f.label}: ${f.before} →`),
                    f.editable
                        ? compactInput(f.key)
                        : m('span.font-medium.truncate', { title: f.after }, f.after),
                ])),
                fields.length > 5 && m('span.text-2xs.text-quiet', `+${fields.length - 5} more changes`),
                state.draft !== null && m('.wa-cluster.wa-gap-1.mt-1', [
                    m([button, '.brand.small'], { onclick: save }, 'Save'),
                    m([button, '.plain.small'], { onclick: cancel }, 'Cancel'),
                    state.error && m('span.text-xs', {
                        style: 'color: var(--wa-color-danger-fill-loud)',
                    }, state.error),
                ]),
            ]),
            m([button, '.plain.small.shrink-0'], {
                title: op.undone ? 'Redo change' : 'Undo change',
                onclick: () => onAction(op),
            }, m(icon(op.undone ? 'rotate-right' : 'rotate-left'))),
        ]);
    }
};

export const RecentChangesHeader = {
    view() {
        return m('.wa-cluster', [
            m([button, '.plain'], { onclick: () => { State.view = 'list'; m.redraw(); } },
                m(icon`chevron-left`)),
            m(h2, 'Recent Changes'),
            m([button, '.plain.small'], { onclick: loadRecentChanges }, [
                m(icon`rotate`), 'Refresh',
            ]),
        ]);
    }
};

const RecentChanges = {
    oninit: loadRecentChanges,

    view() {
        return m('.h-full.overflow-y-auto.px-4.py-2', [
            m('.pb-2', m('span.text-xs.text-quiet', `${ops.length} recorded changes (last 90 days)`)),
            ops.length === 0
                ? m('p.text-quiet.text-sm.text-center.py-8', 'No changes recorded yet.')
                : ops.map(op => m(ChangeRow, {
                    key: op.id,
                    op,
                    onAction: (target) => target.undone
                        ? runChange(() => db.redoOperation(target.id), 'Change redone')
                        : runChange(() => db.undoOperation(target.id), 'Change undone'),
                })),
        ]);
    }
};

export default RecentChanges;
