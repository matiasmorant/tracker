import Papa from 'papaparse';
import { format, elapsedSeconds } from './utils.js';
import Dexie from 'dexie';
import { parseISO, subDays } from 'date-fns';

const RETENTION_DAYS = 90;
const MAX_OPERATIONS = 5000;

const EDITABLE_PATHS = {
    entry:  ['timestamp', 'value', 'notes'],
    series: ['name', 'type', 'group', 'config.quickAddAction', 'config.activeChartView'],
    group:  ['name', 'color'],
};

const ENTITY_TABLES = { entry: 'entries', series: 'series', group: 'groups' };
const IGNORED_KEYS = new Set(['id', 'seriesId', 'summaryDisplay']);

export function flattenFields(obj, prefix = '') {
    const out = {};
    for (const [key, value] of Object.entries(obj ?? {})) {
        if (!prefix && IGNORED_KEYS.has(key)) continue;
        const path = prefix ? `${prefix}.${key}` : key;
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            Object.assign(out, flattenFields(value, path));
        } else if (value !== undefined) {
            out[path] = value;
        }
    }
    return out;
}

export function changedKeys(before, after) {
    const a = flattenFields(before);
    const b = flattenFields(after);
    return [...new Set([...Object.keys(a), ...Object.keys(b)])]
        .filter(key => JSON.stringify(a[key]) !== JSON.stringify(b[key]));
}

const snapshot = (value) => value === undefined || value === null ? value : JSON.parse(JSON.stringify(value));

class ChronosDB extends Dexie {
    constructor() {
        super('ChronosDB');

        this.version(1).stores({
            series: '++id, name, group, type, config',
            groups: '++id, name, color',
            entries: '++id, seriesId, timestamp, value, notes'
        });

        this.version(2).stores({
            series: '++id, group',
            groups: '++id',
            entries: '++id, seriesId, [seriesId+timestamp]'
        }).upgrade(tx => {
            return Promise.resolve();
        });

        this.version(3).stores({
            series: '++id, group',
            groups: '++id',
            entries: '++id, seriesId, [seriesId+timestamp]',
            operations: '++id, seq, timestamp, entity, entityId, seriesId, undone',
            checkpoints: '++id'
        }).upgrade(async tx => {
            const [series, groups, entries] = await Promise.all([
                tx.table('series').toArray(),
                tx.table('groups').toArray(),
                tx.table('entries').toArray()
            ]);
            await tx.table('checkpoints').put({ id: 1, seq: 0, state: { series, groups, entries } });
        });

        this.series      = this.table('series');
        this.groups      = this.table('groups');
        this.entries     = this.table('entries');
        this.operations  = this.table('operations');
        this.checkpoints = this.table('checkpoints');
    }

    _tables() {
        return [this.series, this.groups, this.entries, this.operations, this.checkpoints];
    }

    _stateTables() {
        return [this.series, this.groups, this.entries];
    }

    async _nextSeq() {
        const [cp, last] = await Promise.all([
            this.checkpoints.get(1),
            this.operations.orderBy('seq').last()
        ]);
        return Math.max(cp?.seq ?? 0, last?.seq ?? 0) + 1;
    }

    async _applyChanges(changes) {
        for (const ch of changes) {
            const table = this.table(ch.table);
            if (ch.action === 'delete') {
                await table.delete(ch.id);
            } else {
                const id = await table.put(ch.after);
                if (ch.after && ch.after.id === undefined) ch.after.id = id;
                if (ch.id === undefined || ch.id === null) ch.id = id;
            }
        }
    }

    async _applyChangesToState(state, changes) {
        for (const ch of changes) {
            const list = state[ch.table];
            if (!list) continue;
            const idx = list.findIndex(row => row.id === ch.id);
            if (ch.action === 'delete') {
                if (idx !== -1) list.splice(idx, 1);
            } else {
                const row = { ...snapshot(ch.after) };
                if (row.id === undefined) row.id = ch.id;
                if (idx !== -1) list[idx] = row;
                else list.push(row);
            }
        }
    }

    async _commitInTx(meta, changes) {
        const seq = await this._nextSeq();
        await this._applyChanges(changes);
        const op = {
            seq,
            timestamp: format.dateTime(new Date()),
            undone: false,
            ...meta,
            changes: snapshot(changes)
        };
        op.id = await this.operations.add(op);
        return op;
    }

    async commit(meta, changes) {
        return await this.transaction('rw', this._tables(), () => this._commitInTx(meta, changes));
    }

