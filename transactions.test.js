import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    isMeaningfulChange,
    parseDurationInput,
    formatChangeSummary,
    getChangeDetails,
    getSummaryTokens,
    findDeleteConflicts,
    planDeleteTransaction,
    planEditTransaction,
    getEditableChange,
} from './transactions.js';

const formatDuration = s => {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return [h ? `${h}h` : '', m ? `${m}m` : '', sec || (!h && !m) ? `${sec}s` : ''].filter(Boolean).join(' ');
};

test('isMeaningfulChange ignores UI-only series config keys and summaryDisplay', () => {
    const before = { id: 1, name: 'Run', config: { quickAddAction: 'manual', activeChartView: 0, chartViews: [1] } };
    const after = { id: 1, name: 'Run', summaryDisplay: 'Avg: 5', config: { quickAddAction: 'manual', activeChartView: 1, chartViews: [2], chartSettings: { range: 'week' } } };
    assert.equal(isMeaningfulChange('series', before, after), false);

    const renamed = { ...after, name: 'Jog' };
    assert.equal(isMeaningfulChange('series', before, renamed), true);
});

test('parseDurationInput handles numbers, colon notation, and dhms units', () => {
    assert.equal(parseDurationInput('90'), 90);
    assert.equal(parseDurationInput('1h 30m 5s'), 5405);
    assert.equal(parseDurationInput('5m'), 300);
    assert.equal(parseDurationInput('01:05:10'), 3910);
    assert.equal(parseDurationInput('02:30'), 150);
    assert.equal(parseDurationInput('invalid'), null);
    assert.equal(parseDurationInput(''), null);
});

test('deleting middle +1 increment replays subsequent deltas accurately', () => {
    const tx1 = {
        id: 1, kind: 'entry.increment', label: '+1 Coffee', seriesId: 1, status: 'applied',
        changes: [{ table: 'entries', key: 10, op: 'create', before: null, after: { id: 10, seriesId: 1, value: 1, timestamp: '2027-01-01 08:00:00', notes: '' }, delta: { value: 1 } }],
    };
    const tx2 = {
        id: 2, kind: 'entry.increment', label: '+1 Coffee', seriesId: 1, status: 'applied',
        changes: [{ table: 'entries', key: 10, op: 'update', before: { id: 10, seriesId: 1, value: 1, timestamp: '2027-01-01 08:00:00', notes: '' }, after: { id: 10, seriesId: 1, value: 2, timestamp: '2027-01-01 08:00:00', notes: '' }, delta: { value: 1 } }],
    };
    const tx3 = {
        id: 3, kind: 'entry.increment', label: '+1 Coffee', seriesId: 1, status: 'applied',
        changes: [{ table: 'entries', key: 10, op: 'update', before: { id: 10, seriesId: 1, value: 2, timestamp: '2027-01-01 08:00:00', notes: '' }, after: { id: 10, seriesId: 1, value: 3, timestamp: '2027-01-01 08:00:00', notes: '' }, delta: { value: 1 } }],
    };

    const plan = planDeleteTransaction(tx2, [tx1, tx2, tx3]);
    assert.deepEqual(plan.conflicts, []);
    assert.deepEqual(plan.deleteTxIds, [2]);
    assert.equal(plan.dbWrites.length, 1);
    assert.equal(plan.dbWrites[0].value.value, 2);
    assert.equal(plan.updatedTxs[0].id, 3);
    assert.equal(plan.updatedTxs[0].changes[0].before.value, 1);
    assert.equal(plan.updatedTxs[0].changes[0].after.value, 2);
});

