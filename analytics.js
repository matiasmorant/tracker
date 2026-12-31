import { subDays,subMonths,subYears,startOfDay,startOfWeek,startOfMonth,startOfQuarter,startOfYear,parseISO,differenceInCalendarDays,addDays,addWeeks,addMonths,addQuarters,addYears } from 'date-fns';
import { format } from './utils.js';

const HISTORY_PERIODS = 8;

export const PERIOD_DAYS = { day: 1, week: 7, month: 30.4375, quarter: 91.3125, year: 365.25 };

const PERIOD_BOUNDS = {
    day    : { start: startOfDay,                               add: addDays },
    today  : { start: startOfDay,                               add: addDays },
    week   : { start: d => startOfWeek(d, { weekStartsOn: 0 }), add: addWeeks },
    month  : { start: startOfMonth,                             add: addMonths },
    quarter: { start: startOfQuarter,                           add: addQuarters },
    year   : { start: startOfYear,                              add: addYears },
};

function periodKey(period, date) {
    return PERIOD_BOUNDS[period]?.start(date) ?? null;
}

export function periodBounds(period, date) {
    const def = PERIOD_BOUNDS[period];
    if (!def) return null;
    const start = def.start(date);
    const end   = def.add(start, 1);
    return { start, end, days: differenceInCalendarDays(end, start) };
}

export function periodMidpoint(period, timestamp) {
    const bounds = periodBounds(period, parseISO(timestamp));
    if (!bounds) return timestamp;
    const mid = new Date((+bounds.start + +bounds.end) / 2);
    return mid.toISOString();
}