    async _computeState() {
        const cp = await this.checkpoints.get(1);
        const cpSeq = cp?.seq ?? 0;
        const ops = await this.operations.orderBy('seq').toArray();
        const state = cp?.state ? snapshot(cp.state) : { series: [], groups: [], entries: [] };
        for (const op of ops) {
            if (op.undone || op.seq <= cpSeq) continue;
            await this._applyChangesToState(state, op.changes ?? []);
        }
        return { state, ops, cpSeq };
    }

    async _writeState(state) {
        await this.series.clear();
        await this.groups.clear();
        await this.entries.clear();
        await this.series.bulkPut(state.series);
        await this.groups.bulkPut(state.groups);
        await this.entries.bulkPut(state.entries);
    }

    async ensureCheckpoint() {
        const cp = await this.checkpoints.get(1);
        if (cp) return;
        const [series, groups, entries, last] = await Promise.all([
            this.series.toArray(),
            this.groups.toArray(),
            this.entries.toArray(),
            this.operations.orderBy('seq').last()
        ]);
        await this.checkpoints.put({ id: 1, seq: last?.seq ?? 0, state: { series, groups, entries } });
    }

    async initialize() {
        await this.transaction('rw', this._tables(), async () => {
            await this.ensureCheckpoint();
            const { state, ops, cpSeq } = await this._computeState();
            const cutoff = format.dateTime(subDays(new Date(), RETENTION_DAYS));
            const byAge = ops.filter(op => op.timestamp < cutoff).length;
            const pruneCount = Math.max(byAge, Math.max(0, ops.length - MAX_OPERATIONS));
            if (pruneCount === 0) return;

            const keep = ops.slice(pruneCount);
            const newCpSeq = keep.reduce((max, op) => Math.max(max, op.seq), cpSeq);
            await this.operations.bulkDelete(ops.slice(0, pruneCount).map(op => op.id));
            await this.checkpoints.put({ id: 1, seq: newCpSeq, state });
            await this._writeState(state);
        });
    }

    async rebuildState() {
        const { state } = await this._computeState();
        await this.transaction('rw', this._stateTables(), () => this._writeState(state));
    }

    async getOperations() {
        return await this.operations.orderBy('seq').reverse().toArray();
    }

    editableFields(op) {
        const allowed = EDITABLE_PATHS[op?.entity];
        const changes = op?.changes ?? [];
        if (!allowed || changes.length !== 1) return [];
        const ch = changes[0];
        if (ch.table !== ENTITY_TABLES[op.entity] || (ch.action !== 'create' && ch.action !== 'update')) return [];
        return changedKeys(ch.before, ch.after).filter(key => allowed.includes(key));
    }

    async undoOperation(id) {
        await this.transaction('rw', this._tables(), async () => {
            await this.operations.update(id, { undone: true });
        });
        await this.rebuildState();
    }

    async redoOperation(id) {
        await this.transaction('rw', this._tables(), async () => {
            await this.operations.update(id, { undone: false });
        });
        await this.rebuildState();
    }

    async editOperationFields(id, fields) {
        await this.transaction('rw', this._tables(), async () => {
            const op = await this.operations.get(id);
            if (!op) return;
            const allowed = this.editableFields(op);
            const after = snapshot(op.changes[0].after);
            for (const key of allowed) {
                if (fields[key] === undefined) continue;
                let value = fields[key];
                if (key === 'value' || key === 'config.activeChartView') {
                    value = Number(value);
                    if (isNaN(value)) continue;
                } else if (key === 'timestamp') {
                    value = String(value).trim().replace('T', ' ');
                    if (!value) continue;
                } else {
                    value = String(value);
                }
                if (key.includes('.')) {
                    const [parent, child] = key.split('.');
                    after[parent] = { ...(after[parent] ?? {}), [child]: value };
                } else {
                    after[key] = value;
                }
            }
            await this.operations.put({ ...op, changes: [{ ...op.changes[0], after }] });
        });
        await this.rebuildState();
    }

    // --- Entry Methods ---
    async saveEntry(entryData, updateSummaries = false) {
        const before = entryData.id != null ? await this.entries.get(entryData.id) : null;
        const after = { ...entryData };
        if (before) after.id = before.id;
        else delete after.id;
        const action = before ? 'update' : 'create';
        const op = await this.commit(
            {
                entity: 'entry', action,
                entityId: after.id ?? null,
                seriesId: after.seriesId ?? before?.seriesId ?? null,
                label: before ? 'Updated entry' : 'Added entry'
            },
            [{ table: 'entries', action, id: after.id ?? null, before: snapshot(before), after: snapshot(after) }]
        );
        const entry = { ...after, id: op.changes[0].id };

        if (updateSummaries) {
            const series = await this.series.get(entryData.seriesId);
            return { entry, series };
        }

        return entry.id;
    }

