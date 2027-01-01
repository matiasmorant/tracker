import { parseISO, isToday, isYesterday, format as formatDate } from 'date-fns';
import db from './db.js';
import { format } from './utils.js';
import { State, Actions } from './mithril-state-actions.js';
import {
    TRANSACTION_RETENTION_DAYS,
    deepEqual,
    formatChangeSummary,
    getChangeDetails,
    getSummaryTokens,
    parseDurationInput,
} from './transactions.js';

const KIND_META = {
    'entry.increment': { icon: 'plus',         color: '#10b981', category: 'entries' },
    'entry.create':    { icon: 'circle-plus',  color: '#3b82f6', category: 'entries' },
    'entry.update':    { icon: 'pen',          color: '#f59e0b', category: 'entries' },
    'entry.delete':    { icon: 'trash',        color: '#ef4444', category: 'entries' },
    'series.create':   { icon: 'chart-line',   color: '#6366f1', category: 'series' },
    'series.update':   { icon: 'sliders',      color: '#f59e0b', category: 'series' },
    'series.delete':   { icon: 'trash-can',    color: '#ef4444', category: 'series' },
    'group.create':    { icon: 'folder-plus',  color: '#8b5cf6', category: 'groups' },
    'group.update':    { icon: 'folder-open',  color: '#f59e0b', category: 'groups' },
    'group.delete':    { icon: 'folder-minus', color: '#ef4444', category: 'groups' },
    'chrono.start':    { icon: 'play',         color: '#10b981', category: 'timers' },
    'chrono.stop':     { icon: 'circle-stop',  color: '#6366f1', category: 'timers' },
    'import':          { icon: 'file-import',  color: '#0ea5e9', category: 'imports' },
};

const DEFAULT_META = { icon: 'clock-rotate-left', color: '#64748b', category: 'other' };

const STAT_OPTIONS = [
    { value: 'mean',    label: 'Mean' },
    { value: 'dayMean', label: 'Daily Avg' },
    { value: 'sum',     label: 'Sum' },
    { value: 'count',   label: 'Count' },
    { value: 'min',     label: 'Min' },
    { value: 'q1',      label: 'Q1' },
    { value: 'median',  label: 'Median' },
    { value: 'q3',      label: 'Q3' },
    { value: 'max',     label: 'Max' },
    { value: 'first',   label: 'First' },
    { value: 'last',    label: 'Last' },
];

const PERIOD_OPTIONS = [
    { value: 'all',     label: 'All Time' },
    { value: 'day',     label: 'Day' },
    { value: 'week',    label: 'Week' },
    { value: 'month',   label: 'Month' },
    { value: 'quarter', label: 'Quarter' },
    { value: 'year',    label: 'Year' },
    { value: 'custom',  label: 'Custom' },
];

const inlineStyles = `
    .rc-chip {
        border-bottom: 1px dashed var(--wa-color-text-quiet);
        border-radius: 3px;
        padding: 0 2px;
        cursor: pointer;
        transition: background-color 0.15s ease, color 0.15s ease;
    }
    .rc-chip:hover {
        background: color-mix(in srgb, var(--wa-color-brand-fill-loud, #4f46e5) 14%, transparent);
        color: var(--wa-color-text-normal);
        border-bottom-color: var(--wa-color-brand-fill-loud, #4f46e5);
    }
    .rc-inline-input,
    .rc-inline-select {
        font: inherit;
        font-size: 0.75rem;
        line-height: 1.25;
        color: var(--wa-color-text-normal);
        background: var(--wa-color-surface-default);
        border: 1px solid var(--wa-color-brand-fill-loud, #4f46e5);
        border-radius: 4px;
        padding: 1px 4px;
        min-height: 22px;
        height: 22px;
        outline: none;
        vertical-align: baseline;
    }
    @media (max-width: 640px) {
        .rc-inline-input,
        .rc-inline-select {
            min-height: 28px;
            height: 28px;
        }
    }
    .rc-inline-color {
        width: 22px;
        height: 20px;
        padding: 0;
        border: 1px solid var(--wa-color-surface-border);
        border-radius: 4px;
        cursor: pointer;
        vertical-align: middle;
        background: transparent;
    }
`;

function metaFor(kind) {
    return KIND_META[kind] || DEFAULT_META;
}

