export const TRANSACTION_RETENTION_DAYS = 60;
export const TRANSACTION_MAX_COUNT = 2000;

const UI_ONLY_SERIES_CONFIG_KEYS = new Set([
    'chartViews',
    'activeChartView',
    'chartSettings',
    'analysisSelection',
]);

export function clone(value) {
    if (value == null || typeof value !== 'object') return value;
    if (typeof structuredClone === 'function') return structuredClone(value);
    return JSON.parse(JSON.stringify(value));
}

export function deepEqual(a, b) {
    if (a === b) return true;
    if (a == null || b == null || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;

    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;

    for (const key of keysA) {
        if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
        if (!deepEqual(a[key], b[key])) return false;
    }
    return true;
}

export function changeKey(change) {
    return `${change.table}:${change.key}`;
}

export function isMeaningfulChange(table, before, after) {
    if (!before && !after) return false;
    if (!before || !after) return true;

    const stripIgnored = (obj) => {
        if (table !== 'series') return obj;
        const copy = clone(obj);
        delete copy.summaryDisplay;
        if (copy.config && typeof copy.config === 'object') {
            for (const key of UI_ONLY_SERIES_CONFIG_KEYS) {
                delete copy.config[key];
            }
        }
        return copy;
    };

    return !deepEqual(stripIgnored(before), stripIgnored(after));
}

export function getChangedFields(before, after, ignoreKeys = ['id', 'summaryDisplay']) {
    const ignored = new Set(ignoreKeys);
    const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
    const diffs = {};

    for (const key of keys) {
        if (ignored.has(key)) continue;
        const prev = before?.[key];
        const next = after?.[key];
        if (!deepEqual(prev, next)) {
            diffs[key] = [prev, next];
        }
    }
    return diffs;
}

export function parseDurationInput(raw) {
    if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, raw);
    const text = String(raw ?? '').trim();
    if (!text) return null;

    if (/^\d+(\.\d+)?$/.test(text)) {
        return Math.max(0, parseFloat(text));
    }

    if (/^\d+:\d{1,2}(:\d{1,2})?$/.test(text)) {
        const parts = text.split(':').map(Number);
        if (parts.length === 2) return parts[0] * 60 + parts[1];
        if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    }

    let total = 0;
    let matched = false;
    const regex = /(\d+(?:\.\d+)?)\s*([dhms])/gi;
    let match;
    while ((match = regex.exec(text)) !== null) {
        matched = true;
        const num = parseFloat(match[1]);
        const unit = match[2].toLowerCase();
        if (unit === 'd') total += num * 86400;
        else if (unit === 'h') total += num * 3600;
        else if (unit === 'm') total += num * 60;
        else if (unit === 's') total += num;
    }

    if (!matched) return null;
    const leftover = text.replace(regex, '').trim();
    if (leftover) return null;
    return Math.round(total);
}

export function formatChangeValue(val, seriesType, formatDuration) {
    if (val === undefined || val === null || val === '') return '—';
    if (seriesType === 'time' && typeof val === 'number' && formatDuration) {
        return formatDuration(val);
    }
    if (typeof val === 'object') return JSON.stringify(val);
    return String(val);
}

function formatSummaryItem(cfg) {
    if (!cfg || typeof cfg !== 'object') return formatChangeValue(cfg);
    const op = cfg.operation || 'mean';
    const period = cfg.period === 'custom'
        ? `${cfg.customDays ?? 30}d`
        : (cfg.period || 'all');
    return `${op} (${period})`;
}

function formatReadableValue(val, field, seriesType, formatDuration) {
    if (val === undefined || val === null || val === '') return '—';
    if (field === 'value' && seriesType === 'time' && typeof val === 'number' && formatDuration) {
        return formatDuration(val);
    }
    if (field === 'config.summaries' && Array.isArray(val)) {
        return val.length ? val.map(formatSummaryItem).join(', ') : 'none';
    }
    if (field.startsWith('config.summaries[') && typeof val === 'object') {
        return formatSummaryItem(val);
    }
    if (typeof val === 'object') return JSON.stringify(val);
    return String(val);
}