    async deleteEntry(id) {
        const before = await this.entries.get(id);
        if (!before) return;
        return await this.commit(
            { entity: 'entry', action: 'delete', entityId: id, seriesId: before.seriesId, label: 'Deleted entry' },
            [{ table: 'entries', action: 'delete', id, before: snapshot(before) }]
        );
    }

    // --- Series Methods ---
    async saveSeries(data) {
        const before = data.id != null ? await this.series.get(data.id) : null;
        const after = { ...data };
        if (before) after.id = before.id;
        else delete after.id;
        const action = before ? 'update' : 'create';
        const op = await this.commit(
            { entity: 'series', action, entityId: after.id ?? null, seriesId: after.id ?? null,
              label: before ? 'Updated series' : 'Added series' },
            [{ table: 'series', action, id: after.id ?? null, before: snapshot(before), after: snapshot(after) }]
        );
        return op.changes[0].id;
    }

    async updateSeries(seriesId, patch) {
        return await this.transaction('rw', this._tables(), async () => {
            const before = await this.series.get(seriesId);
            if (!before) return;
            const after = typeof patch === 'function' ? patch(snapshot(before)) : { ...snapshot(before), ...patch };
            return await this._commitInTx(
                { entity: 'series', action: 'update', entityId: seriesId, seriesId,
                  label: 'Updated series' },
                [{ table: 'series', action: 'update', id: seriesId, before: snapshot(before), after: snapshot(after) }]
            );
        });
    }

    async deleteSeries(id) {
        return await this.transaction('rw', this._tables(), async () => {
            const before = await this.series.get(id);
            if (!before) return;
            const entryRows = await this.entries.where({ seriesId: id }).toArray();
            const changes = [
                ...entryRows.map(e => ({ table: 'entries', action: 'delete', id: e.id, before: snapshot(e) })),
                { table: 'series', action: 'delete', id, before: snapshot(before) }
            ];
            return await this._commitInTx(
                { entity: 'series', action: 'delete', entityId: id, seriesId: id,
                  label: `Deleted series "${before.name}"` },
                changes
            );
        });
    }

    // --- Group Methods ---
    async saveGroup(data, oldName = null) {
        return await this.transaction('rw', this._tables(), async () => {
            const before = data.id != null ? await this.groups.get(data.id) : null;
            const after = { ...data };
            if (before) after.id = before.id;
            else delete after.id;
            const changes = [];
            if (before && oldName && oldName !== data.name) {
                const affected = await this.series.where({ group: oldName }).toArray();
                for (const s of affected) {
                    changes.push({
                        table: 'series', action: 'update', id: s.id,
                        before: snapshot(s), after: { ...snapshot(s), group: data.name }
                    });
                }
            }
            changes.push({
                table: 'groups', action: before ? 'update' : 'create',
                id: after.id ?? null, before: snapshot(before), after: snapshot(after)
            });
            const op = await this._commitInTx(
                { entity: 'group', action: before ? 'update' : 'create',
                  entityId: after.id ?? null, label: before ? 'Updated group' : 'Added group' },
                changes
            );
            return op.changes.at(-1).id;
        });
    }

    async deleteGroup(id) {
        return await this.transaction('rw', this._tables(), async () => {
            const before = await this.groups.get(id);
            if (!before) return;
            const affected = before.name ? await this.series.where({ group: before.name }).toArray() : [];
            const changes = [
                ...affected.map(s => ({
                    table: 'series', action: 'update', id: s.id,
                    before: snapshot(s), after: { ...snapshot(s), group: null }
                })),
                { table: 'groups', action: 'delete', id, before: snapshot(before) }
            ];
            return await this._commitInTx(
                { entity: 'group', action: 'delete', entityId: id,
                  label: `Deleted group "${before.name}"` },
                changes
            );
        });
    }

    // --- Generic Internal Helpers ---
    isChrono(series) {
        const action = series.config?.quickAddAction;
        return action === 'chronometer' || action === 'exclusiveChronometer';
    }

    isExclusiveChrono(series) { return series.config?.quickAddAction === 'exclusiveChronometer'; }

    isRunning(series) {
        if (!this.isChrono(series)) return false;
        return !!series.startTime;
    }

