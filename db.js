import Papa from 'papaparse';
import { format, elapsedSeconds } from './utils.js';
import Dexie from 'dexie';
import { parseISO, subDays } from 'date-fns';
import { calculateSeriesSummary } from './analytics.js';
import {
    TRANSACTION_RETENTION_DAYS,
    TRANSACTION_MAX_COUNT,
    clone,
    isMeaningfulChange,
    findDeleteConflicts as findPlanDeleteConflicts,
    planDeleteTransaction,
    planEditTransaction,
} from './transactions.js';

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
        }).upgrade(() => Promise.resolve());

        this.version(3).stores({
            series: '++id, group',
            groups: '++id',
            entries: '++id, seriesId, [seriesId+timestamp]',
            transactions: '++id, timestamp, kind, seriesId, status'
        });

        this.series       = this.table('series');
        this.groups       = this.table('groups');
        this.entries      = this.table('entries');
        this.transactions = this.table('transactions');
    }

    // --- Transaction Log Helpers ---
    async _recordTransaction({ kind, label, seriesId = null, changes }) {
        const filtered = (changes || []).filter(c => c && isMeaningfulChange(c.table, c.before, c.after));
        if (!filtered.length) return null;

        // Clear the redo tail when a new operation is performed.
        await this.transactions.where({ status: 'undone' }).delete();

        const txRecord = {
            timestamp: format.dateTime(new Date()),
            kind,
            label,
            seriesId,
            status: 'applied',
            changes: filtered.map(c => ({
                table: c.table,
                key: c.key,
                op: c.op,
                before: clone(c.before ?? null),
                after: clone(c.after ?? null),
                ...(c.delta ? { delta: clone(c.delta) } : {}),
            })),
        };

        return await this.transactions.add(txRecord);
    }

    async _applyRecordWrite(table, key, value) {
        const tbl = this.table(table);
        if (value == null) {
            await tbl.delete(key);
        } else {
            await tbl.put({ ...clone(value), id: key });
        }
    }

    async pruneTransactions({ maxDays = TRANSACTION_RETENTION_DAYS, maxCount = TRANSACTION_MAX_COUNT } = {}) {
        const cutoff = format.dateTime(subDays(new Date(), maxDays));
        await this.transactions.where('timestamp').below(cutoff).delete();

        const total = await this.transactions.count();
        if (total > maxCount) {
            const overflow = total - maxCount;
            const oldestKeys = await this.transactions.orderBy('id').limit(overflow).primaryKeys();
            await this.transactions.bulkDelete(oldestKeys);
        }
    }

    async getTransactions({ seriesId = null, status = 'all', limit = 500 } = {}) {
        let rows = await this.transactions.orderBy('id').reverse().toArray();
        if (seriesId != null) {
            rows = rows.filter(tx => tx.seriesId === seriesId);
        }
        if (status && status !== 'all') {
            rows = rows.filter(tx => tx.status === status);
        }
        return limit ? rows.slice(0, limit) : rows;
    }

    async getUndoRedoState() {
        const applied = await this.transactions.where({ status: 'applied' }).sortBy('id');
        const undone = await this.transactions.where({ status: 'undone' }).sortBy('id');
        return {
            canUndo: applied.length > 0,
            canRedo: undone.length > 0,
            nextUndo: applied.at(-1) || null,
            nextRedo: undone[0] || null,
        };
    }

    async undo() {
        return await this.transaction('rw', this.series, this.groups, this.entries, this.transactions, async () => {
            const applied = await this.transactions.where({ status: 'applied' }).sortBy('id');
            const target = applied.at(-1);
            if (!target) return null;

            for (let i = target.changes.length - 1; i >= 0; i--) {
                const c = target.changes[i];
                await this._applyRecordWrite(c.table, c.key, c.before);
            }

            target.status = 'undone';
            await this.transactions.put(target);
            return target;
        });
    }

    async redo() {
        return await this.transaction('rw', this.series, this.groups, this.entries, this.transactions, async () => {
            const undone = await this.transactions.where({ status: 'undone' }).sortBy('id');
            const target = undone[0];
            if (!target) return null;

            for (const c of target.changes) {
                await this._applyRecordWrite(c.table, c.key, c.after);
            }

            target.status = 'applied';
            await this.transactions.put(target);
            return target;
        });
    }

    async findDeleteConflicts(txId) {
        const allTxs = await this.transactions.orderBy('id').toArray();
        const target = allTxs.find(tx => tx.id === txId);
        if (!target) return [];
        return findPlanDeleteConflicts(target, allTxs);
    }

    async deleteTransaction(txId, { cascadeConflicts = false } = {}) {
        return await this.transaction('rw', this.series, this.groups, this.entries, this.transactions, async () => {
            const allTxs = await this.transactions.orderBy('id').toArray();
            const target = allTxs.find(tx => tx.id === txId);
            if (!target) return { deleted: false, conflicts: [] };

            const plan = planDeleteTransaction(target, allTxs, { cascadeConflicts });
            if (plan.conflicts.length) {
                return { deleted: false, conflicts: plan.conflicts };
            }

            for (const write of plan.dbWrites) {
                await this._applyRecordWrite(write.table, write.key, write.value);
            }
            for (const tx of plan.updatedTxs) {
                await this.transactions.put(tx);
            }
            for (const id of plan.deleteTxIds) {
                await this.transactions.delete(id);
            }

            return { deleted: true, conflicts: [], deletedIds: plan.deleteTxIds };
        });
    }

    async editTransaction(txId, patch) {
        return await this.transaction('rw', this.series, this.groups, this.entries, this.transactions, async () => {
            const allTxs = await this.transactions.orderBy('id').toArray();
            const target = allTxs.find(tx => tx.id === txId);
            if (!target) return null;

            const plan = planEditTransaction(target, patch, allTxs);
            for (const write of plan.dbWrites) {
                await this._applyRecordWrite(write.table, write.key, write.value);
            }
            for (const tx of plan.updatedTxs) {
                await this.transactions.put(tx);
            }
            return plan.updatedTxs.find(tx => tx.id === txId) || null;
        });
    }

    // --- Series Methods ---
    async saveSeries(seriesData, { record = true, kind, label } = {}) {
        return await this.transaction('rw', this.series, this.transactions, async () => {
            const hasId = seriesData.id != null;
            const before = hasId ? await this.series.get(seriesData.id) : null;
            const data = clone(seriesData);
            if (!hasId) delete data.id;
            delete data.summaryDisplay;

            const id = await this.series.put(data);
            const after = { ...data, id };

            if (record) {
                const op = before ? 'update' : 'create';
                const txKind = kind || (before ? 'series.update' : 'series.create');
                const txLabel = label || (before ? `Edit series: ${after.name}` : `New series: ${after.name}`);
                await this._recordTransaction({
                    kind: txKind,
                    label: txLabel,
                    seriesId: id,
                    changes: [{ table: 'series', key: id, op, before, after }],
                });
            }

            return id;
        });
    }

    async deleteSeries(id) {
        return await this.transaction('rw', this.series, this.entries, this.transactions, async () => {
            const series = await this.series.get(id);
            const entries = await this.entries.where({ seriesId: id }).toArray();
            await this.series.delete(id);
            await this.entries.where({ seriesId: id }).delete();

            if (series) {
                const changes = [
                    { table: 'series', key: id, op: 'delete', before: series, after: null },
                    ...entries.map(e => ({ table: 'entries', key: e.id, op: 'delete', before: e, after: null })),
                ];
                await this._recordTransaction({
                    kind: 'series.delete',
                    label: `Delete series: ${series.name}`,
                    seriesId: id,
                    changes,
                });
            }
        });
    }

    async saveEntry(entryData, updateSummaries = false, { record = true, kind, label, delta } = {}) {
        return await this.transaction('rw', this.series, this.entries, this.transactions, async () => {
            const hasId = entryData.id != null;
            const before = hasId ? await this.entries.get(entryData.id) : null;
            const data = clone(entryData);
            if (!hasId) delete data.id;

            const id = await this.entries.put(data);
            const after = { ...data, id };
            const series = await this.series.get(after.seriesId);

            if (record) {
                const op = before ? 'update' : 'create';
                const txKind = kind || (before ? 'entry.update' : 'entry.create');
                const seriesName = series?.name || `Series #${after.seriesId}`;
                const txLabel = label || (before ? `Edit entry: ${seriesName}` : `Add entry: ${seriesName}`);
                await this._recordTransaction({
                    kind: txKind,
                    label: txLabel,
                    seriesId: after.seriesId,
                    changes: [{ table: 'entries', key: id, op, before, after, ...(delta ? { delta } : {}) }],
                });
            }

            if (updateSummaries) {
                const allEntries = await this.entries.where({ seriesId: after.seriesId }).toArray();
                const summarySeries = series ? { ...series } : null;
                if (summarySeries) {
                    summarySeries.summaryDisplay = calculateSeriesSummary(summarySeries, allEntries, format.duration);
                }
                return { entry: after, series: summarySeries };
            }

            return id;
        });
    }

    async deleteEntry(id) {
        return await this.transaction('rw', this.series, this.entries, this.transactions, async () => {
            const before = await this.entries.get(id);
            if (!before) return;
            const series = await this.series.get(before.seriesId);
            await this.entries.delete(id);

            await this._recordTransaction({
                kind: 'entry.delete',
                label: `Delete entry: ${series?.name || `Series #${before.seriesId}`}`,
                seriesId: before.seriesId,
                changes: [{ table: 'entries', key: id, op: 'delete', before, after: null }],
            });
        });
    }

    // --- Group Methods ---
    async saveGroup(groupData, { record = true, label } = {}) {
        return await this.transaction('rw', this.groups, this.series, this.transactions, async () => {
            const hasId = groupData.id != null;
            const before = hasId ? await this.groups.get(groupData.id) : null;
            const data = clone(groupData);
            if (!hasId) delete data.id;

            const id = await this.groups.put(data);
            const after = { ...data, id };
            const changes = [{ table: 'groups', key: id, op: before ? 'update' : 'create', before, after }];

            if (before?.name && before.name !== after.name) {
                const targets = await this.series.where({ group: before.name }).toArray();
                for (const s of targets) {
                    const nextSeries = { ...s, group: after.name };
                    await this.series.put(nextSeries);
                    changes.push({ table: 'series', key: s.id, op: 'update', before: s, after: nextSeries });
                }
            }

            if (record) {
                await this._recordTransaction({
                    kind: before ? 'group.update' : 'group.create',
                    label: label || (before ? `Edit group: ${after.name}` : `New group: ${after.name}`),
                    changes,
                });
            }

            return after;
        });
    }

    async deleteGroup(id) {
        return await this.transaction('rw', this.groups, this.series, this.transactions, async () => {
            const group = await this.groups.get(id);
            await this.groups.delete(id);

            const changes = [];
            if (group) {
                changes.push({ table: 'groups', key: id, op: 'delete', before: group, after: null });
                const targets = await this.series.where({ group: group.name }).toArray();
                for (const s of targets) {
                    const nextSeries = { ...s, group: '' };
                    await this.series.put(nextSeries);
                    changes.push({ table: 'series', key: s.id, op: 'update', before: s, after: nextSeries });
                }

                await this._recordTransaction({
                    kind: 'group.delete',
                    label: `Delete group: ${group.name}`,
                    changes,
                });
            }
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

    async _stopRunningChronoInTx(chrono, changes) {
        const current = await this.series.get(chrono.id);
        if (!current || !this.isRunning(current)) return null;
        const elapsed = elapsedSeconds(current);
        const beforeSeries = clone(current);
        current.startTime = null;
        await this.series.put(current);
        changes.push({ table: 'series', key: current.id, op: 'update', before: beforeSeries, after: clone(current) });

        const entry = {
            timestamp: format.dateTime(new Date()),
            value: elapsed,
            notes: '',
            seriesId: current.id
        };
        const entryId = await this.entries.add(entry);
        const savedEntry = { ...entry, id: entryId };
        changes.push({ table: 'entries', key: entryId, op: 'create', before: null, after: savedEntry });
        return entryId;
    }

    async stopRunningChrono(chrono) {
        return await this.transaction('rw', this.series, this.entries, this.transactions, async () => {
            const changes = [];
            const entryId = await this._stopRunningChronoInTx(chrono, changes);
            if (changes.length) {
                await this._recordTransaction({
                    kind: 'chrono.stop',
                    label: `Stop timer: ${chrono.name}`,
                    seriesId: chrono.id,
                    changes,
                });
            }
            return entryId;
        });
    }

    async toggle(chrono) {
        if (!this.isChrono(chrono)) { throw new Error('Series is not a chronometer'); }
        return await this.transaction('rw', this.series, this.entries, this.transactions, async () => {
            const current = await this.series.get(chrono.id);
            if (!current) return;

            const changes = [];
            if (this.isRunning(current)) {
                const entryId = await this._stopRunningChronoInTx(current, changes);
                await this._recordTransaction({
                    kind: 'chrono.stop',
                    label: `Stop timer: ${current.name}`,
                    seriesId: current.id,
                    changes,
                });
                return entryId;
            }

            if (this.isExclusiveChrono(current)) {
                const all = await this.series.toArray();
                for (const s of all) {
                    if (s.id !== current.id && this.isExclusiveChrono(s) && this.isRunning(s)) {
                        await this._stopRunningChronoInTx(s, changes);
                    }
                }
            }

            const beforeSeries = clone(current);
            current.startTime = new Date().toISOString();
            const res = await this.series.put(current);
            changes.push({ table: 'series', key: current.id, op: 'update', before: beforeSeries, after: clone(current) });

            await this._recordTransaction({
                kind: 'chrono.start',
                label: `Start timer: ${current.name}`,
                seriesId: current.id,
                changes,
            });
            return res;
        });
    }

    async quickCurrentTime(series) {
        const now = new Date();
        const secondsSinceMidnight = (now.getHours() * 3600) + (now.getMinutes() * 60) + now.getSeconds();

        await this.saveEntry(
            {
                timestamp: format.dateTime(now),
                value: secondsSinceMidnight,
                notes: '',
                seriesId: series.id
            },
            false,
            { label: `Stamp time: ${series.name}` }
        );
    }

    async quickIncrement(series) {
        const todayStr = format.day(new Date());
        return await this.transaction('rw', this.series, this.entries, this.transactions, async () => {
            const entries = await this.entries.where({ seriesId: series.id }).toArray();
            const todayEntry = entries.find(x => x.timestamp.startsWith(todayStr));

            if (todayEntry) {
                const before = clone(todayEntry);
                const after = { ...todayEntry, value: (todayEntry.value || 0) + 1 };
                await this.entries.put(after);
                await this._recordTransaction({
                    kind: 'entry.increment',
                    label: `+1 ${series.name}`,
                    seriesId: series.id,
                    changes: [{ table: 'entries', key: after.id, op: 'update', before, after, delta: { value: 1 } }],
                });
            } else {
                const entry = {
                    timestamp: format.dateTime(new Date()),
                    value: 1,
                    notes: '',
                    seriesId: series.id
                };
                const id = await this.entries.add(entry);
                const after = { ...entry, id };
                await this._recordTransaction({
                    kind: 'entry.increment',
                    label: `+1 ${series.name}`,
                    seriesId: series.id,
                    changes: [{ table: 'entries', key: id, op: 'create', before: null, after, delta: { value: 1 } }],
                });
            }
        });
    }

    async quickAction(series) {
        const action = series.config?.quickAddAction;
        if (action === 'increment'  ) { await this.quickIncrement(series); }
        if (action === 'chronometer' || action === 'exclusiveChronometer') { await this.toggle(series); }
        if (action === 'currentTime') { await this.quickCurrentTime(series); }
    }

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

    async importJSON(importData) {
        try {
            if (!importData.data || !importData.data.series) throw new Error('Invalid JSON format');
            const { series, groups, entries } = importData.data;

            return await this.transaction('rw', this.series, this.groups, this.entries, this.transactions, async () => {
                const changes = [];
                let seriesCount = 0;
                let entryCount = 0;

                for (const group of groups || []) {
                    const copy = clone(group);
                    delete copy.id;
                    const id = await this.groups.add(copy);
                    changes.push({ table: 'groups', key: id, op: 'create', before: null, after: { ...copy, id } });
                }

                for (const s of series || []) {
                    const oldId = s.id;
                    const copy = clone(s);
                    delete copy.id;
                    copy.config = copy.config || { stat: 'mean', period: 'all', quickAddAction: 'manual' };
                    const newSeriesId = await this.series.add(copy);
                    seriesCount++;
                    changes.push({ table: 'series', key: newSeriesId, op: 'create', before: null, after: { ...copy, id: newSeriesId } });

                    const seriesEntries = (entries || []).filter(e => e.seriesId === oldId);
                    for (const entry of seriesEntries) {
                        const eCopy = clone(entry);
                        delete eCopy.id;
                        eCopy.seriesId = newSeriesId;
                        if (eCopy.timestamp) eCopy.timestamp = format.dateTime(parseISO(eCopy.timestamp));
                        const entryId = await this.entries.add(eCopy);
                        entryCount++;
                        changes.push({ table: 'entries', key: entryId, op: 'create', before: null, after: { ...eCopy, id: entryId } });
                    }
                }

                await this._recordTransaction({
                    kind: 'import',
                    label: `Import JSON (${seriesCount} series, ${entryCount} entries)`,
                    changes,
                });
                return true;
            });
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

                        const parsedSeries = [];
                        let inParameters = false, currentSeriesName = null, currentSeriesTags = "";
                        let currentSeriesType = 'number', currentEntries = [];
                        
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
                                if (currentSeriesName) {
                                    parsedSeries.push({ name: currentSeriesName, group: currentSeriesTags, type: currentSeriesType, entries: currentEntries });
                                }
                                currentSeriesName = firstCell;
                                currentSeriesTags = "";
                                currentSeriesType = 'number';
                                currentEntries = [];
                            }
                        }
                        if (currentSeriesName) {
                            parsedSeries.push({ name: currentSeriesName, group: currentSeriesTags, type: currentSeriesType, entries: currentEntries });
                        }

                        await this.transaction('rw', this.series, this.groups, this.entries, this.transactions, async () => {
                            const changes = [];
                            let entryCount = 0;

                            for (const group of groups) {
                                const id = await this.groups.add(group);
                                changes.push({ table: 'groups', key: id, op: 'create', before: null, after: { ...group, id } });
                            }

                            for (const s of parsedSeries) {
                                const seriesObj = {
                                    name: s.name,
                                    group: s.group || '',
                                    type: s.type,
                                    config: { stat: 'mean', period: 'all', quickAddAction: 'manual' }
                                };
                                const seriesId = await this.series.add(seriesObj);
                                changes.push({ table: 'series', key: seriesId, op: 'create', before: null, after: { ...seriesObj, id: seriesId } });
                                for (const entry of s.entries) {
                                    const entryObj = { ...entry, seriesId };
                                    const entryId = await this.entries.add(entryObj);
                                    entryCount++;
                                    changes.push({ table: 'entries', key: entryId, op: 'create', before: null, after: { ...entryObj, id: entryId } });
                                }
                            }

                            await this._recordTransaction({
                                kind: 'import',
                                label: `Import CSV (${parsedSeries.length} series, ${entryCount} entries)`,
                                changes,
                            });
                        });
                        resolve();
                    } catch (err) { reject(err); }
                },
                error: (err) => reject(err)
            });
        });
    }
    
    async saveImportedSeries(name, group, type, entries) {
        const seriesId = await this.saveSeries({
            name, group: group || '', type,
            config: { stat: 'mean', period: 'all', quickAddAction: 'manual' }
        }, { record: false });
        for (const entry of entries) await this.saveEntry({ ...entry, seriesId }, false, { record: false });
    }

    async updateSeriesConfig(seriesId, config) {
        const series = await this.series.get(seriesId);
        if (series) {
            series.config = { ...series.config, ...config };
            await this.saveSeries(series);
        }
    }
    
    async updateSeriesGroup(seriesId, groupName) {
        const series = await this.series.get(seriesId);
        if (series) {
            series.group = groupName;
            await this.saveSeries(series);
        }
    }

    async updateSeriesGroupNames(oldName, newName) {
        const targets = await this.series.where({ group: oldName }).toArray();
        for (const series of targets) {
            series.group = newName;
            await this.saveSeries(series);
        }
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

// Create and export a singleton instance
const dbInstance = new ChronosDB();
export default dbInstance;