function dayLabel(timestamp) {
    try {
        const d = parseISO(timestamp.replace(' ', 'T'));
        if (isNaN(d)) return timestamp.slice(0, 10) || 'Unknown';
        if (isToday(d)) return 'Today';
        if (isYesterday(d)) return 'Yesterday';
        return formatDate(d, 'EEE, MMM d, yyyy');
    } catch {
        return timestamp?.slice(0, 10) || 'Unknown';
    }
}

function timePart(timestamp) {
    const parts = String(timestamp || '').split(/[ T]/);
    return parts[1] ? parts[1].slice(0, 8) : '';
}

function dayKey(timestamp) {
    return String(timestamp || '').slice(0, 10) || 'unknown';
}

function selectOptionsFor(token, allGroups) {
    if (token.field === 'type') {
        return [
            { value: 'number', label: 'Number' },
            { value: 'time', label: 'Time' },
        ];
    }
    if (token.field === 'group') {
        return [
            { value: '', label: 'No Group' },
            ...allGroups.map(g => ({ value: g.name, label: g.name })),
        ];
    }
    if (token.field === 'config.quickAddAction') {
        const isTime = token.seriesType === 'time';
        return [
            { value: 'manual', label: 'Manual' },
            ...(isTime ? [
                { value: 'currentTime', label: 'Stamp Current Time' },
                { value: 'chronometer', label: 'Chronometer' },
                { value: 'exclusiveChronometer', label: 'Exclusive Chronometer' },
            ] : [
                { value: 'increment', label: '+1' },
            ]),
        ];
    }
    return [];
}

function initialDraftForToken(token) {
    if (token.kind === 'duration') {
        return format.duration(token.rawValue ?? 0);
    }
    if (token.kind === 'summary') {
        const s = token.rawValue || {};
        return {
            operation: s.operation || 'mean',
            period: s.period || 'all',
            customDays: String(s.customDays ?? 30),
        };
    }
    return token.rawValue ?? '';
}

function parseTokenDraft(token, rawDraft) {
    if (token.kind === 'delta' || token.kind === 'number') {
        const num = parseFloat(String(rawDraft).trim());
        if (!Number.isFinite(num)) return { error: 'Invalid number' };
        return { value: num };
    }
    if (token.kind === 'duration') {
        const secs = parseDurationInput(rawDraft);
        if (secs == null || !Number.isFinite(secs)) return { error: 'Invalid duration' };
        return { value: secs };
    }
    if (token.kind === 'summary') {
        const next = { operation: rawDraft.operation, period: rawDraft.period };
        if (rawDraft.period === 'custom') {
            const days = parseInt(rawDraft.customDays, 10);
            if (!Number.isFinite(days) || days < 1) return { error: 'Invalid days' };
            next.customDays = days;
        }
        return { value: next };
    }
    if (token.field === 'name' || token.field === 'timestamp') {
        const trimmed = String(rawDraft ?? '').trim();
        if (!trimmed) return { error: `${token.label} cannot be empty` };
        return { value: trimmed };
    }
    return { value: String(rawDraft ?? '') };
}

function isTokenDirty(token, draftVal) {
    if (draftVal === undefined) return false;
    const orig = initialDraftForToken(token);
    if (token.kind === 'summary') {
        const normalizedDraft = {
            operation: draftVal.operation,
            period: draftVal.period,
            ...(draftVal.period === 'custom' ? { customDays: String(draftVal.customDays) } : {}),
        };
        const normalizedOrig = {
            operation: orig.operation,
            period: orig.period,
            ...(orig.period === 'custom' ? { customDays: String(orig.customDays) } : {}),
        };
        return !deepEqual(normalizedDraft, normalizedOrig);
    }
    return String(draftVal) !== String(orig);
}

