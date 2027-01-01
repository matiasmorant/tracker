import { format } from './utils.js';
import { calculateSeriesSummary } from './analytics.js';
import db from './db.js';
import Dashboard from './dashboard.js';

let transactionsPruned = false;

export const State = {
    view: 'list',
    series: [],
    currentSeries: null,
    currentSeriesEntries: [],
    theme: localStorage.getItem('theme') || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
    toast: { show: false, message: '' },
};

export const Actions = {
    showToast(msg) {
        State.toast.message = msg;
        State.toast.show = true;
        m.redraw();
        setTimeout(() => {
            State.toast.show = false;
            m.redraw();
        }, 3000);
    },
    async loadSeries() {
        if (!transactionsPruned) {
            transactionsPruned = true;
            db.pruneTransactions().catch(err => console.error('Transaction prune failed:', err));
        }
        State.series = await db.series.toArray();
        if (State.currentSeries) {
            const refreshed = State.series.find(s => s.id === State.currentSeries.id);
            State.currentSeries = refreshed || null;
        }
        await Dashboard.loadData();
        m.redraw();
    },
    async loadEntries(id) {
        const entries = await db.entries.where({seriesId: id}).toArray();
        State.currentSeriesEntries = entries.sort((a,b) => new Date(a.timestamp) - new Date(b.timestamp));
        Actions.recalculateSummaryDisplay();
        m.redraw();
    },
    recalculateSummaryDisplay() {
        if (!State.currentSeries || !State.currentSeriesEntries.length || !State.currentSeries.config) return;
        const config = State.currentSeries.config;
        State.currentSeries.summaryDisplay = (config.summaries && Array.isArray(config.summaries)) 
            ? config.summaries.map(s => calculateSeriesSummary(State.currentSeries, State.currentSeriesEntries, format.duration, s)).filter(s => s && s.trim() !== '')
            : calculateSeriesSummary(State.currentSeries, State.currentSeriesEntries, format.duration);
    },
    async openSeriesDetail(s) {
        State.currentSeries = s;
        State.view = 'detail';
        await Actions.loadEntries(s.id);
        setTimeout(() => {
            const header = document.querySelector('detail-header');
            if (header) header.setCurrentSeries(s);
        }, 0);
        m.redraw();
    },
    openRecentChanges() {
        State.view = 'recent-changes';
        m.redraw();
    },
    async refreshAfterTransactionChange() {
        await Actions.loadSeries();
        if (State.currentSeries) {
            await Actions.loadEntries(State.currentSeries.id);
        }
        m.redraw();
    },
    async updateEntry(entry) {
        await db.saveEntry(entry);
        await Actions.loadEntries(State.currentSeries.id);
        await Actions.loadSeries();
    },
    async deleteEntry(id) {
        if (confirm('Delete entry?')) {
            await db.deleteEntry(id);
            await Actions.loadEntries(State.currentSeries.id);
            await Actions.loadSeries();
        }
    },
    async exportData() {
        try {
            const obj = await db.exportJSON();
            const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `chronos_export_${new Date().toISOString().split('T')[0]}.json`;
            a.click();
            Actions.showToast('JSON Exported');
        } catch (err) { Actions.showToast('Export failed'); }
    },
    async exportCSV() {
        try {
            const csv = await db.exportCSV();
            const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
            const link = document.createElement("a");
            link.href = URL.createObjectURL(blob);
            link.setAttribute("download", `chronos_export_${new Date().toISOString().split('T')[0]}.csv`);
            link.click();
            Actions.showToast('CSV Exported');
        } catch (err) { Actions.showToast('CSV Export failed'); }
    },
    updateTheme(newTheme) {
        State.theme = newTheme;
        localStorage.setItem('theme', newTheme);
        const doc = document.documentElement;
        if (newTheme === 'dark') {
            doc.classList.add('dark', 'wa-dark');
            doc.classList.remove('wa-light');
        } else {
            doc.classList.remove('dark', 'wa-dark');
            doc.classList.add('wa-light');
        }
        document.getElementById('tabulator-theme-light').disabled = newTheme === 'dark';
        document.getElementById('tabulator-theme-dark').disabled = newTheme !== 'dark';
        m.redraw();
    }
};