function flattenFieldDiffs(before, after, { table, prefix = '', seriesType = null, formatDuration = null } = {}) {
    const diffs = [];
    const ignored = new Set(prefix ? [] : ['id', 'summaryDisplay']);
    if (table === 'series' && prefix === 'config.') {
        for (const key of UI_ONLY_SERIES_CONFIG_KEYS) ignored.add(key);
    }

    const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
    for (const key of keys) {
        if (ignored.has(key)) continue;
        const prev = before?.[key];
        const next = after?.[key];
        if (deepEqual(prev, next)) continue;

        const fieldPath = `${prefix}${key}`;

        if (fieldPath === 'config.summaries' && (Array.isArray(prev) || Array.isArray(next))) {
            const prevArr = Array.isArray(prev) ? prev : [];
            const nextArr = Array.isArray(next) ? next : [];
            const maxLen = Math.max(prevArr.length, nextArr.length);
            for (let i = 0; i < maxLen; i++) {
                if (deepEqual(prevArr[i], nextArr[i])) continue;
                const itemPath = `config.summaries[${i}]`;
                diffs.push({
                    field: itemPath,
                    label: `summary #${i + 1}`,
                    before: i < prevArr.length ? formatSummaryItem(prevArr[i]) : '—',
                    after: i < nextArr.length ? formatSummaryItem(nextArr[i]) : '—',
                });
            }
            continue;
        }

        const bothPlainObjects =
            prev && next &&
            typeof prev === 'object' && typeof next === 'object' &&
            !Array.isArray(prev) && !Array.isArray(next);

        if (bothPlainObjects) {
            diffs.push(...flattenFieldDiffs(prev, next, {
                table,
                prefix: `${fieldPath}.`,
                seriesType,
                formatDuration,
            }));
            continue;
        }

        const label = fieldPath.startsWith('config.') ? fieldPath.slice('config.'.length) : fieldPath;
        diffs.push({
            field: fieldPath,
            label,
            before: formatReadableValue(prev, fieldPath, seriesType, formatDuration),
            after: formatReadableValue(next, fieldPath, seriesType, formatDuration),
        });
    }

    return diffs;
}

function recordSnapshotFields(record, { table, seriesType = null, formatDuration = null } = {}) {
    if (!record || typeof record !== 'object') return [];
    const fields = [];
    for (const [key, val] of Object.entries(record)) {
        if (key === 'id' || key === 'summaryDisplay' || key === 'seriesId') continue;
        if (val === undefined || val === null || val === '') continue;

        if (table === 'series' && key === 'config' && typeof val === 'object') {
            for (const [ck, cv] of Object.entries(val)) {
                if (UI_ONLY_SERIES_CONFIG_KEYS.has(ck) || cv === undefined) continue;
                const fieldPath = `config.${ck}`;
                fields.push({
                    field: fieldPath,
                    label: ck,
                    value: formatReadableValue(cv, fieldPath, seriesType, formatDuration),
                });
            }
            continue;
        }

        fields.push({
            field: key,
            label: key,
            value: formatReadableValue(val, key, seriesType, formatDuration),
        });
    }
    return fields;
}

/**
 * Returns structured per-record details for a transaction so UIs can show
 * exact field-level before/after diffs (including nested series config keys).
 */
