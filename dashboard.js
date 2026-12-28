import { format } from './utils.js';
import { calculateSeriesSummary } from './analytics.js';
import db from './db.js';
import GroupCard from './groupcard.js';
import MultiSelect from './multiselect.js';
import { State, Actions } from './mithril-state-actions.js';
import EntryModal from './entry-modal.js';


let series = [];
let groups = [];
let displayGroups = [];
let selectedGroups = [];

const withSummaries = async (seriesList) => {
    for (const serie of seriesList) {
        const entries = await db.entries.where({seriesId: serie.id}).toArray();
        const configs = serie.config?.summaries || [null];
        serie.summaries = configs.map(config =>
            calculateSeriesSummary(serie, entries, format.duration, config)
        ).filter(s => s && s.trim() !== '');
    }
    return seriesList;
};

const loadData = async () => {        
    groups = await db.groups.toArray();
    groups.sort((a, b) => a.name.localeCompare(b.name));
    
    series = await db.series.toArray();
    
    const realGroups = [];
    for (const group of groups) {
        const seriesList = await withSummaries(await db.series.where({group: group.name}).toArray());
        realGroups.push({ id: group.name, name: group.name, color: group.color, seriesList });
    }
    const ungrouped = await withSummaries(series.filter(s => !s.group));
    const virtualGroups = ungrouped
        .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
        .map(s => ({ id: `nogroup:${s.id}`, name: '', color: '#64748b', seriesList: [s] }));

    displayGroups = [...realGroups, ...virtualGroups];
    
    const savedGroups = localStorage.getItem('chronos_selectedGroups');
    if (savedGroups) {
        selectedGroups = JSON.parse(savedGroups);
    }
    m.redraw();
};

const Dashboard = () => {
    let showFilters = true;
    let updateInterval = null;

    const isUngrouped = g => g.id.startsWith('nogroup:');
    const matchesFilter = g => selectedGroups.length === 0 || selectedGroups.includes(isUngrouped(g) ? '' : g.id);

    const getFilteredGroups = () => displayGroups.filter(matchesFilter);

    return {
        oninit() {
            loadData();
            updateInterval = setInterval(() => {
                const hasActive = series.some(s =>
                    (selectedGroups.length === 0 || selectedGroups.includes(s.group || ''))
                    && db.isChrono(s) && db.isRunning(s)
                );
                if (hasActive) m.redraw();
            }, 1000);
        },

        onremove() {
            if (updateInterval) clearInterval(updateInterval);
        },

        view() {
            const filteredGroups = getFilteredGroups();
            const hasUngrouped = displayGroups.some(isUngrouped);
            const groupsData = [
                ...groups.map(g => ({ id: g.name, label: g.name, color: g.color })),
                ...(hasUngrouped ? [{ id: '', label: 'No group', color: '#64748b' }] : [])
            ];

            return m(".wa-stack.gap-0.h-full", [
                // Filter Header
                m(".wa-cluster.px-4.py-1.border-b", [
                    m([Label,"#filter-toggle"], {
                        class: "cursor-pointer hover:text-brand transition-colors select-none",
                        onclick: () => showFilters = !showFilters
                    }, "FILTER"),
                    
                    showFilters && m(".filters-container.animate-fade-in", [
                        m([MultiSelect, ".max-w-44"], {
                            items: groupsData,
                            selectedIds: selectedGroups,
                            multi: true,
                            onchange: (selection) => {
                                selectedGroups = selection;
                                localStorage.setItem('chronos_selectedGroups', JSON.stringify(selectedGroups));
                            }
                        })
                    ])
                ]),

                // Content Grid
                displayGroups.length === 0
                ? m(".text-(center quiet).py-8", "No series found. Create some groups or series to get started!")
                : m(".masonry-2xs/3.p-4.h-full",
                    filteredGroups.length > 0
                        ? filteredGroups.map(group =>
                            m(GroupCard, {
                                key: group.id,
                                group: JSON.stringify({ name: group.name, color: group.color }),
                                seriesList: group.seriesList,
                                onseriesClick: Actions.openSeriesDetail,
                                onaddEntryClick: (series) => EntryModal.open({series}),
                                onseriesUpdated: Actions.loadSeries,
                                onentryCreated: Actions.loadSeries
                            })
                        )
                        : m(".column-span-full.text-(center quiet).py-8", "No series match filters.")
                )
            ]);
        }
    };
};

Dashboard.loadData = loadData;
export default Dashboard;