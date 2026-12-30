import { subDays,subMonths,subYears,startOfDay,startOfWeek,startOfMonth,startOfQuarter,startOfYear,isWithinInterval,parseISO,differenceInDays,differenceInCalendarDays,addDays,addWeeks,addMonths,addQuarters,addYears } from 'date-fns';
import { format } from './utils.js';

function periodKey(period, date) {
    if (period === 'day'     ) { return startOfDay     (date); }
    if (period === 'week'    ) { return startOfWeek    (date, { weekStartsOn: 0 }); }
    if (period === 'month'   ) { return startOfMonth   (date); }
    if (period === 'quarter' ) { return startOfQuarter (date); }
    if (period === 'year'    ) { return startOfYear    (date); }
    if (period === 'today'   ) { return startOfDay     (date); }
    return null;
}

const STAT_LABELS = {
    mean    : 'Avg',
    dayMean : 'Daily Avg',
    sum     : 'Total',
    count   : 'Count',
    min     : 'Min',
    q1      : 'Q1',
    median  : 'Median',
    q3      : 'Q3',
    max     : 'Max',
    first   : 'First',
    last    : 'Last'
};

const PERIOD_BOUNDS = {
    day    : { start: startOfDay,                                  add: addDays },
    today  : { start: startOfDay,                                  add: addDays },
    week   : { start: d => startOfWeek(d, { weekStartsOn: 0 }),    add: addWeeks },
    month  : { start: startOfMonth,                                add: addMonths },
    quarter: { start: startOfQuarter,                              add: addQuarters },
    year   : { start: startOfYear,                                 add: addYears },
};

function periodBounds(period, date) {
    const def = PERIOD_BOUNDS[period];
    if (!def) return null;
    const start = def.start(date);
    return { start, end: def.add(start, 1) };
}

function getQuantile(sortedValues, quantile) {
    const position  = (sortedValues.length - 1) * quantile;
    const base      = Math.floor(position);
    const remainder = position - base;

    if (sortedValues[base + 1] !== undefined) {
        return sortedValues[base] + remainder * (sortedValues[base + 1] - sortedValues[base]);
    }
    return sortedValues[base];
}

function compensatedStat(values, stat, { coverage, expectedFullCount, historicalMean, dayFactor }) {
    if (coverage <= 0) return calculateStat(values, stat);

    const n   = values.length;
    const sum = _.sum(_.map(values, 'value'));

    switch (stat) {
        case 'sum':
            return sum / coverage;
        case 'count':
            return n / coverage;
        case 'dayMean':
            return calculateStat(values, 'dayMean') * dayFactor;
        case 'mean': {
            const missing = Math.max(0, expectedFullCount - n);
            return (sum + missing * historicalMean) / (n + missing);
        }
        case 'median':
        case 'q1':
        case 'q3': {
            const missing = Math.max(0, Math.round(expectedFullCount - n));
            const imputed = [..._.map(values, 'value'), ...Array(missing).fill(historicalMean)];
            const q = stat === 'q1' ? 0.25 : stat === 'median' ? 0.5 : 0.75;
            return getQuantile(_.sortBy(imputed), q);
        }
        default:
            return calculateStat(values, stat);
    }
}