export function getChangeDetails(tx, { formatDuration, seriesTypes = {} } = {}) {
    if (!tx?.changes?.length) return [];

    return tx.changes.map(c => {
        const sId = c.table === 'entries'
            ? (c.after?.seriesId ?? c.before?.seriesId ?? tx.seriesId)
            : (c.table === 'series' ? c.key : null);
        const seriesType = sId != null ? seriesTypes[sId] : null;
        const recordName = c.after?.name ?? c.before?.name;
        const title = c.table === 'entries'
            ? `Entry #${c.key}`
            : c.table === 'series'
            ? `Series${recordName ? ` "${recordName}"` : ` #${c.key}`}`
            : `Group${recordName ? ` "${recordName}"` : ` #${c.key}`}`;

        if (c.op === 'update') {
            const fields = flattenFieldDiffs(c.before, c.after, {
                table: c.table,
                seriesType,
                formatDuration,
            });
            return { table: c.table, key: c.key, op: c.op, title, fields };
        }

        const snapshot = c.op === 'create' ? c.after : c.before;
        const fields = recordSnapshotFields(snapshot, { table: c.table, seriesType, formatDuration }).map(f => ({
            field: f.field,
            label: f.label,
            before: c.op === 'delete' ? f.value : '—',
            after: c.op === 'create' ? f.value : '—',
        }));

        return { table: c.table, key: c.key, op: c.op, title, fields };
    });
}

export function formatChangeSummary(tx, { formatDuration, seriesTypes = {} } = {}) {
    if (!tx?.changes?.length) return '';

    if (tx.kind === 'import') {
        const counts = {};
        for (const c of tx.changes) counts[c.table] = (counts[c.table] || 0) + 1;
        return Object.entries(counts).map(([t, n]) => `${n} ${t}`).join(', ');
    }

    if (tx.kind === 'entry.increment') {
        const c = tx.changes[0];
        const delta = c?.delta?.value ?? 1;
        const sign = delta >= 0 ? '+' : '';
        if (c?.before && c?.after) {
            const extra = flattenFieldDiffs(c.before, c.after, { table: 'entries', formatDuration })
                .filter(f => f.field !== 'value');
            const base = `${sign}${delta} (${c.before.value ?? 0} → ${c.after.value ?? 0})`;
            return extra.length
                ? `${base}, ${extra.map(f => `${f.label}: ${f.before} → ${f.after}`).join(', ')}`
                : base;
        }
        return `${sign}${delta} (new: ${c?.after?.value ?? delta})`;
    }

    if (tx.kind === 'series.delete') {
        const seriesChange = tx.changes.find(c => c.table === 'series');
        const entryCount = tx.changes.filter(c => c.table === 'entries').length;
        const name = seriesChange?.before?.name ?? 'Series';
        return entryCount ? `Deleted "${name}" + ${entryCount} entries` : `Deleted "${name}"`;
    }

    if (tx.kind === 'group.delete') {
        const groupChange = tx.changes.find(c => c.table === 'groups');
        const seriesCount = tx.changes.filter(c => c.table === 'series').length;
        const name = groupChange?.before?.name ?? 'Group';
        return seriesCount ? `Deleted "${name}" (ungrouped ${seriesCount})` : `Deleted "${name}"`;
    }

    if (tx.kind === 'group.update' && tx.changes.length > 1) {
        const groupChange = tx.changes.find(c => c.table === 'groups');
        const seriesCount = tx.changes.filter(c => c.table === 'series').length;
        if (groupChange?.before?.name !== groupChange?.after?.name) {
            return `${groupChange.before.name} → ${groupChange.after.name} (${seriesCount} series)`;
        }
    }

    if (tx.kind === 'chrono.start' || tx.kind === 'chrono.stop') {
        const parts = [];
        const entryChanges = tx.changes.filter(c => c.table === 'entries' && c.after);
        for (const c of entryChanges) {
            const val = formatDuration ? formatDuration(c.after.value ?? 0) : `${c.after.value ?? 0}s`;
            parts.push(`saved ${val}`);
        }
        const starts = tx.changes.filter(c => c.table === 'series' && c.after?.startTime && !c.before?.startTime);
        if (starts.length) parts.push('started timer');
        if (!entryChanges.length && !starts.length) parts.push('stopped timer');
        return parts.join(', ');
    }

    const c = tx.changes[0];
    const type = c.table === 'entries' ? seriesTypes[c.after?.seriesId ?? c.before?.seriesId ?? tx.seriesId] : null;
    const fmt = (v) => formatChangeValue(v, type, formatDuration);

    if (c.op === 'create') {
        if (c.table === 'entries') {
            const base = `${fmt(c.after?.value)} @ ${c.after?.timestamp ?? ''}`.trim();
            return c.after?.notes ? `${base} (${c.after.notes})` : base;
        }
        return c.after?.name ?? 'Created';
    }

    if (c.op === 'delete') {
        if (c.table === 'entries') {
            return `Removed ${fmt(c.before?.value)} @ ${c.before?.timestamp ?? ''}`.trim();
        }
        return `Removed ${c.before?.name ?? ''}`.trim();
    }

    const fields = flattenFieldDiffs(c.before, c.after, {
        table: c.table,
        seriesType: type,
        formatDuration,
    });
    if (!fields.length) return 'No visible change';

    return fields.map(f => `${f.label}: ${f.before} → ${f.after}`).join(', ');
}

