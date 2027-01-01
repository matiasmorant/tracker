import assert from 'node:assert/strict';
import { test } from 'node:test';
import lodash from 'lodash';

globalThis._ = lodash;

const { calculateSeriesSummary, getSummaryConfigs } = await import('./analytics.js');
const formatDuration = seconds => `${seconds}s`;
const summarize = (series, entries) => getSummaryConfigs(series)
    .map(config => calculateSeriesSummary(series, entries, formatDuration, config))
    .filter(s => s && s.trim() !== '');

const chronometerEntries = [
    { seriesId: 1, timestamp: '2026-12-29 10:00:10', value: 10 },
    { seriesId: 1, timestamp: '2026-12-29 10:00:30', value: 20 }
];

test('mean all-time chronometer summary calculates saved durations', () => {
    const series = {
        id: 1,
        type: 'time',
        config: {
            summaries: [{ period: 'all', operation: 'mean' }],
            quickAddAction: 'chronometer'
        }
    };

    assert.deepEqual(summarize(series, []), []);
    assert.deepEqual(summarize(series, chronometerEntries), ['Avg: 15s']);
});

test('an empty summaries array means zero summaries', () => {
    const series = {
        id: 1,
        type: 'time',
        config: {
            stat: 'sum',
            period: 'all',
            summaries: [],
            quickAddAction: 'chronometer'
        }
    };

    assert.deepEqual(getSummaryConfigs(series), []);
    assert.deepEqual(summarize(series, chronometerEntries), []);
});

test('a missing summaries array defaults to mean all time', () => {
    const series = {
        id: 1,
        type: 'time',
        config: { quickAddAction: 'chronometer' }
    };

    assert.deepEqual(getSummaryConfigs(series), [{ period: 'all', operation: 'mean' }]);
    assert.deepEqual(summarize(series, chronometerEntries), ['Avg: 15s']);
});

test('chronometer summary includes a zero-second result', () => {
    const series = {
        id: 1,
        type: 'time',
        config: {
            summaries: [{ period: 'all', operation: 'mean' }],
            quickAddAction: 'chronometer'
        }
    };

    assert.deepEqual(summarize(series, [{ seriesId: 1, timestamp: '2026-12-29 10:00:00', value: 0 }]), ['Avg: 0s']);
});

test('explicit summaries are used instead of the default', () => {
    const series = {
        id: 1,
        type: 'time',
        config: {
            summaries: [{ period: 'all', operation: 'sum' }],
            quickAddAction: 'chronometer'
        }
    };

    assert.deepEqual(summarize(series, chronometerEntries), ['Total: 30s']);
});

test('fallback summary configs do not mutate series config', () => {
    const series = { type: 'time', config: {} };
    const configs = getSummaryConfigs(series);

    configs[0].operation = 'sum';

    assert.deepEqual(series.config, {});
    assert.deepEqual(getSummaryConfigs(series), [{ period: 'all', operation: 'mean' }]);
});