test('editing middle +1 delta replays later increments and preserves edited notes', () => {
    const tx1 = {
        id: 1, kind: 'entry.increment', label: '+1 Coffee', seriesId: 1, status: 'applied',
        changes: [{ table: 'entries', key: 10, op: 'create', before: null, after: { id: 10, seriesId: 1, value: 1, timestamp: '2027-01-01 08:00:00', notes: '' }, delta: { value: 1 } }],
    };
    const tx2 = {
        id: 2, kind: 'entry.increment', label: '+1 Coffee', seriesId: 1, status: 'applied',
        changes: [{ table: 'entries', key: 10, op: 'update', before: { id: 10, seriesId: 1, value: 1, timestamp: '2027-01-01 08:00:00', notes: '' }, after: { id: 10, seriesId: 1, value: 2, timestamp: '2027-01-01 08:00:00', notes: '' }, delta: { value: 1 } }],
    };
    const tx3 = {
        id: 3, kind: 'entry.increment', label: '+1 Coffee', seriesId: 1, status: 'applied',
        changes: [{ table: 'entries', key: 10, op: 'update', before: { id: 10, seriesId: 1, value: 2, timestamp: '2027-01-01 08:00:00', notes: '' }, after: { id: 10, seriesId: 1, value: 3, timestamp: '2027-01-01 08:00:00', notes: '' }, delta: { value: 1 } }],
    };

    const notePlan = planEditTransaction(tx2, { fields: { notes: 'espresso' } }, [tx1, tx2, tx3]);
    assert.equal(notePlan.dbWrites[0].value.notes, 'espresso');

    const updatedTx2 = notePlan.updatedTxs.find(t => t.id === 2);
    const updatedTx3 = notePlan.updatedTxs.find(t => t.id === 3);

    const deltaPlan = planEditTransaction(updatedTx2, { delta: { value: 3 } }, [tx1, updatedTx2, updatedTx3]);
    assert.equal(deltaPlan.dbWrites[0].value.value, 5);
    assert.equal(deltaPlan.dbWrites[0].value.notes, 'espresso');
    assert.equal(deltaPlan.updatedTxs.find(t => t.id === 2).label, '+3 Coffee');
    assert.equal(deltaPlan.updatedTxs.find(t => t.id === 3).changes[0].after.value, 5);
});

test('editing create value preserves subsequent field-only update', () => {
    const tx1 = {
        id: 1, kind: 'entry.create', label: 'Add entry: Run', seriesId: 2, status: 'applied',
        changes: [{ table: 'entries', key: 20, op: 'create', before: null, after: { id: 20, seriesId: 2, value: 10, timestamp: '2027-01-01 09:00:00', notes: '' } }],
    };
    const tx2 = {
        id: 2, kind: 'entry.update', label: 'Edit entry: Run', seriesId: 2, status: 'applied',
        changes: [{ table: 'entries', key: 20, op: 'update', before: { id: 20, seriesId: 2, value: 10, timestamp: '2027-01-01 09:00:00', notes: '' }, after: { id: 20, seriesId: 2, value: 10, timestamp: '2027-01-01 09:00:00', notes: 'park' } }],
    };

    const plan = planEditTransaction(tx1, { fields: { value: 15 } }, [tx1, tx2]);
    assert.deepEqual(plan.dbWrites[0].value, { id: 20, seriesId: 2, value: 15, timestamp: '2027-01-01 09:00:00', notes: 'park' });
});

test('deleting create detects dependent updates and cascades when requested', () => {
    const tx1 = {
        id: 1, kind: 'entry.create', label: 'Add', seriesId: 1, status: 'applied',
        changes: [{ table: 'entries', key: 10, op: 'create', before: null, after: { id: 10, seriesId: 1, value: 5 } }],
    };
    const tx2 = {
        id: 2, kind: 'entry.update', label: 'Edit', seriesId: 1, status: 'applied',
        changes: [{ table: 'entries', key: 10, op: 'update', before: { id: 10, seriesId: 1, value: 5 }, after: { id: 10, seriesId: 1, value: 8 } }],
    };

    assert.deepEqual(findDeleteConflicts(tx1, [tx1, tx2]), [2]);
    const blocked = planDeleteTransaction(tx1, [tx1, tx2]);
    assert.deepEqual(blocked.conflicts, [2]);
    assert.deepEqual(blocked.deleteTxIds, []);

    const cascaded = planDeleteTransaction(tx1, [tx1, tx2], { cascadeConflicts: true });
    assert.deepEqual(cascaded.deleteTxIds.sort(), [1, 2]);
    assert.equal(cascaded.dbWrites[0].value, null);
});