function toItem(tx, { seriesTypes, seriesNames }) {
    const meta = metaFor(tx.kind);
    const details = getChangeDetails(tx, { formatDuration: format.duration, seriesTypes });
    const tokens = getSummaryTokens(tx, { formatDuration: format.duration, seriesTypes });
    const summary = formatChangeSummary(tx, { formatDuration: format.duration, seriesTypes });
    const searchDetails = details
        .flatMap(sec => [sec.title, ...sec.fields.flatMap(f => [f.label, f.before, f.after])])
        .join(' ');

    return {
        tx,
        id: tx.id,
        timestamp: tx.timestamp,
        dayKey: dayKey(tx.timestamp),
        time: timePart(tx.timestamp),
        kind: tx.kind,
        category: meta.category,
        icon: meta.icon,
        color: meta.color,
        label: tx.label,
        seriesId: tx.seriesId,
        seriesName: tx.seriesId != null ? (seriesNames[tx.seriesId] || `#${tx.seriesId}`) : '',
        status: tx.status,
        summary,
        tokens,
        details,
        searchDetails,
    };
}

function groupByDay(items) {
    const groups = [];
    let current = null;
    for (const item of items) {
        if (!current || current.key !== item.dayKey) {
            current = { key: item.dayKey, label: dayLabel(item.timestamp), items: [] };
            groups.push(current);
        }
        current.items.push(item);
    }
    return groups;
}