    async stopRunningChrono(chrono) {
        if (!this.isRunning(chrono)) return;
        const elapsed = elapsedSeconds(chrono);
        return await this.transaction('rw', this._tables(), async () => {
            const before = await this.series.get(chrono.id);
            if (!before) return;
            return await this._commitInTx(
                { entity: 'entry', action: 'create', entityId: null, seriesId: chrono.id,
                  label: 'Stopped chronometer' },
                [
                    { table: 'series', action: 'update', id: chrono.id,
                      before: snapshot(before), after: { ...snapshot(before), startTime: null } },
                    { table: 'entries', action: 'create', id: null, before: null,
                      after: {
                          timestamp: format.dateTime(new Date()),
                          value: elapsed,
                          notes: '',
                          seriesId: chrono.id
                      } }
                ]
            );
        });
    }

    async toggle(chrono) {
        if (!this.isChrono(chrono)) { throw new Error('Series is not a chronometer'); }
        if (this.isRunning(chrono)) {
            return await this.stopRunningChrono(chrono);
        }
        if (this.isExclusiveChrono(chrono)) {
            const running = await this.series.toArray();
            for (const s of running) {
                if (s.id !== chrono.id && this.isExclusiveChrono(s) && this.isRunning(s)) {
                    await this.stopRunningChrono(s);
                }
            }
        }
        return await this.updateSeries(chrono.id, { startTime: new Date().toISOString() });
    }

    async quickCurrentTime(series) {
        const now = new Date();
        const secondsSinceMidnight = (now.getHours() * 3600) + (now.getMinutes() * 60) + now.getSeconds();

        await this.saveEntry({
            timestamp: format.dateTime(now),
            value: secondsSinceMidnight,
            notes: '',
            seriesId: series.id
        });
    }

    async quickIncrement(series) {
        const todayStr = format.day(new Date());
        const entries = await this.entries.where({seriesId: series.id}).toArray();
        const todayEntry = entries.find(x=>x.timestamp.startsWith(todayStr));

        if (todayEntry) {
            todayEntry.value = (todayEntry.value || 0) + 1;
            await this.saveEntry(todayEntry);
        } else {
            await this.saveEntry({
                timestamp: format.dateTime(new Date()),
                value: 1,
                notes: '',
                seriesId: series.id
            });
        }
    }

    async quickAction(series) {
        const action = series.config?.quickAddAction;
        if (action === 'increment'  ) { await this.quickIncrement(series); }
        if (action === 'chronometer' || action === 'exclusiveChronometer') { await this.toggle(series); }
        if (action === 'currentTime') { await this.quickCurrentTime(series); }
    }

    // --- Import / Export ---
    async exportJSON() {
        try {
            const [series, groups, entries] = await Promise.all([
                this.series.toArray(),
                this.groups.toArray(),
                this.entries.toArray()
            ]);

            return {
                appName: "Chronos",
                timestamp: format.dateTime(new Date()),
                data: { series, groups, entries }
            };
        } catch (err) {
            console.error('Export failed:', err);
            throw err;
        }
    }

    async exportCSV() {
        try {
            const [series, groups, entries] = await Promise.all([
                this.series.toArray(),
                this.groups.toArray(),
                this.entries.toArray()
            ]);

            let csv = "Tags\r\n\r\n";
            groups.forEach(g => { csv += `${g.name}\r\nColor,0\r\n\r\n`; });

            csv += "Units\r\n\r\n";
            series.forEach(s => {
                csv += `Unit for ${s.name}\r\nType,${s.type === 'time' ? 'duration' : 'number'}\r\nUp as green,true\r\n\r\n`;
            });

            csv += "Parameters\r\n\r\n";
            series.forEach(s => {
                csv += `${s.name}\r\nUnit,Unit for ${s.name}\r\nColor,0\r\nIs archived,false\r\n`;
                if (s.group) csv += `Tags,${s.group}\r\n`;

                const seriesEntries = entries
                    .filter(e => e.seriesId === s.id)
                    .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

                seriesEntries.forEach(e => {
                    csv += `,${e.timestamp},${e.value},\r\n`;
                });
                csv += "\r\n";
            });

            return csv;
        } catch (err) {
            console.error('CSV export failed:', err);
            throw err;
        }
    }

    async _recordBatch(work) {
        return await this.transaction('rw', this._tables(), async () => {
            const changes = [];
            const add = async (table, obj) => {
                const ch = { table, action: 'create', id: obj.id ?? null, before: null, after: { ...obj } };
                await this._applyChanges([ch]);
                changes.push(ch);
                return ch;
            };
            const result = await work(add);
            await this._commitInTx({ entity: 'mixed', action: 'import', label: result.label }, changes);
            return result.value;
        });
    }