export function setByPath(obj, path, value) {
    const tokens = [];
    for (const part of String(path).split('.')) {
        const match = part.match(/^([^\[]+)\[(\d+)\]$/);
        if (match) {
            tokens.push(match[1], Number(match[2]));
        } else {
            tokens.push(part);
        }
    }

    let cur = obj;
    for (let i = 0; i < tokens.length - 1; i++) {
        const tok = tokens[i];
        const nextTok = tokens[i + 1];
        if (cur[tok] == null || typeof cur[tok] !== 'object') {
            cur[tok] = typeof nextTok === 'number' ? [] : {};
        }
        cur = cur[tok];
    }

    const last = tokens[tokens.length - 1];
    if (value === undefined && Array.isArray(cur) && typeof last === 'number') {
        cur.splice(last, 1);
    } else if (value === undefined && typeof cur === 'object') {
        delete cur[last];
    } else {
        cur[last] = clone(value);
    }
    return obj;
}

function getByPath(obj, path) {
    let cur = obj;
    for (const part of String(path).split('.')) {
        if (cur == null) return undefined;
        const match = part.match(/^([^\[]+)\[(\d+)\]$/);
        if (match) {
            cur = cur[match[1]]?.[Number(match[2])];
        } else {
            cur = cur[part];
        }
    }
    return cur;
}

function patchNestedDiff(target, before, after, { skipKeys = new Set(), prefix = '' } = {}) {
    const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
    for (const key of keys) {
        if (skipKeys.has(key)) continue;
        const prev = before?.[key];
        const next = after?.[key];
        if (deepEqual(prev, next)) continue;

        const fieldPath = `${prefix}${key}`;

        if (fieldPath === 'config.summaries' && (Array.isArray(prev) || Array.isArray(next))) {
            const prevArr = Array.isArray(prev) ? prev : [];
            const nextArr = Array.isArray(next) ? next : [];
            const baseArr = Array.isArray(target[key]) ? clone(target[key]) : [];
            const maxLen = Math.max(prevArr.length, nextArr.length);
            for (let i = 0; i < maxLen; i++) {
                if (deepEqual(prevArr[i], nextArr[i])) continue;
                if (i < nextArr.length) {
                    baseArr[i] = clone(nextArr[i]);
                } else {
                    baseArr[i] = undefined;
                }
            }
            target[key] = baseArr.filter(x => x !== undefined);
            continue;
        }

        const bothPlainObjects =
            prev && next &&
            typeof prev === 'object' && typeof next === 'object' &&
            !Array.isArray(prev) && !Array.isArray(next);

        if (bothPlainObjects) {
            if (!target[key] || typeof target[key] !== 'object' || Array.isArray(target[key])) {
                target[key] = {};
            }
            patchNestedDiff(target[key], prev, next, { prefix: `${fieldPath}.` });
            continue;
        }

        if (next === undefined) {
            delete target[key];
        } else {
            target[key] = clone(next);
        }
    }
}

function applyUpdateChange(state, change) {
    const next = clone(state);
    const skipKeys = new Set(['id', 'summaryDisplay']);

    if (change.delta && typeof change.delta === 'object') {
        for (const [field, d] of Object.entries(change.delta)) {
            next[field] = (Number(next[field]) || 0) + Number(d);
            skipKeys.add(field);
        }
    }

    patchNestedDiff(next, change.before, change.after, { skipKeys });
    return next;
}

function sortAppliedAsc(allTxs) {
    return allTxs
        .filter(tx => tx.status === 'applied')
        .slice()
        .sort((a, b) => a.id - b.id);
}

/**
 * Replays all applied transactions touching a given (table, key) starting from
 * `startIndex` (in `appliedTxs`) with `initialState`.
 * Returns { finalState, updatedTxMap, conflictTxIds }.
 */
function replayRecordChain(table, key, baseState, subsequentEntries) {
    let state = clone(baseState);
    const updatedChanges = [];
    const conflictTxIds = [];

    for (const item of subsequentEntries) {
        const change = clone(item.change);

        if (change.op === 'create') {
            change.before = null;
            state = clone(change.after);
            updatedChanges.push({ txId: item.txId, changeIndex: item.changeIndex, change });
        } else if (change.op === 'delete') {
            if (state == null) {
                conflictTxIds.push(item.txId);
                continue;
            }
            change.before = clone(state);
            change.after = null;
            state = null;
            updatedChanges.push({ txId: item.txId, changeIndex: item.changeIndex, change });
        } else if (change.op === 'update') {
            if (state == null) {
                conflictTxIds.push(item.txId);
                continue;
            }
            const nextState = applyUpdateChange(state, change);
            change.before = clone(state);
            change.after = clone(nextState);
            state = nextState;
            updatedChanges.push({ txId: item.txId, changeIndex: item.changeIndex, change });
        }
    }

    return { finalState: state, updatedChanges, conflictTxIds };
}

function collectSubsequentForRecord(appliedTxs, afterTxId, targetKey) {
    const list = [];
    for (const tx of appliedTxs) {
        if (tx.id <= afterTxId) continue;
        tx.changes.forEach((change, changeIndex) => {
            if (changeKey(change) === targetKey) {
                list.push({ txId: tx.id, changeIndex, change });
            }
        });
    }
    return list;
}

/**
 * Checks whether deleting `targetTx` would leave later applied operations
 * without a record to update/delete (e.g., deleting a `create` that later `update`s depend on).
 */
export function findDeleteConflicts(targetTx, allTxs) {
    if (!targetTx || targetTx.status !== 'applied') return [];
    const applied = sortAppliedAsc(allTxs);
    const conflictIds = new Set();

    for (const change of targetTx.changes || []) {
        const key = changeKey(change);
        const subsequent = collectSubsequentForRecord(applied, targetTx.id, key);
        if (!subsequent.length) continue;

        const { conflictTxIds } = replayRecordChain(change.table, change.key, change.before ?? null, subsequent);
        for (const id of conflictTxIds) conflictIds.add(id);
    }

    return [...conflictIds].sort((a, b) => a - b);
}

/**
 * Plans deleting a transaction from history and updating affected current-state records.
 * When `cascadeConflicts` is true, dependent changes that lose their base record are removed too.
 */
export function planDeleteTransaction(targetTx, allTxs, { cascadeConflicts = false } = {}) {
    const txById = new Map(allTxs.map(tx => [tx.id, clone(tx)]));
    const deleteTxIds = new Set([targetTx.id]);
    const updatedTxs = new Map();
    const dbWrites = []; // { table, key, value } (value === null means delete)

    if (targetTx.status !== 'applied') {
        return { dbWrites, updatedTxs: [], deleteTxIds: [...deleteTxIds], conflicts: [] };
    }

    const conflicts = findDeleteConflicts(targetTx, allTxs);
    if (conflicts.length && !cascadeConflicts) {
        return { dbWrites, updatedTxs: [], deleteTxIds: [], conflicts };
    }

    const applied = sortAppliedAsc(allTxs).filter(tx => tx.id !== targetTx.id);
    const removedChangeKeysByTx = new Map();

    // Track earliest base state per (table:key) touched by targetTx.
    const touched = new Map();
    for (const change of targetTx.changes || []) {
        const k = changeKey(change);
        if (!touched.has(k)) {
            touched.set(k, { table: change.table, key: change.key, baseState: change.before ?? null });
        }
    }

    for (const [k, { table, key, baseState }] of touched.entries()) {
        const subsequent = collectSubsequentForRecord(applied, targetTx.id, k);
        const { finalState, updatedChanges, conflictTxIds } = replayRecordChain(table, key, baseState, subsequent);

        for (const item of updatedChanges) {
            const tx = updatedTxs.get(item.txId) || txById.get(item.txId);
            if (!tx) continue;
            tx.changes[item.changeIndex] = item.change;
            updatedTxs.set(item.txId, tx);
        }

        if (cascadeConflicts && conflictTxIds.length) {
            for (const cTxId of conflictTxIds) {
                if (!removedChangeKeysByTx.has(cTxId)) removedChangeKeysByTx.set(cTxId, new Set());
                removedChangeKeysByTx.get(cTxId).add(k);
            }
        }

        dbWrites.push({ table, key, value: finalState });
    }

    for (const [cTxId, removedKeys] of removedChangeKeysByTx.entries()) {
        const tx = updatedTxs.get(cTxId) || txById.get(cTxId);
        if (!tx) continue;
        tx.changes = tx.changes.filter(c => !removedKeys.has(changeKey(c)));
        if (tx.changes.length === 0) {
            updatedTxs.delete(cTxId);
            deleteTxIds.add(cTxId);
        } else {
            updatedTxs.set(cTxId, tx);
        }
    }

    return {
        dbWrites,
        updatedTxs: [...updatedTxs.values()],
        deleteTxIds: [...deleteTxIds],
        conflicts: [],
    };
}

/**
 * Returns the primary editable change of a transaction (and its index), or null.
 */
export function getEditableChange(tx) {
    if (!tx?.changes?.length) return null;
    if (tx.kind === 'import' || tx.kind === 'series.delete' || tx.kind === 'group.delete') return null;

    if (tx.kind === 'entry.increment') {
        const idx = tx.changes.findIndex(c => c.table === 'entries');
        return idx >= 0 ? { index: idx, change: tx.changes[idx] } : null;
    }

    if (tx.kind.startsWith('entry.')) {
        const idx = tx.changes.findIndex(c => c.table === 'entries' && c.op !== 'delete');
        return idx >= 0 ? { index: idx, change: tx.changes[idx] } : null;
    }

    if (tx.kind.startsWith('series.')) {
        const idx = tx.changes.findIndex(c => c.table === 'series' && c.op !== 'delete');
        return idx >= 0 ? { index: idx, change: tx.changes[idx] } : null;
    }

    if (tx.kind.startsWith('group.')) {
        const idx = tx.changes.findIndex(c => c.table === 'groups' && c.op !== 'delete');
        return idx >= 0 ? { index: idx, change: tx.changes[idx] } : null;
    }

    return null;
}

function inferFieldEditorKind(table, field, seriesType) {
    if (table === 'entries') {
        if (field === 'value') return seriesType === 'time' ? 'duration' : 'number';
        if (field === 'timestamp') return 'timestamp';
        if (field === 'notes') return 'text';
        return 'text';
    }
    if (table === 'series') {
        if (field === 'name') return 'text';
        if (field === 'type') return 'select';
        if (field === 'group') return 'select';
        if (field === 'config.quickAddAction') return 'select';
        if (field.startsWith('config.summaries[')) return 'summary';
        return null;
    }
    if (table === 'groups') {
        if (field === 'name') return 'text';
        if (field === 'color') return 'color';
        return null;
    }
    return null;
}

/**
 * Returns compact inline tokens for a transaction's summary line.
 * Editable tokens carry `{ editable: true, field, label, kind, rawValue, before, after, isDelta?, seriesType? }`
 * so the UI can render only the actually changed fields as click-to-edit values right inside the summary.
 */
export function getSummaryTokens(tx, { formatDuration, seriesTypes = {} } = {}) {
    if (!tx?.changes?.length) return [];

    const editable = getEditableChange(tx);
    if (!editable) {
        return [{ editable: false, text: formatChangeSummary(tx, { formatDuration, seriesTypes }) }];
    }

    const c = editable.change;
    const sId = c.table === 'entries'
        ? (c.after?.seriesId ?? c.before?.seriesId ?? tx.seriesId)
        : (c.table === 'series' ? c.key : null);
    const seriesType = sId != null ? (c.after?.type ?? seriesTypes[sId]) : null;
    const tokens = [];

    if (tx.kind === 'entry.increment') {
        const delta = c.delta?.value ?? 1;
        const sign = delta >= 0 ? '+' : '';
        tokens.push({
            editable: true,
            field: 'delta.value',
            label: 'delta',
            kind: 'delta',
            isDelta: true,
            rawValue: delta,
            before: null,
            after: `${sign}${delta}`,
        });

        if (c.before && c.after) {
            tokens.push({ editable: false, text: ` (${c.before.value ?? 0} → ${c.after.value ?? 0})` });
            const extra = flattenFieldDiffs(c.before, c.after, { table: 'entries', formatDuration })
                .filter(f => f.field !== 'value');
            for (const f of extra) {
                const kind = inferFieldEditorKind('entries', f.field, seriesType);
                tokens.push({
                    editable: !!kind,
                    field: f.field,
                    label: f.label,
                    kind,
                    rawValue: getByPath(c.after, f.field),
                    before: f.before,
                    after: f.after,
                    seriesType,
                });
            }
        } else {
            tokens.push({ editable: false, text: ` (new: ${c.after?.value ?? delta})` });
        }
        return tokens;
    }

    if (c.op === 'create') {
        if (c.table === 'entries') {
            const valRaw = c.after?.value ?? 0;
            tokens.push({
                editable: true,
                field: 'value',
                label: 'value',
                kind: seriesType === 'time' ? 'duration' : 'number',
                rawValue: valRaw,
                before: null,
                after: formatReadableValue(valRaw, 'value', seriesType, formatDuration),
                seriesType,
            });
            tokens.push({
                editable: true,
                field: 'timestamp',
                label: '@',
                kind: 'timestamp',
                rawValue: c.after?.timestamp ?? '',
                before: null,
                after: c.after?.timestamp || '—',
            });
            if (c.after?.notes) {
                tokens.push({
                    editable: true,
                    field: 'notes',
                    label: 'notes',
                    kind: 'text',
                    rawValue: c.after.notes,
                    before: null,
                    after: c.after.notes,
                });
            }
            return tokens;
        }

        if (c.table === 'series') {
            tokens.push({
                editable: true,
                field: 'name',
                label: 'name',
                kind: 'text',
                rawValue: c.after?.name ?? '',
                before: null,
                after: c.after?.name || '—',
            });
            tokens.push({
                editable: true,
                field: 'type',
                label: 'type',
                kind: 'select',
                rawValue: c.after?.type ?? 'number',
                before: null,
                after: c.after?.type ?? 'number',
                seriesType,
            });
            return tokens;
        }

        if (c.table === 'groups') {
            tokens.push({
                editable: true,
                field: 'name',
                label: 'name',
                kind: 'text',
                rawValue: c.after?.name ?? '',
                before: null,
                after: c.after?.name || '—',
            });
            if (c.after?.color) {
                tokens.push({
                    editable: true,
                    field: 'color',
                    label: 'color',
                    kind: 'color',
                    rawValue: c.after.color,
                    before: null,
                    after: c.after.color,
                });
            }
            return tokens;
        }
    }

    // Update transactions: expose ONLY the fields that actually changed
    const fields = flattenFieldDiffs(c.before, c.after, {
        table: c.table,
        seriesType,
        formatDuration,
    });

    if (!fields.length) {
        return [{ editable: false, text: 'No visible change' }];
    }

    for (const f of fields) {
        const rawValue = getByPath(c.after, f.field);
        let kind = inferFieldEditorKind(c.table, f.field, seriesType);
        if (kind === 'summary' && (!rawValue || typeof rawValue !== 'object')) {
            kind = null; // deleted summary item — keep read-only
        }
        tokens.push({
            editable: !!kind,
            field: f.field,
            label: f.label,
            kind,
            rawValue,
            before: f.before,
            after: f.after,
            seriesType,
        });
    }

    if (tx.kind === 'group.update' && tx.changes.length > 1) {
        const seriesCount = tx.changes.filter(ch => ch.table === 'series').length;
        if (seriesCount > 0) {
            tokens.push({ editable: false, text: ` (${seriesCount} series)` });
        }
    }

    return tokens;
}

/**
 * Plans editing a transaction's primary change (`after` fields and/or `delta`)
 * and replaying any later applied transactions touching that same record.
 *
 * `patch`: { fields?: { [path]: value }, delta?: { value: number } }
 */
export function planEditTransaction(targetTx, patch, allTxs) {
    const editable = getEditableChange(targetTx);
    if (!editable) return { dbWrites: [], updatedTxs: [] };

    const txById = new Map(allTxs.map(tx => [tx.id, clone(tx)]));
    const updatedTarget = txById.get(targetTx.id);
    const targetChange = updatedTarget.changes[editable.index];

    if (patch.delta && typeof patch.delta === 'object') {
        targetChange.delta = { ...(targetChange.delta || {}), ...clone(patch.delta) };
    }

    if (patch.fields && typeof patch.fields === 'object') {
        targetChange.after = clone(targetChange.after || targetChange.before || {});
        for (const [path, val] of Object.entries(patch.fields)) {
            setByPath(targetChange.after, path, val);
        }
    }

    if (
        updatedTarget.kind === 'group.update' &&
        targetChange.table === 'groups' &&
        patch.fields?.name !== undefined
    ) {
        for (const c of updatedTarget.changes) {
            if (c.table === 'series' && c.after && c.before?.group !== c.after?.group) {
                c.after = { ...c.after, group: patch.fields.name };
            }
        }
    }

    if (targetChange.delta && targetChange.op === 'update') {
        const nextAfter = clone(targetChange.after || targetChange.before || {});
        for (const [field, d] of Object.entries(targetChange.delta)) {
            nextAfter[field] = (Number(targetChange.before?.[field]) || 0) + Number(d);
        }
        if (patch.fields) {
            for (const [path, val] of Object.entries(patch.fields)) {
                setByPath(nextAfter, path, val);
            }
        }
        targetChange.after = nextAfter;
    } else if (targetChange.delta && targetChange.op === 'create' && patch.delta?.value !== undefined) {
        targetChange.after = { ...(targetChange.after || {}), value: Number(patch.delta.value) };
    }

    if (updatedTarget.kind === 'entry.increment' && targetChange.delta?.value !== undefined) {
        const d = Number(targetChange.delta.value);
        const sign = d >= 0 ? '+' : '';
        updatedTarget.label = updatedTarget.label.replace(/^[+-]?\d+(\.\d+)?/, `${sign}${d}`);
    }

    const updatedTxs = new Map([[updatedTarget.id, updatedTarget]]);
    const dbWrites = [];

    if (updatedTarget.status === 'applied') {
        const applied = sortAppliedAsc(allTxs);
        const key = changeKey(targetChange);
        const subsequent = collectSubsequentForRecord(applied, updatedTarget.id, key);
        const { finalState, updatedChanges } = replayRecordChain(
            targetChange.table,
            targetChange.key,
            targetChange.after ?? null,
            subsequent
        );

        for (const item of updatedChanges) {
            const tx = updatedTxs.get(item.txId) || txById.get(item.txId);
            if (!tx) continue;
            tx.changes[item.changeIndex] = item.change;
            updatedTxs.set(item.txId, tx);
        }

        dbWrites.push({ table: targetChange.table, key: targetChange.key, value: finalState });
    }

    return {
        dbWrites,
        updatedTxs: [...updatedTxs.values()],
    };
}