function TransactionRow() {
    const renderInlineControl = (token, draftVal, allGroups, { onChange, onSave, onCancel }) => {
        const stop = (e) => e.stopPropagation();
        const onKey = (e) => {
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); }
            if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); onSave(); }
        };
        const focusSelf = ({ dom }) => {
            setTimeout(() => {
                dom.focus?.();
                if (dom.select && dom.type !== 'color') dom.select();
            }, 0);
        };

        if (token.kind === 'select') {
            const opts = selectOptionsFor(token, allGroups);
            return m('select.rc-inline-select', {
                value: draftVal,
                oncreate: focusSelf,
                onclick: stop,
                onchange: (e) => onChange(e.target.value),
                onkeydown: onKey,
            }, opts.map(o => m('option', { value: o.value }, o.label)));
        }

        if (token.kind === 'color') {
            return m('input.rc-inline-color[type=color]', {
                value: draftVal || '#6366f1',
                oncreate: focusSelf,
                onclick: stop,
                oninput: (e) => onChange(e.target.value),
                onkeydown: onKey,
            });
        }

        if (token.kind === 'summary') {
            return m('span.inline-flex.items-center.gap-1', { onclick: stop }, [
                m('select.rc-inline-select', {
                    value: draftVal.operation,
                    oncreate: focusSelf,
                    onchange: (e) => onChange({ ...draftVal, operation: e.target.value }),
                    onkeydown: onKey,
                }, STAT_OPTIONS.map(o => m('option', { value: o.value }, o.label))),
                m('select.rc-inline-select', {
                    value: draftVal.period,
                    onchange: (e) => onChange({ ...draftVal, period: e.target.value }),
                    onkeydown: onKey,
                }, PERIOD_OPTIONS.map(o => m('option', { value: o.value }, o.label))),
                draftVal.period === 'custom' && m('input.rc-inline-input[type=number][min=1]', {
                    style: 'width: 48px;',
                    value: draftVal.customDays,
                    oninput: (e) => onChange({ ...draftVal, customDays: e.target.value }),
                    onkeydown: onKey,
                }),
            ]);
        }

        const isNum = token.kind === 'number' || token.kind === 'delta';
        const width = token.kind === 'timestamp'
            ? '145px'
            : isNum
            ? '68px'
            : `${Math.min(200, Math.max(72, String(draftVal ?? '').length * 8 + 20))}px`;

        return m('input.rc-inline-input', {
            type: isNum ? 'number' : 'text',
            step: isNum ? 'any' : undefined,
            style: `width: ${width};`,
            value: draftVal,
            oncreate: focusSelf,
            onclick: stop,
            oninput: (e) => onChange(e.target.value),
            onkeydown: onKey,
        });
    };

    const renderDetails = (item) => {
        if (!item.details?.length) return null;

        const maxShown = 12;
        const sections = item.details.slice(0, maxShown);
        const hiddenCount = item.details.length - sections.length;

        return m('.mt-2.pt-2.border-t.flex.flex-col.gap-2', {
            onclick: (e) => e.stopPropagation(),
        }, [
            ...sections.map(sec => m('.rounded-lg.p-2.bg-lowered.border', [
                m('.flex.items-center.justify-between.gap-2.mb-1', [
                    m('span.text-2xs.font-bold.uppercase.tracking-wide', sec.title),
                    m('span.text-2xs.uppercase.px-1.5.py-0.5.rounded-full', {
                        style: 'background: var(--wa-color-surface-default); color: var(--wa-color-text-quiet); border: 1px solid var(--wa-color-surface-border);',
                    }, sec.op),
                ]),
                sec.fields.length === 0
                    ? m('span.text-xs.text-quiet.italic', 'No field details recorded.')
                    : m('.grid.gap-x-3.gap-y-1.text-xs', {
                        style: 'grid-template-columns: minmax(90px, auto) 1fr 1fr;',
                    }, [
                        m('span.text-2xs.text-quiet.uppercase.font-bold', 'Field'),
                        m('span.text-2xs.text-quiet.uppercase.font-bold', 'Before'),
                        m('span.text-2xs.text-quiet.uppercase.font-bold', 'After'),
                        ...sec.fields.flatMap(f => [
                            m('span.font-mono.text-2xs.text-quiet.break-all', f.label),
                            m('span.break-words.text-quiet', f.before),
                            m('span.break-words.font-medium', f.after),
                        ]),
                    ]),
            ])),
            hiddenCount > 0 && m('span.text-2xs.text-quiet.italic', `…and ${hiddenCount} more record(s) in this transaction.`),
        ]);
    };

    return {
        view({
            attrs: {
                item,
                expanded,
                allGroups,
                activeField,
                drafts,
                error,
                onToggleDetails,
                onActivateField,
                onFieldChange,
                onSaveEdits,
                onCancelEdits,
                onDelete,
            },
        }) {
            const isUndone = item.status === 'undone';
            const dirtyFields = item.tokens.filter(t => t.editable && isTokenDirty(t, drafts?.[t.field]));
            const isDirty = dirtyFields.length > 0;

            return m('.px-3.py-2.5.border-b.transition-colors', {
                class: [
                    isUndone ? 'opacity-60' : '',
                    (expanded || activeField || isDirty) ? 'bg-raised' : 'hover:bg-raised',
                ].filter(Boolean).join(' '),
            }, [
                m('.flex.items-start.gap-3', [
                    // Icon badge
                    m('.shrink-0.flex.items-center.justify-center.rounded-lg.mt-0.5', {
                        style: `width: 2rem; height: 2rem; background-color: ${item.color}1a; color: ${item.color};`,
                    }, m(icon(item.icon))),

                    // Content
                    m('.flex-1.min-w-0.cursor-pointer', {
                        onclick: onToggleDetails,
                    }, [
                        m('.flex.items-center.flex-wrap.gap-x-2.gap-y-0.5', [
                            m('span.text-sm.font-semibold.truncate', item.label),
                            m('span.text-2xs.text-quiet', { style: 'font-variant-numeric: tabular-nums;' }, `#${item.id}`),
                            isUndone && m('span.text-2xs.uppercase.font-bold.px-1.5.py-0.5.rounded-full', {
                                style: 'background: var(--wa-color-surface-lowered); color: var(--wa-color-text-quiet); border: 1px solid var(--wa-color-surface-border);',
                            }, 'Undone'),
                        ]),

                        // Inline editable summary line
                        m('.text-xs.text-quiet.break-words.mt-0.5.flex.flex-wrap.items-center.gap-x-1.5.gap-y-1', [
                            ...item.tokens.map((token, idx) => {
                                if (!token.editable) {
                                    return m('span', token.text);
                                }

                                const isEditingThis = activeField === token.field;
                                const draftVal = drafts?.[token.field] !== undefined
                                    ? drafts[token.field]
                                    : initialDraftForToken(token);
                                const fieldDirty = isTokenDirty(token, drafts?.[token.field]);
                                const sep = idx > 0 && item.tokens[idx - 1].editable ? m('span.text-quiet', '·') : null;

                                const prefix = token.kind === 'delta'
                                    ? null
                                    : token.label === '@'
                                    ? m('span', '@ ')
                                    : token.before !== null
                                    ? m('span', `${token.label}: ${token.before} → `)
                                    : m('span', `${token.label}: `);

                                const valueEl = isEditingThis
                                    ? renderInlineControl(token, draftVal, allGroups, {
                                        onChange: (val) => onFieldChange(token.field, val),
                                        onSave: onSaveEdits,
                                        onCancel: onCancelEdits,
                                    })
                                    : m('span.rc-chip', {
                                        class: fieldDirty ? 'font-semibold text-normal' : '',
                                        style: fieldDirty ? 'border-bottom-color: var(--wa-color-brand-fill-loud, #4f46e5);' : undefined,
                                        title: `Click to edit ${token.label}`,
                                        onclick: (e) => {
                                            e.stopPropagation();
                                            onActivateField(token);
                                        },
                                    }, [
                                        token.kind === 'color' && m('span.inline-block.rounded-sm.mr-1.align-middle', {
                                            style: `width: 10px; height: 10px; background: ${fieldDirty ? draftVal : token.rawValue}; border: 1px solid var(--wa-color-surface-border);`,
                                        }),
                                        fieldDirty ? (token.kind === 'summary' ? `${draftVal.operation} (${draftVal.period === 'custom' ? `${draftVal.customDays}d` : draftVal.period})` : String(draftVal)) : token.after,
                                    ]);

                                return [sep, m('span.inline-flex.items-center.gap-1', [prefix, valueEl])];
                            }),

                            isDirty && m('span.inline-flex.items-center.gap-1.ml-1', {
                                onclick: (e) => e.stopPropagation(),
                            }, [
                                m([button, '.plain.small'], {
                                    style: 'font-size: 0.7rem;',
                                    onclick: onCancelEdits,
                                }, 'Cancel'),
                                m([button, '.brand.accent.small'], {
                                    style: 'font-size: 0.7rem;',
                                    onclick: onSaveEdits,
                                }, 'Save'),
                            ]),

                            error && m('span.text-2xs', {
                                style: 'color: var(--wa-color-danger-fill-loud, #ef4444);',
                            }, error),
                        ]),
                    ]),

                    // Fixed right cluster — identical width/items on every row
                    m('.shrink-0.flex.items-center.gap-1', [
                        m('span.text-2xs.text-quiet.mr-1.hidden.sm:inline', {
                            style: 'font-variant-numeric: tabular-nums; width: 3.6rem; text-align: right;',
                        }, item.time),
                        m([button, '.plain.small'], {
                            title: expanded ? 'Hide details' : 'Show details',
                            onclick: (e) => {
                                e.stopPropagation();
                                onToggleDetails();
                            },
                        }, m(icon(expanded ? 'chevron-up' : 'chevron-down'))),
                        m([button, '.plain.danger.small'], {
                            title: 'Delete change',
                            onclick: (e) => {
                                e.stopPropagation();
                                onDelete();
                            },
                        }, m(icon`trash`)),
                    ]),
                ]),

                expanded && renderDetails(item),
            ]);
        },
    };
}

