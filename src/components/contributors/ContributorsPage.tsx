import React, { useState } from 'react';
import { ArrowUpRight, Check, Move, RotateCcw, Sparkles, Star, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getProjectContributors } from '../../utils/projectContributors';
import { openOutsideLink } from '../../utils/system/outsideLink';
import { makeContributorOrder } from './contributorPuzzle';
import ContributorWall from './ContributorWall';
import './contributors.css';

// Each copy on the repeating wall shares the same person and the same lit state.
const people = getProjectContributors();
const nameAt = (index: number) => people[index].name;

const Portrait = ({ index }: { index: number }) => {
    const { name, avatar } = people[index];
    const hue = Math.round(index * 137.5) % 360;
    return (
        <span className="contributor-portrait" style={{ background: `linear-gradient(140deg,hsl(${hue} 46% 48%),hsl(${hue + 40} 54% 20%))` }}>
            <span>{Array.from(name.trim())[0]?.toUpperCase()}</span>
            <small>{String(index + 1).padStart(2, '0')}</small>
            {avatar && <img src={avatar} referrerPolicy="no-referrer" alt="" draggable={false}
                onError={event => { event.currentTarget.hidden = true; }} />}
        </span>
    );
};

const Profile = ({ index }: { index: number }) => {
    const { t } = useTranslation();
    const { url, name } = people[index];
    return url ? (
        <button type="button" className="inline-flex max-w-full items-center gap-1 hover:underline"
            aria-label={t('help.contributorProfile', { name })} title={name} onClick={() => void openOutsideLink(url)}>
            <span className="truncate">{name}</span><ArrowUpRight size={15} className="shrink-0" />
        </button>
    ) : <span className="truncate">{name}</span>;
};

export default function ContributorsPage({ onClose }: { onClose: () => void }) {
    const { t } = useTranslation();
    const [order, setOrder] = useState(() => makeContributorOrder(people.length));
    const [found, setFound] = useState(0);
    const [picked, setPicked] = useState<number | null>(null);
    const target = order.at(found);
    const lit = new Set(order.slice(0, found));
    const miss = picked !== null && !lit.has(picked);
    const pick = (index: number) => {
        setPicked(index);
        if (index === target) setFound(found + 1);
    };
    const replay = () => {
        setOrder(makeContributorOrder(people.length));
        setFound(0);
        setPicked(null);
    };
    return (
        <main className="contributor-scene" aria-label={t('help.contributors')}>
            <div className="relative min-h-0 flex-1 overflow-hidden">
                {people.length > 0 && (
                    <ContributorWall count={people.length} onPick={pick} nameAt={nameAt} isLit={index => lit.has(index)}
                        renderTile={index => (
                            <>
                                <Portrait index={index} />
                                {lit.has(index) && <span className="contributor-lit"><Star fill="currentColor" size={18} /></span>}
                            </>
                        )} />
                )}
            </div>
            <header className="contributor-hud">
                <div className="contributor-brand">
                    <Sparkles size={25} className="text-[#bffbe0]" />
                    <div>
                        <h1 className="flex items-baseline gap-2 text-lg font-semibold">
                            <span className="uppercase tracking-[.18em]">{t('home.foliaTab')}</span>
                            <span className="text-sm font-medium">{t('help.contributors')}</span>
                        </h1>
                        <div className="mt-1 flex items-center gap-2 text-xs tabular-nums text-[#ccffe9]">
                            <Star size={12} fill="currentColor" />
                            {t('help.contributorProgress', { found, total: people.length })}
                        </div>
                    </div>
                </div>
                <button type="button" aria-label={t('ui.close')} onClick={onClose}
                    className="pointer-events-auto grid size-10 place-items-center rounded-full border border-white/25 bg-black/45 backdrop-blur-lg hover:bg-black/70"><X size={19} /></button>
            </header>
            <footer className="contributor-console">
                <div className="contributor-prompt" aria-live="polite">
                    {target !== undefined ? (
                        <>
                            <div key={target} data-testid="contributor-target" data-index={target} className="contributor-target">
                                <Portrait index={target} />
                            </div>
                            <div className="min-w-0">
                                <div className="mb-1 text-xs font-semibold tracking-wide text-[#bffbe0]">{t('help.contributorFind')}</div>
                                <div className="text-lg font-semibold leading-tight"><Profile index={target} /></div>
                            </div>
                        </>
                    ) : (
                        <>
                            <span className="flex items-center gap-2 text-sm"><Sparkles size={18} />{t('help.contributorDone')}</span>
                            <button type="button" data-testid="contributor-replay" className="flex shrink-0 items-center gap-2 text-[#bffbe0]" onClick={replay}>
                                <RotateCcw size={18} />{t('help.contributorReplay')}
                            </button>
                        </>
                    )}
                </div>
                <div className="contributor-feedback" role="status">
                    {picked === null ? (
                        <><Move size={15} className="shrink-0" />{t('help.contributorHint')}</>
                    ) : (
                        <>{miss ? <span className="shrink-0 text-amber-200">{t('help.contributorMiss')}</span> : <Check size={17} className="text-[#bffbe0]" />}
                            <Profile index={picked} /></>
                    )}
                </div>
            </footer>
        </main>
    );
}