export function calculateStat(entries, stat, period = 'none', options = {}) {
    if (_.isEmpty(entries)) return 0;
    if (period !== 'none') {
        const keyOf = e => {
            const date = parseISO(e.timestamp);
            const key  = periodKey(period, date);
            return key && format.day(key);
        };

        if (!options.compensateEnds) {
            return _(entries)
                .groupBy(keyOf)
                .map((g, timestamp) => ({
                    timestamp,
                    value: calculateStat(g, stat)
                }))
                .sortBy('timestamp')
                .value();
        }

        const sorted     = _(entries).map(entry => ({ entry, date: parseISO(entry.timestamp) })).sortBy('date').value();
        const firstDate  = sorted[0].date;
        const lastDate   = sorted[sorted.length - 1].date;
        const groups     = _(sorted)
            .groupBy(({ date }) => format.day(periodKey(period, date)))
            .map((items, timestamp) => ({ timestamp, items }))
            .sortBy('timestamp')
            .value();

        const completeGroups  = groups.length > 2 ? groups.slice(1, -1) : [];
        const completeEntries = _.flatMap(completeGroups, g => _.map(g.items, 'entry'));
        const completeSpanMs  = _.sum(completeGroups.map(g => {
            const b = periodBounds(period, parseISO(g.timestamp));
            return b ? b.end - b.start : 0;
        }));
        const historicalMean = completeEntries.length
            ? _.mean(_.map(completeEntries, 'value'))
            : _.mean(_.map(sorted, ({ entry }) => entry.value));
        const historicalDensity = completeSpanMs > 0
            ? completeEntries.length / completeSpanMs
            : 0;

        return groups.map((g, i) => {
            const values = _.map(g.items, 'entry');
            const bounds = periodBounds(period, parseISO(g.timestamp));
            const fullMs = bounds ? bounds.end - bounds.start : 0;
            const isEdge = groups.length === 1 || i === 0 || i === groups.length - 1;

            let coverage = 1;
            let obsStart = firstDate;
            let obsEnd   = lastDate;
            if (bounds && fullMs > 0 && isEdge) {
                if (i === 0 && groups.length > 1) {
                    coverage = (bounds.end - firstDate) / fullMs;
                    obsEnd   = addDays(startOfDay(bounds.end), -1);
                } else if (i === groups.length - 1 && groups.length > 1) {
                    coverage = (lastDate - bounds.start) / fullMs;
                    obsStart = bounds.start;
                } else {
                    coverage = (lastDate - firstDate) / fullMs;
                }
                coverage = Math.max(0, Math.min(1, coverage));
            }

            if (!isEdge || coverage >= 1) {
                return { timestamp: g.timestamp, value: calculateStat(values, stat) };
            }

            const expectedFullCount = historicalDensity > 0
                ? historicalDensity * fullMs
                : (coverage > 0 ? values.length / coverage : values.length);
            const totalDays = bounds ? differenceInCalendarDays(bounds.end, bounds.start) : 1;
            const coveredDays = bounds
                ? Math.max(1, Math.min(totalDays,
                    differenceInCalendarDays(startOfDay(obsEnd), startOfDay(obsStart)) + 1))
                : 1;

            return {
                timestamp: g.timestamp,
                value: compensatedStat(values, stat, {
                    coverage,
                    expectedFullCount,
                    historicalMean,
                    dayFactor: totalDays > 0 && coverage > 0
                        ? coveredDays / (totalDays * coverage)
                        : 1,
                }),
            };
        });
    }

    const values = _.map(entries, 'value');

    switch (stat) {
        case 'mean':    return _.mean(values);
        case 'dayMean': {
            const uniqueDays = _(entries)
                .map(e => e.timestamp ? format.day(parseISO(e.timestamp)) : '')
                .uniq()
                .size();
            const sum = _.sum(values);
            return uniqueDays > 0 ? sum / uniqueDays : 0;
        }
        case 'sum':     return _.sum(values);
        case 'count':   return values.length;
        case 'min':     return _.min(values);
        case 'q1':      return getQuantile(_.sortBy(values), 0.25);
        case 'median':  return getQuantile(_.sortBy(values), 0.5);
        case 'q3':      return getQuantile(_.sortBy(values), 0.75);
        case 'max':     return _.max(values);
        case 'first':   return _.first(values);
        case 'last':    return _.last(values);
    }
}

export function calculateRunningMetric(entries, metric, windowSize) {
    if (!entries || entries.length === 0 || windowSize < 2 || entries.length < windowSize) {
        return [];
    }

    const midOffset = Math.floor((windowSize - 1) / 2);

    return _.slide(entries, windowSize, (windowEntries) => {
        const mid   = windowEntries[midOffset];
        const value = calculateStat(windowEntries, metric);

        return value !== undefined && mid?.timestamp
            ? { timestamp: mid.timestamp, value }
            : null;
    }).filter(Boolean);
}