function calendarDay(value) {
    return startOfDay(value instanceof Date ? value : parseISO(value));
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

function getQuantile(sortedValues, quantile) {
    const position  = (sortedValues.length - 1) * quantile;
    const base      = Math.floor(position);
    const remainder = position - base;

    if (sortedValues[base + 1] !== undefined) {
        return sortedValues[base] + remainder * (sortedValues[base + 1] - sortedValues[base]);
    }
    return sortedValues[base];
}

function statOf(items, stat, dayCount) {
    const values = _.map(items, 'entry.value');

    switch (stat) {
        case 'mean':    return _.mean(values);
        case 'dayMean': {
            const days = dayCount ?? _(items)
                .map(e => e.entry.timestamp ? format.day(e.day) : '')
                .uniq()
                .size();
            return days > 0 ? _.sum(values) / days : 0;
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

function referencePeriods(period, targetStart, firstEntryDay, today, historyCount, groupsByTimestamp) {
    const def = PERIOD_BOUNDS[period];
    if (!def) return [];

    let start = def.start(firstEntryDay);
    if (start < firstEntryDay) start = def.add(start, 1);

    const targetKey = format.day(targetStart);
    const eligible  = [];
    for (let cur = start; def.add(cur, 1) <= today; cur = def.add(cur, 1)) {
        const key = format.day(cur);
        if (key !== targetKey) eligible.push({ cur, key });
    }

    return eligible
        .sort((a, b) => Math.abs(+a.cur - +targetStart) - Math.abs(+b.cur - +targetStart) || +a.cur - +b.cur)
        .slice(0, historyCount)
        .map(({ key }) => groupsByTimestamp.get(key) || []);
}

function estimatedStat(items, stat, { days, m, mu, historicalValues }) {
    const n     = items.length;
    const sum   = _.sum(_.map(items, 'entry.value'));
    const total = sum + m * mu;

    switch (stat) {
        case 'count':   return n + m;
        case 'sum':     return total;
        case 'dayMean': return total / days;
        case 'mean':    return total / (n + m);
        case 'median':
        case 'q1':
        case 'q3': {
            const k       = Math.round(m);
            const fillers = _.range(k).map(j => getQuantile(historicalValues, (j + 0.5) / k));
            const all     = _.sortBy([..._.map(items, 'entry.value'), ...fillers]);
            const q       = stat === 'q1' ? 0.25 : stat === 'median' ? 0.5 : 0.75;
            return getQuantile(all, q);
        }
        default:
            return statOf(items, stat, days);
    }
}

export function calculateStat(entries, stat, period = 'none', options = {}) {
    if (_.isEmpty(entries)) return 0;

    const sorted = _(entries)
        .map(entry => ({ entry, time: parseISO(entry.timestamp) }))
        .map(x => ({ ...x, day: startOfDay(x.time) }))
        .sortBy('time')
        .value();

    if (period === 'none') {
        return statOf(sorted, stat, options.dayCount);
    }

    const firstEntryDay = sorted[0].day;
    const today         = startOfDay(new Date());
    const groups        = _(sorted)
        .groupBy(({ day }) => format.day(periodKey(period, day)))
        .map((items, timestamp) => ({ timestamp, items }))
        .sortBy('timestamp')
        .value();
    const groupsByTimestamp = new Map(groups.map(g => [g.timestamp, g.items]));
    const historyCount      = options.historyPeriods ?? HISTORY_PERIODS;

    return groups.map(g => {
        const { start, end, days } = periodBounds(period, parseISO(g.timestamp));
        const lastDay   = addDays(end, -1);
        const obsStart  = start > firstEntryDay ? start : firstEntryDay;
        const maxDay    = _.max(_.map(g.items, 'day'));
        const obsEndRaw = maxDay > today ? maxDay : today;
        const obsEnd    = obsEndRaw < lastDay ? obsEndRaw : lastDay;
        const coverage  = Math.max(0, Math.min(1, (differenceInCalendarDays(obsEnd, obsStart) + 1) / days));

        const actual = statOf(g.items, stat, days);
        let value    = actual;
        let m        = 0;

        if (options.compensateEnds && coverage < 1) {
            const references = referencePeriods(
                period, start, firstEntryDay, today, historyCount, groupsByTimestamp
            );
            const refItems      = _.flatMap(references);
            const totalEntries  = refItems.length;

            if (references.length && totalEntries) {
                const N                = totalEntries / references.length;
                const mu               = _.sum(_.map(refItems, 'entry.value')) / totalEntries;
                const historicalValues = _.sortBy(_.map(refItems, 'entry.value'));
                m = Math.min(Math.max(0, N - g.items.length), N * (1 - coverage));

                if (m > 0) {
                    value = estimatedStat(g.items, stat, { days, m, mu, historicalValues });
                }
            }
        }

        const midpoint = periodMidpoint(period, g.timestamp);
        return {
            timestamp: midpoint,
            value,
            ...(m > 0 && value !== actual ? { estimated: true, actual } : {}),
        };
    });
}

export function calculateRunningMetric(entries, metric, windowSize) {
    if (!entries || entries.length === 0 || windowSize < 2 || entries.length < windowSize) {
        return [];
    }

    const midOffset = Math.floor((windowSize - 1) / 2);

    return _.slide(entries, windowSize, (windowEntries) => {
        const mid   = windowEntries[midOffset];
        const days  = _.map(windowEntries, e => calendarDay(e.timestamp));
        const dayCount = differenceInCalendarDays(_.max(days), _.min(days)) + 1;
        const value = calculateStat(windowEntries, metric, 'none', { dayCount });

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
        case 'custom'  : cutoffDate = startOfDay(subDays(now, Math.max(0, Number(customDays) - 1))); break;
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

    if (summaryConfig) {
        return calculateSingleSummary(series, entries, formatDuration, summaryConfig);
    }

    if (series.config) {
        return calculateLegacySummary(series, entries, formatDuration);
    }

    return null;
}

function summaryDayCount(entries, period, customDays = 30) {
    const today         = startOfDay(new Date());
    const firstEntryDay = _.min(_.map(entries, e => calendarDay(e.timestamp)));
    let start = firstEntryDay;

    if (period === 'custom') {
        const customStart = startOfDay(subDays(today, Math.max(0, Number(customDays) - 1)));
        if (customStart > start) start = customStart;
    } else if (period && period !== 'all') {
        const periodStart = periodBounds(period, today)?.start;
        if (periodStart && periodStart > start) start = periodStart;
    }

    return Math.max(1, differenceInCalendarDays(today, start) + 1);
}

function formatStatValue(statValue, series, formatDuration) {
    if (series.type === 'time') {
        return formatDuration ? formatDuration(statValue) : `${statValue}s`;
    }
    return statValue.toLocaleString(undefined, {
        maximumFractionDigits: 2,
        minimumFractionDigits: 0
    });
}

function calculateSingleSummary(series, entries, formatDuration, summaryConfig) {
    const { period = 'all', operation = 'mean', customDays = 30 } = summaryConfig;
    const filteredEntries = filterEntriesByPeriod(entries, period, customDays);

    if (_.isEmpty(filteredEntries)) {
        return null;
    }

    const dayCount  = summaryDayCount(entries, period, customDays);
    const statValue = calculateStat(filteredEntries, operation, 'none', { dayCount });

    const operationLabel = STAT_LABELS[operation] || operation;
    return `${operationLabel}: ${formatStatValue(statValue, series, formatDuration)}`;
}

function calculateLegacySummary(series, entries, formatDuration) {
    const config = series.config;
    if (!config) return null;

    const filteredEntries = filterEntriesByPeriod(entries, config.period ?? 'all');

    if (_.isEmpty(filteredEntries)) {
        return null;
    }

    const dayCount  = summaryDayCount(entries, config.period ?? 'all');
    const statValue = calculateStat(filteredEntries, config.stat, 'none', { dayCount });
    const label     = STAT_LABELS[config.stat] || 'Value';
    return `${label}: ${formatStatValue(statValue, series, formatDuration)}`;
}

function filterEntriesByPeriod(entries, period, customDays = 30) {
    if (period === 'all' || !entries || entries.length === 0) {
        return entries;
    }

    const now = new Date();
    const cutoff = period === 'custom'
        ? startOfDay(subDays(now, Math.max(0, Number(customDays) - 1)))
        : periodKey(period, now);
    if (!cutoff) return entries;

    return entries.filter(x => parseISO(x.timestamp) >= cutoff);
}