test('deleting a delete transaction restores the deleted record', () => {
    const tx1 = {
        id: 1, kind: 'entry.delete', label: 'Delete entry: Run', seriesId: 1, status: 'applied',
        changes: [{ table: 'entries', key: 10, op: 'delete', before: { id: 10, seriesId: 1, value: 42 }, after: null }],
    };

    const plan = planDeleteTransaction(tx1, [tx1]);
    assert.deepEqual(plan.deleteTxIds, [1]);
    assert.deepEqual(plan.dbWrites, [{ table: 'entries', key: 10, value: { id: 10, seriesId: 1, value: 42 } }]);
});

test('editing undone transaction does not touch live DB state', () => {
    const tx = {
        id: 1, kind: 'entry.create', label: 'Add', seriesId: 1, status: 'undone',
        changes: [{ table: 'entries', key: 10, op: 'create', before: null, after: { id: 10, seriesId: 1, value: 5 } }],
    };

    const plan = planEditTransaction(tx, { fields: { value: 9 } }, [tx]);
    assert.deepEqual(plan.dbWrites, []);
    assert.equal(plan.updatedTxs[0].changes[0].after.value, 9);
});

test('getEditableChange excludes delete and import transactions', () => {
    assert.equal(getEditableChange({ kind: 'import', changes: [{ table: 'entries', op: 'create' }] }), null);
    assert.equal(getEditableChange({ kind: 'entry.delete', changes: [{ table: 'entries', op: 'delete' }] }), null);
    assert.equal(getEditableChange({ kind: 'series.delete', changes: [{ table: 'series', op: 'delete' }] }), null);
});

test('formatChangeSummary produces concise labels for time and increment ops', () => {
    const inc = {
        kind: 'entry.increment',
        changes: [{ table: 'entries', op: 'update', before: { value: 2 }, after: { value: 3 }, delta: { value: 1 } }],
    };
    assert.equal(formatChangeSummary(inc), '+1 (2 → 3)');

    const timeUpdate = {
        kind: 'entry.update',
        seriesId: 5,
        changes: [{ table: 'entries', op: 'update', before: { seriesId: 5, value: 60 }, after: { seriesId: 5, value: 3660 } }],
    };
    assert.equal(formatChangeSummary(timeUpdate, { formatDuration, seriesTypes: { 5: 'time' } }), 'value: 1m → 1h 1m');
});

test('editing group.update name keeps cascaded series updates in sync', () => {
    const tx = {
        id: 1, kind: 'group.update', label: 'Edit group: Health', status: 'applied',
        changes: [
            { table: 'groups', key: 1, op: 'update', before: { id: 1, name: 'Fit' }, after: { id: 1, name: 'Health' } },
            { table: 'series', key: 2, op: 'update', before: { id: 2, name: 'Run', group: 'Fit' }, after: { id: 2, name: 'Run', group: 'Health' } },
        ],
    };

    const plan = planEditTransaction(tx, { fields: { name: 'Wellness' } }, [tx]);
    const updated = plan.updatedTxs[0];
    assert.equal(updated.changes[0].after.name, 'Wellness');
    assert.equal(updated.changes[1].after.group, 'Wellness');
});