function RecentChanges() {
    let items = [];
    let allSeries = [];
    let allGroups = [];
    let loading = true;

    let filterSearch = '';
    let filterSeriesId = '';
    let filterCategory = 'all';
    let filterStatus = 'all';

    let expandAll = false;
    const expandedIds = new Set();

    // Inline summary editing state (only one row active at a time)
    let editingRowId = null;
    let activeField = null;
    let drafts = {};
    let editError = '';

    let undoRedo = { canUndo: false, canRedo: false, nextUndo: null, nextRedo: null };

    const resetEdit = () => {
        editingRowId = null;
        activeField = null;
        drafts = {};
        editError = '';
    };

    const load = async () => {
        loading = true;
        const [seriesList, groupList, txs, state] = await Promise.all([
            db.series.toArray(),
            db.groups.toArray(),
            db.getTransactions({
                seriesId: filterSeriesId ? Number(filterSeriesId) : null,
                status: filterStatus,
                limit: 500,
            }),
            db.getUndoRedoState(),
        ]);

        allSeries = seriesList.slice().sort((a, b) => a.name.localeCompare(b.name));
        allGroups = groupList.slice().sort((a, b) => a.name.localeCompare(b.name));
        undoRedo = state;

        const seriesTypes = Object.fromEntries(seriesList.map(s => [s.id, s.type]));
        const seriesNames = Object.fromEntries(seriesList.map(s => [s.id, s.name]));
        items = txs.map(tx => toItem(tx, { seriesTypes, seriesNames }));

        if (editingRowId != null && !items.some(i => i.id === editingRowId)) {
            resetEdit();
        }

        loading = false;
        m.redraw();
    };

    const getVisibleItems = () => {
        const query = filterSearch.trim().toLowerCase();
        return items.filter(item => {
            if (filterCategory !== 'all' && item.category !== filterCategory) return false;
            if (!query) return true;
            const hay = [
                item.label,
                item.summary,
                item.seriesName,
                item.timestamp,
                item.searchDetails,
                `#${item.id}`,
            ].join(' ').toLowerCase();
            return hay.includes(query);
        });
    };

    const hasActiveFilters = () =>
        !!filterSearch.trim() || !!filterSeriesId || filterCategory !== 'all' || filterStatus !== 'all';

    const clearFilters = () => {
        filterSearch = '';
        filterSeriesId = '';
        filterCategory = 'all';
        filterStatus = 'all';
        load();
    };

    const toggleDetails = (id) => {
        if (expandedIds.has(id)) expandedIds.delete(id);
        else expandedIds.add(id);
        m.redraw();
    };

    const toggleExpandAll = () => {
        expandAll = !expandAll;
        if (!expandAll) expandedIds.clear();
        m.redraw();
    };

    const activateField = (item, token) => {
        if (editingRowId !== item.id) {
            editingRowId = item.id;
            drafts = {};
            editError = '';
        }
        if (drafts[token.field] === undefined) {
            drafts[token.field] = initialDraftForToken(token);
        }
        activeField = token.field;
        editError = '';
        m.redraw();
    };

    const updateField = (item, field, value) => {
        if (editingRowId !== item.id) return;
        drafts[field] = value;
        editError = '';
        m.redraw();
    };

    const saveEdits = async (item) => {
        const dirtyTokens = item.tokens.filter(t => t.editable && isTokenDirty(t, drafts[t.field]));
        if (!dirtyTokens.length) {
            resetEdit();
            m.redraw();
            return;
        }

        const fields = {};
        let delta = null;
        for (const token of dirtyTokens) {
            const parsed = parseTokenDraft(token, drafts[token.field]);
            if (parsed.error) {
                editError = parsed.error;
                m.redraw();
                return;
            }
            if (token.isDelta) {
                delta = { value: parsed.value };
            } else {
                fields[token.field] = parsed.value;
            }
        }

        const patch = {
            ...(delta ? { delta } : {}),
            ...(Object.keys(fields).length ? { fields } : {}),
        };

        await db.editTransaction(item.id, patch);
        resetEdit();
        await Actions.refreshAfterTransactionChange();
        await load();
    };

    const cancelEdits = () => {
        resetEdit();
        m.redraw();
    };

    const handleDelete = async (item) => {
        const conflicts = await db.findDeleteConflicts(item.id);
        let cascadeConflicts = false;

        if (conflicts.length) {
            const ok = confirm(
                `${conflicts.length} later operation(s) depend on this record. Delete this change and remove those dependent operations too?`
            );
            if (!ok) return;
            cascadeConflicts = true;
        } else if (!confirm(`Delete "${item.label}"?`)) {
            return;
        }

        await db.deleteTransaction(item.id, { cascadeConflicts });
        if (editingRowId === item.id) resetEdit();
        await Actions.refreshAfterTransactionChange();
        await load();
    };

    const handleUndo = async () => {
        if (!undoRedo.canUndo) return;
        await db.undo();
        resetEdit();
        await Actions.refreshAfterTransactionChange();
        await load();
    };

    const handleRedo = async () => {
        if (!undoRedo.canRedo) return;
        await db.redo();
        resetEdit();
        await Actions.refreshAfterTransactionChange();
        await load();
    };

    return {
        oninit: load,

        view() {
            const visible = getVisibleItems();
            const dayGroups = groupByDay(visible);

            return m(panel, {
                title: 'Recent Changes',
                actions: [
                    m([button, '.outlined.small'], {
                        disabled: !undoRedo.canUndo,
                        title: undoRedo.nextUndo ? `Undo: ${undoRedo.nextUndo.label}` : 'Nothing to undo',
                        onclick: handleUndo,
                    }, [m(icon`rotate-left`), 'Undo']),
                    m([button, '.outlined.small'], {
                        disabled: !undoRedo.canRedo,
                        title: undoRedo.nextRedo ? `Redo: ${undoRedo.nextRedo.label}` : 'Nothing to redo',
                        onclick: handleRedo,
                    }, [m(icon`rotate-right`), 'Redo']),
                    m([button, '.filled.small'], {
                        onclick: () => { State.view = 'list'; m.redraw(); },
                    }, [m(icon`chevron-left`), 'Back']),
                ],
            }, [
                m('style', inlineStyles),
                m('.flex.flex-col.gap-3.pb-4', { style: 'height: calc(100% - 4rem);' }, [
                    // Filter bar
                    m('.flex.flex-wrap.items-center.gap-2', [
                        m('wa-input.flex-1[size=small][placeholder="Search changes..."][clearable]', {
                            style: 'min-width: 180px; max-width: 320px;',
                            value: filterSearch,
                            oninput: (e) => { filterSearch = e.target.value; },
                            onwa_clear: () => { filterSearch = ''; },
                        }, m(icon`magnifying-glass` + '[slot=start]')),
                        m(select, {
                            class: 'w-40',
                            value: filterSeriesId,
                            onchange: (e) => { filterSeriesId = e.target.value; load(); },
                            options: [
                                { value: '', label: 'All Series' },
                                ...allSeries.map(s => ({ value: String(s.id), label: s.name })),
                            ],
                        }),
                        m(select, {
                            class: 'w-32',
                            value: filterCategory,
                            onchange: (e) => { filterCategory = e.target.value; },
                            options: [
                                { value: 'all', label: 'All Types' },
                                { value: 'entries', label: 'Entries' },
                                { value: 'series', label: 'Series' },
                                { value: 'groups', label: 'Groups' },
                                { value: 'timers', label: 'Timers' },
                                { value: 'imports', label: 'Imports' },
                            ],
                        }),
                        m(select, {
                            class: 'w-28',
                            value: filterStatus,
                            onchange: (e) => { filterStatus = e.target.value; load(); },
                            options: [
                                { value: 'all', label: 'All' },
                                { value: 'applied', label: 'Applied' },
                                { value: 'undone', label: 'Undone' },
                            ],
                        }),
                        hasActiveFilters() && m([button, '.plain.small'], {
                            onclick: clearFilters,
                        }, [m(icon`xmark`), 'Clear']),
                        m([button, expandAll ? '.filled.small' : '.plain.small'], {
                            onclick: toggleExpandAll,
                            title: expandAll ? 'Collapse details' : 'Show details for all changes',
                        }, [m(icon(expandAll ? 'angles-up' : 'angles-down')), expandAll ? 'Hide details' : 'Show details']),
                        m('span.text-xs.text-quiet.ml-auto',
                            `${visible.length} ${visible.length === 1 ? 'change' : 'changes'} · last ${TRANSACTION_RETENTION_DAYS}d`
                        ),
                    ]),

                    // Scrollable transaction list
                    m('.flex-1.overflow-y-auto.custom-scrollbar.card.bg-default', [
                        loading
                            ? m('.wa-cluster.p-6.text-quiet.justify-center', [m('wa-spinner'), m('span', 'Loading…')])
                            : visible.length === 0
                            ? m('.p-8.text-center.text-quiet.text-sm',
                                hasActiveFilters()
                                    ? 'No changes match your filters.'
                                    : 'No recent changes recorded yet.'
                            )
                            : dayGroups.map(group => m('section', { key: group.key }, [
                                m('div.sticky.top-0.z-10.px-3.py-1.5.text-2xs.text-title.border-b.bg-lowered', {
                                    style: 'backdrop-filter: blur(6px);',
                                }, group.label),
                                group.items.map(item => m(TransactionRow, {
                                    key: item.id,
                                    item,
                                    expanded: expandAll || expandedIds.has(item.id),
                                    allGroups,
                                    activeField: editingRowId === item.id ? activeField : null,
                                    drafts: editingRowId === item.id ? drafts : null,
                                    error: editingRowId === item.id ? editError : '',
                                    onToggleDetails: () => toggleDetails(item.id),
                                    onActivateField: (token) => activateField(item, token),
                                    onFieldChange: (field, val) => updateField(item, field, val),
                                    onSaveEdits: () => saveEdits(item),
                                    onCancelEdits: cancelEdits,
                                    onDelete: () => handleDelete(item),
                                })),
                            ])),
                    ]),
                ]),
            ]);
        },
    };
}

export default RecentChanges;