export function filterByRange(entries, range = 'all', customDays = 30) {
    if (range === 'all' || !entries || entries.length === 0) {
        return entries;
    }

    const now = new Date();
    let cutoffDate;

    switch (range) {
        case 'day'     : cutoffDate = subDays   (now, 1); break;
        case 'week'    : cutoffDate = subDays   (now, 7); break;
        case 'month'   : cutoffDate = subMonths (now, 1); break;
        case 'quarter' : cutoffDate = subMonths (now, 3); break;
        case 'year'    : cutoffDate = subYears  (now, 1); break;
        case 'custom'  : cutoffDate = subDays   (now, customDays); break;
        default: return entries;
    }

    return entries.filter(x => parseISO(x.timestamp) >= cutoffDate);
}

export function getSummaryConfigs(series) {
    const summaries = series?.config?.summaries;
    if (Array.isArray(summaries)) {
        return summaries;
    }

    return [{ period: 'all', operation: 'mean' }];
}

export function calculateSeriesSummary(series, entries, formatDuration, summaryConfig = null) {
    if (!series || !entries || entries.length === 0) {
        return null;
    }

    // Handle multiple summaries (new format)
    if (summaryConfig) {
        return calculateSingleSummary(series, entries, formatDuration, summaryConfig);
    }

    // Handle legacy single summary format
    if (series.config) {
        return calculateLegacySummary(series, entries, formatDuration);
    }

    return null;
}

function calculateSingleSummary(series, entries, formatDuration, summaryConfig) {
    const { period = 'all', operation = 'mean', customDays = 30 } = summaryConfig;
    let filteredEntries = filterEntriesByPeriod(entries, period, customDays);

    if (_.isEmpty(filteredEntries)) {
        return null;
    }

    const statValue = calculateStat(filteredEntries, operation);

    // Format based on series type
    let formattedValue;
    if (series.type === 'time') {
        formattedValue = formatDuration ? formatDuration(statValue) : `${statValue}s`;
    } else {
        formattedValue = statValue.toLocaleString(undefined, { 
            maximumFractionDigits: 2,
            minimumFractionDigits: 0
        });
    }

    const operationLabel = STAT_LABELS[operation] || operation;
    return `${operationLabel}: ${formattedValue}`;
}

function calculateLegacySummary(series, entries, formatDuration) {
    const config = series.config;
    if (!config) return null;
    
    let filteredEntries = [...entries];

    // Filter by period if not 'all'
    if (config.period !== 'all') {
        const startOfPeriod = periodKey(config.period, new Date()) ?? startOfDay(new Date());
        filteredEntries = filteredEntries.filter(e => parseISO(e.timestamp) >= startOfPeriod);
    }

    if (_.isEmpty(filteredEntries)) {
        return null;
    }

    const statValue = calculateStat(filteredEntries, config.stat);
    
    // Format based on series type
    let formattedValue;
    if (series.type === 'time') {
        formattedValue = formatDuration ? formatDuration(statValue) : `${statValue}s`;
    } else {
        formattedValue = statValue.toLocaleString(undefined, { 
            maximumFractionDigits: 2,
            minimumFractionDigits: 0
        });
    }

    const label = STAT_LABELS[config.stat] || 'Value';
    return `${label}: ${formattedValue}`;
}

function filterEntriesByPeriod(entries, period, customDays = 30) {
    if (period === 'all' || !entries || entries.length === 0) {
        return entries;
    }

    const now = new Date();
    let cutoff;

    cutoff = period === 'custom' ? subDays(now, customDays) : periodKey(period, now);
    if (!cutoff) return entries;

    return entries.filter(x => parseISO(x.timestamp) >= cutoff);
}