test('formatChangeSummary and getChangeDetails expand nested series config changes', () => {
    const tx = {
        id: 42,
        kind: 'series.update',
        label: 'Edit series: MySeries',
        seriesId: 1,
        status: 'applied',
        changes: [{
            table: 'series',
            key: 1,
            op: 'update',
            before: {
                id: 1,
                name: 'MySeries',
                config: {
                    quickAddAction: 'manual',
                    summaries: [{ period: 'all', operation: 'mean' }],
                    activeChartView: 0,
                },
            },
            after: {
                id: 1,
                name: 'MySeries',
                config: {
                    quickAddAction: 'increment',
                    summaries: [
                        { period: 'month', operation: 'sum' },
                        { period: 'custom', customDays: 14, operation: 'dayMean' },
                    ],
                    activeChartView: 2,
                },
            },
        }],
    };

    const summary = formatChangeSummary(tx);
    assert.equal(
        summary,
        'quickAddAction: manual → increment, summary #1: mean (all) → sum (month), summary #2: — → dayMean (14d)'
    );

    const details = getChangeDetails(tx);
    assert.equal(details.length, 1);
    assert.equal(details[0].title, 'Series "MySeries"');
    assert.equal(details[0].fields.length, 3);
    assert.deepEqual(details[0].fields[0], {
        field: 'config.quickAddAction',
        label: 'quickAddAction',
        before: 'manual',
        after: 'increment',
    });
    assert.deepEqual(details[0].fields[2], {
        field: 'config.summaries[1]',
        label: 'summary #2',
        before: '—',
        after: 'dayMean (14d)',
    });
});

test('getSummaryTokens exposes only changed fields and plans nested config edits safely', () => {
    const tx1 = {
        id: 1,
        kind: 'series.update',
        label: 'Edit series: MySeries',
        seriesId: 1,
        status: 'applied',
        changes: [{
            table: 'series',
            key: 1,
            op: 'update',
            before: { id: 1, name: 'MySeries', type: 'number', config: { quickAddAction: 'manual', summaries: [{ period: 'all', operation: 'mean' }] } },
            after: { id: 1, name: 'MySeries', type: 'number', config: { quickAddAction: 'increment', summaries: [{ period: 'all', operation: 'mean' }] } },
        }],
    };
    const tx2 = {
        id: 2,
        kind: 'series.update',
        label: 'Edit series: MySeries',
        seriesId: 1,
        status: 'applied',
        changes: [{
            table: 'series',
            key: 1,
            op: 'update',
            before: { id: 1, name: 'MySeries', type: 'number', config: { quickAddAction: 'increment', summaries: [{ period: 'all', operation: 'mean' }] } },
            after: { id: 1, name: 'MySeries', type: 'number', config: { quickAddAction: 'increment', summaries: [{ period: 'month', operation: 'sum' }] } },
        }],
    };

    const tokens = getSummaryTokens(tx1, { seriesTypes: { 1: 'number' } });
    assert.equal(tokens.length, 1);
    assert.equal(tokens[0].field, 'config.quickAddAction');
    assert.equal(tokens[0].kind, 'select');
    assert.equal(tokens[0].editable, true);
    assert.equal(tokens[0].rawValue, 'increment');

    const plan = planEditTransaction(tx1, { fields: { 'config.quickAddAction': 'manual' } }, [tx1, tx2]);
    assert.equal(plan.dbWrites[0].value.config.quickAddAction, 'manual');
    assert.deepEqual(plan.dbWrites[0].value.config.summaries, [{ period: 'month', operation: 'sum' }]);
    assert.equal(plan.updatedTxs.find(t => t.id === 2).changes[0].after.config.quickAddAction, 'manual');

    const sumTokens = getSummaryTokens(tx2, { seriesTypes: { 1: 'number' } });
    assert.equal(sumTokens.length, 1);
    assert.equal(sumTokens[0].field, 'config.summaries[0]');
    assert.equal(sumTokens[0].kind, 'summary');
});

test('getSummaryTokens keeps delete and import transactions read-only', () => {
    const delTx = {
        id: 3, kind: 'entry.delete', label: 'Delete', seriesId: 1, status: 'applied',
        changes: [{ table: 'entries', key: 10, op: 'delete', before: { id: 10, seriesId: 1, value: 5, timestamp: '2027-01-01 10:00:00' }, after: null }],
    };
    const tokens = getSummaryTokens(delTx);
    assert.equal(tokens.length, 1);
    assert.equal(tokens[0].editable, false);
});