    async importJSON(importData) {
        try {
            if (!importData.data || !importData.data.series) throw new Error('Invalid JSON format');
            const { series, groups, entries } = importData.data;

            await this._recordBatch(async add => {
                for (const group of groups || []) {
                    const g = { ...group };
                    delete g.id;
                    await add('groups', g);
                }

                const idMap = new Map();
                for (const s of series || []) {
                    const oldId = s.id;
                    const copy = { ...s };
                    delete copy.id;
                    copy.config = copy.config || { stat: 'mean', period: 'all', quickAddAction: 'manual' };
                    const ch = await add('series', copy);
                    idMap.set(oldId, ch.id);
                }

                for (const entry of entries || []) {
                    const newSeriesId = idMap.get(entry.seriesId);
                    if (newSeriesId === undefined) continue;
                    const e = { ...entry };
                    delete e.id;
                    e.seriesId = newSeriesId;
                    if (e.timestamp) e.timestamp = format.dateTime(parseISO(e.timestamp));
                    await add('entries', e);
                }
                return { label: 'Imported JSON' };
            });
            return true;
        } catch (err) {
            console.error('JSON import failed:', err);
            throw err;
        }
    }

    async importCSV(csvText) {
        return new Promise((resolve, reject) => {
            Papa.parse(csvText, {
                complete: async (results) => {
                    try {
                        const data = results.data;
                        const groups = [];
                        let inTags = false, inUnits = false;
                        const unitTypes = {};
                        let currentUnitName = null;

                        for (let row of data) {
                            const firstCell = row[0]?.trim();
                            if (firstCell === "Tags") { inTags = true; continue; }
                            if (firstCell === "Units") { inTags = false; inUnits = true; continue; }
                            if (firstCell === "Parameters") break;

                            if (inTags && firstCell && firstCell !== "Color") {
                                groups.push({ name: firstCell, color: '#6366f1' });
                            }
                            if (inUnits && firstCell && !firstCell.startsWith('Type')) {
                                currentUnitName = firstCell;
                            }
                            if (inUnits && firstCell === "Type" && currentUnitName) {
                                unitTypes[currentUnitName] = row[1]?.trim().toLowerCase();
                            }
                        }

                        const pendingSeries = [];
                        let inParameters = false, currentSeriesName = null, currentSeriesTags = "";
                        let currentSeriesType = 'number', currentEntries = [];

                        const flushSeries = () => {
                            if (currentSeriesName) {
                                pendingSeries.push({
                                    name: currentSeriesName,
                                    group: currentSeriesTags,
                                    type: currentSeriesType,
                                    entries: [...currentEntries]
                                });
                            }
                        };

                        for (let row of data) {
                            const firstCell = row[0]?.trim();
                            if (firstCell === "Parameters") { inParameters = true; continue; }
                            if (!inParameters) continue;

                            if (firstCell === "" && row[1]) {
                                let rawVal = parseFloat(row[2]);
                                currentEntries.push({
                                    timestamp: format.dateTime(parseISO(row[1])),
                                    value: currentSeriesType === 'time' ? rawVal / 1000 : rawVal,
                                    notes: row[3] || ''
                                });
                            } else if (firstCell === "Tags") {
                                currentSeriesTags = row[1];
                            } else if (firstCell === "Unit") {
                                currentSeriesType = (unitTypes[row[1]?.trim()] === 'duration') ? 'time' : 'number';
                            } else if (firstCell && !["Unit", "Color", "Is archived", "Tags", "Initial value"].includes(firstCell)) {
                                flushSeries();
                                currentSeriesName = firstCell;
                                currentSeriesTags = "";
                                currentSeriesType = 'number';
                                currentEntries = [];
                            }
                        }
                        flushSeries();

                        await this._recordBatch(async add => {
                            for (const group of groups) await add('groups', group);
                            for (const item of pendingSeries) {
                                const ch = await add('series', {
                                    name: item.name,
                                    group: item.group || '',
                                    type: item.type,
                                    config: { stat: 'mean', period: 'all', quickAddAction: 'manual' }
                                });
                                for (const entry of item.entries) {
                                    await add('entries', { ...entry, seriesId: ch.id });
                                }
                            }
                            return { label: 'Imported CSV' };
                        });
                        resolve();
                    } catch (err) { reject(err); }
                },
                error: (err) => reject(err)
            });
        });
    }

    async getSeriesWithEntries() {
        const series = await this.series.toArray();
        const entries = await this.entries.toArray();

        return series.map(s => ({
            ...s,
            entries: entries.filter(e => e.seriesId === s.id)
        }));
    }
}

const dbInstance = new ChronosDB();
export default dbInstance;
