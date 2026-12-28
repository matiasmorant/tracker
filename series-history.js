import { TabulatorFull as Tabulator } from 'tabulator';
import { format } from './utils.js';
import DurationPickerModal from './duration-picker-modal.js';

const tableStyles = `
    #table-container.tabulator {
        border: none;
    }
    #table-container .tabulator-row .tabulator-cell:first-child {
        border-left: none !important;
    }
    #table-container .tabulator-header {
        font-size: 1em !important;
    }
    .dark #table-container .tabulator-header {
        border-color: var(--wa-color-brand-fill-loud, #4f46e5);
    }
    .dark #table-container .tabulator-header .tabulator-col.tabulator-sortable[aria-sort=ascending] .tabulator-col-content .tabulator-col-sorter,
    .dark #table-container .tabulator-header .tabulator-col.tabulator-sortable[aria-sort=descending] .tabulator-col-content .tabulator-col-sorter {
        color: var(--wa-color-brand-fill-loud, #4f46e5);
    }
    .dark #table-container .tabulator-header .tabulator-col.tabulator-sortable[aria-sort=ascending] .tabulator-col-content .tabulator-col-sorter .tabulator-arrow {
        border-bottom-color: var(--wa-color-brand-fill-loud, #4f46e5);
    }
    .dark #table-container .tabulator-header .tabulator-col.tabulator-sortable[aria-sort=descending] .tabulator-col-content .tabulator-col-sorter .tabulator-arrow {
        border-top-color: var(--wa-color-brand-fill-loud, #4f46e5);
    }
    .dark #table-container .tabulator-tableholder .tabulator-placeholder span {
        color: var(--wa-color-brand-fill-loud, #4f46e5);
    }
    .dark #table-container .tabulator-row .tabulator-cell.tabulator-editing {
        border-color: var(--wa-color-brand-fill-loud, #4f46e5);
    }
    .dark #table-container .tabulator-header .tabulator-col input:focus,
    .dark #table-container .tabulator-header .tabulator-col select:focus {
        border-color: var(--wa-color-brand-fill-loud, #4f46e5);
    }
`;

function buildColumns(isTime, { onEntryUpdated, onDeleteEntryClick }) {
    return [
        {
            title: 'Date', field: 'timestamp', sorter: 'string',
            hozAlign: 'left', width: 180, resizable: false, editor: 'input'
        },
        {
            title: 'Value', field: 'value', hozAlign: 'right',
            width: 100, resizable: false,
            editor: isTime ? false : 'number',
            formatter: cell => isTime ? format.duration(cell.getValue()) : cell.getValue(),
            cellClick: (e, cell) => {
                if (isTime) {
                    e.stopPropagation();
                    DurationPickerModal.open({
                        duration: cell.getValue(),
                        onAccept: (value) => {
                            onEntryUpdated?.({ entry: { ...cell.getData(), value } });
                        },
                    });
                }
            }
        },
        {
            title: 'Notes', field: 'notes', editor: 'textarea',
            resizable: false,
            formatter: cell => cell.getValue() || '-'
        },
        {
            title: '', field: 'id', headerSort: false,
            hozAlign: 'right', width: 20, resizable: false,
            formatter: () => m.dom([button, '.plain.danger.small'], m(icon`trash`)),
            cellClick: (e, cell) => {
                const entry = cell.getData();
                onDeleteEntryClick?.(entry);
            }
        }
    ];
}

function initTable({attrs, state, dom}) {
    const { series, entries = [], onEntryUpdated } = attrs;
    if (!series) return;

    const isTime = series.type === 'time';
    state.seriesId = series.id;
    state.tableReady = false;

    state.table = new Tabulator(dom.querySelector('#table-container'), {
        data: [...entries].reverse(),
        layout: 'fitColumns',
        responsiveLayout: false,
        resizableColumns: false,
        resizableColumnFit: false,
        placeholder: 'No historical data available.',
        columns: buildColumns(isTime, attrs),
        rowHeight: 43,
    });

    state.table.on('tableBuilt', () => {
        state.tableReady = true;
    });

    state.table.on('cellEdited', cell => {
        onEntryUpdated?.({ entry: cell.getData() });
    });
}

const SeriesHistory = {
    oncreate(vnode) { initTable(vnode); },

    onupdate(vnode) {
        if (!vnode.state.table) return;
        const { series, entries = [] } = vnode.attrs;

        if (series?.id !== vnode.state.seriesId) {
            vnode.state.table.destroy();
            initTable(vnode);
        } else if (vnode.state.tableReady) {
            vnode.state.table.replaceData([...entries].reverse());
        }
    },

    onremove({state}) { state.table?.destroy(); },

    view({ attrs: { series, onAddEntryClick } }) {
        if (!series) return null;

        return m(panel, {
            title: 'Data History',
            actions: [
                m([button, '.brand.small'], { onclick: () => onAddEntryClick?.({ series }) },
                    [ m(icon`plus`), 'Add Entry']
                )
            ],
        }, [
            m('style', tableStyles),
            m('#table-container.card')
        ]);
    }
};

export default SeriesHistory;
