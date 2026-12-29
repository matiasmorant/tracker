import { getRunningTime } from './utils.js';
import db from './db.js';

const addClass = (child, injected) => {
  const existing = child.attrs.class ?? child.attrs.className ?? '';
  const { className, ...rest } = child.attrs;
  return { ...child, attrs: { ...rest, class: `${injected} ${existing}` } };
};

const Summary = ".wa-cluster.wa-gap-0.items-baseline.*:first:(text-xs font-black).*:last:(text-2xs font-bold uppercase ml-1)";

const GroupCard = () => {
    let updateInterval = null;

    const handleQuickAdd = async (series, {onaddEntryClick,onseriesUpdated} ) => {
        await db.quickAction(series);
        const action = series.config?.quickAddAction || 'manual';
        ((action === 'manual')?onaddEntryClick:onseriesUpdated)?.(series);
    };

    const startTimer = () => {
        if (updateInterval) return;
        updateInterval = setInterval(() => m.redraw(), 1000);
    };

    const stopTimer = () => {
        clearInterval(updateInterval);
        updateInterval = null;
    };

    return {
        onupdate: ({attrs}) => {
            const hasActive = attrs.seriesList?.some(s => db.isChrono(s) && db.isRunning(s));
            hasActive ? startTimer() : stopTimer();
        },
        onremove: () => stopTimer(),
        view: ({attrs}) => {
            const seriesList = attrs.seriesList || [];
            const group = attrs.group ? JSON.parse(attrs.group) : null;
            if (seriesList.length === 0) return null;
            const color = group?.color || '#64748b';
            const textTint = `oklch(from ${color} 0.5 0.06 h)`;
            const quietTint = `oklch(from ${color} 0.56 0.03 h)`;

            return m(".wa-stack.wa-gap-3xs.px-3.py-1.card.transition-all.hover:shadow-lg", {
                class: attrs.class,
                style: { borderColor: `${color}40`, backgroundColor: `${color}12` }
            }, [
                group?.name && m("h3.text-(center 2xs).font-bold.uppercase.tracking-widest.truncate", { style: { color } }, group.name),

                seriesList.map(series => {
                    const isRunning = db.isChrono(series) && db.isRunning(series);
                    
                    return m(".wa-split.wa-gap-0.cursor-pointer.transition-colors", {
                        onclick: () => attrs.onseriesClick?.(series)
                    }, [
                        m(".wa-stack.wa-gap-0.min-w-0", [ //.*:not-first:pl-1
                            m("span.font-bold.text-sm.truncate", { style: { color: textTint } }, series.name),
                            ...(isRunning 
                                ? [m(Summary+".animate-pulse", [
                                    m("span.text-red-(600 dark:400)", getRunningTime(series)),
                                    m("span.text-red-(400 dark:300)", "Running")
                                  ])]
                                : (series.summaries?.length > 0 
                                    ? series.summaries.map(s => {
                                        const [label,value] = s.split(': ');
                                        return m(Summary, [
                                            m("span.truncate", { style: { color } }, value),
                                            m("span", { style: { color: quietTint } }, label)
                                        ]);
                                    })
                                    : [m("span.text-xs.italic", { style: { color: quietTint } }, "No data")]
                                  )
                            )
                        ]),
                        // Action Button
                        m([button,'.plain.transition-colors'], {
                            class: (isRunning ? 'danger animate-pulse' : `part-base:text-[${color}] part-base:hover:bg-[${color}20]`),
                            onclick: (e) => {
                                e.stopPropagation();
                                handleQuickAdd(series, attrs);
                            }
                        }, getButtonIcon(series, isRunning))
                    ]);
                })
            ]);
        }
    };
};

const getButtonIcon = (series, isRunning) => {
    if (isRunning) return m(icon`circle-stop`);
    const action = series.config?.quickAddAction || 'manual';
    switch(action) {
        case 'increment': return m("span.text-sm.font-black", "+1");
        case 'chronometer':
        case 'exclusiveChronometer': return m(icon`play`);
        case 'currentTime': return m(icon`clock`);
        default: return m(icon`plus`);
    }
};

export default GroupCard;
