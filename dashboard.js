import { format } from './utils.js';
import { calculateSeriesSummary } from './analytics.js';
import db from './db.js';
import GroupCard from './groupcard.js';
import MultiSelect from './multiselect.js';
import { State, Actions } from './mithril-state-actions.js';
import EntryModal from './entry-modal.js';


let series = [];
let groups = [];
let groupSeriesData = new Map();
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

const getSeriesWithSummaries = async (group) => withSummaries(await db.series.where({group}).toArray());

const loadData = async () => {        
    groups = await db.groups.toArray();
    groups.sort((a, b) => a.name.localeCompare(b.name));
    
    series = await db.series.toArray();
    
    groupSeriesData.clear();
    for (const group of groups) {
        const seriesData = await getSeriesWithSummaries(group.name);
        groupSeriesData.set(group.name, seriesData);
    }
    const ungrouped = await withSummaries(series.filter(s => !s.group));
    groupSeriesData.set('', ungrouped);
    
    const savedGroups = localStorage.getItem('chronos_selectedGroups');
    if (savedGroups) {
        selectedGroups = JSON.parse(savedGroups);
    }
    m.redraw();
};

const Dashboard = () => {
    let showFilters = true;
    let updateInterval = null;

    const getFilteredSeries = () => {
        let res = series.filter(s =>
            selectedGroups.length === 0 || selectedGroups.includes(s.group || '')
        );
        return res.sort((a, b) => {
            const groupA = (a.group || '').toLowerCase();
            const groupB = (b.group || '').toLowerCase();
            if (groupA !== groupB) return groupA.localeCompare(groupB);
            return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
        });
    };

    const getFilteredGroups = () => {
        if (!series.length) {
            return [...groups].sort((a, b) => a.name.localeCompare(b.name));
        }
        
        const filteredSeries = getFilteredSeries();
        const groupNames = [...new Set(filteredSeries.map(s => s.group).filter(g => g))];
        const result = groups
            .filter(g => groupNames.includes(g.name))
            .map(group => ({
                ...group,
                seriesCount: filteredSeries.filter(s => s.group === group.name).length
            }))
            .sort((a, b) => a.name.localeCompare(b.name));

        const ungroupedSeries = filteredSeries
            .filter(s => !s.group)
            .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
        for (const s of ungroupedSeries) {
            result.push({ name: '', color: '#64748b', _id: '', _seriesId: s.id });
        }
        return result;
    };

    return {
        oninit() {
            loadData();
            updateInterval = setInterval(() => {
                const hasActive = getFilteredSeries().some(s => 
                    db.isChrono(s) && db.isRunning(s)
                );
                if (hasActive) m.redraw();
            }, 1000);
        },

        onremove() {
            if (updateInterval) clearInterval(updateInterval);
        },

        view() {
            const filteredGroups = getFilteredGroups();
            const hasUngrouped = series.some(s => !s.group);
            const groupsData = [
                ...(hasUngrouped ? [{ id: '', label: 'No group', color: '#64748b' }] : []),
                ...groups.map(g => ({ id: g.name, label: g.name, color: g.color }))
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
                (groups.length === 0 && !hasUngrouped)
                ? m(".text-(center quiet).py-8", "No groups found. Create some groups to get started!")
                : m(".masonry-2xs/3.p-4.h-full",
                    filteredGroups.length > 0
                        ? filteredGroups.map(group => {
                            const isUngrouped = !!group._seriesId;
                            const seriesList = isUngrouped
                                ? (groupSeriesData.get('') || []).filter(s => s.id === group._seriesId)
                                : (groupSeriesData.get(group.name) || []);
                            return m(GroupCard, {
                                group: JSON.stringify(group),
                                seriesList,
                                onseriesClick: Actions.openSeriesDetail,
                                onaddEntryClick: (series) => EntryModal.open({series}),
                                onseriesUpdated: Actions.loadSeries,
                                onentryCreated: Actions.loadSeries
                            });
                        })
                        : m(".column-span-full.text-(center quiet).py-8", 
                            series.length === 0 ? "No series found." : "No series match filters."
                        )
                )
            ]);
        }
    };
};

Dashboard.loadData = loadData;
export default Dashboard;