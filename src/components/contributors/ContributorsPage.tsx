import React, { useRef, useState } from 'react';
import { motion, useIsPresent } from 'framer-motion';
import { ArrowUpRight, Check, ChevronLeft, List, Move, RotateCcw, Sparkles, Star } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getProjectContributors } from '../../utils/projectContributors';
import { openOutsideLink } from '../../utils/system/outsideLink';
import { FIELD_CLASS } from '../modal/settings/kit/TextField';
import ConfirmDialog from '../shared/ConfirmDialog';
import Sheet from '../shared/Sheet';
import { kitTransition, useKitReducedMotion } from '../modal/settings/kit/motion';
import { makeContributorOrder } from './contributorPuzzle';
import ContributorWall from './ContributorWall';
import { useAvatarDoublePress } from './useAvatarDoublePress';
import './contributors.css';

// Each copy on the repeating wall shares the same person and the same lit state.
const people = getProjectContributors().map(person => {
    if (!person.avatar?.startsWith('https://avatars.githubusercontent.com/')) return { ...person, srcSet: undefined };
    const image = new URL(person.avatar);
    image.searchParams.set('size', '512');
    const hd = image.href;
    image.searchParams.set('size', '256');
    // Web builds omit the local asset and keep density-based downloads.
    if (person.localAvatar === undefined) return { ...person, avatar: image.href, srcSet: `${image.href} 1x, ${hd} 2x` };
    return { ...person, avatar: hd, srcSet: undefined };
});
const nameAt = (index: number) => people[index].name;

const showPortrait = (event: React.SyntheticEvent<HTMLImageElement>) => { event.currentTarget.dataset.ready = 'true'; };
const hidePortrait = (event: React.SyntheticEvent<HTMLImageElement>) => { event.currentTarget.hidden = true; };

const Portrait = ({ index }: { index: number }) => {
    const { name, avatar, localAvatar, srcSet } = people[index];
    const hue = Math.round(index * 137.5) % 360;
    return (
        <span key={index} className="contributor-portrait" style={{ background: `linear-gradient(140deg,hsl(${hue} 46% 48%),hsl(${hue + 40} 54% 20%))` }}>
            {localAvatar && <img src={localAvatar} alt="" draggable={false} onLoad={showPortrait} onError={hidePortrait} />}
            {avatar && <img src={avatar} srcSet={srcSet} decoding="async" referrerPolicy="no-referrer" alt="" draggable={false}
                onLoad={showPortrait} onError={hidePortrait} />}
            <span>{Array.from(name.trim())[0]?.toUpperCase()}</span>
            <small>{String(index + 1).padStart(2, '0')}</small>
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

const Roster = ({ lit }: { lit: Set<number> }) => {
    const { t } = useTranslation();
    const [search, setSearch] = useState('');
    const query = search.trim().toLowerCase();
    const matches = people.flatMap(({ name, login }, index) => {
        if (query && !`${name} @${login ?? ''}`.toLowerCase().includes(query)) return [];
        return (
            <li key={index} className="flex min-w-0 items-center gap-3 py-2">
                <span className="relative size-10 shrink-0 overflow-hidden"><Portrait index={index} /></span>
                <div className="flex min-w-0 flex-col items-start text-sm">
                    <Profile index={index} />
                    {login && login !== name && <span className="max-w-full truncate text-xs text-[color:var(--st-t2)]">@{login}</span>}
                </div>
                {lit.has(index) && <Star size={13} fill="currentColor" className="shrink-0 text-[#a0ffdf]" />}
            </li>
        );
    });
    return (
        <>
            <input type="search" data-autofocus aria-label={t('help.contributorSearch')} placeholder={t('help.contributorSearch')}
                value={search} onChange={event => setSearch(event.target.value)} className={`${FIELD_CLASS} w-full shrink-0 px-3`} />
            <ul className="mt-3 grid min-h-0 grid-cols-1 gap-x-5 overflow-y-auto overscroll-contain sm:grid-cols-2">
                {matches.length ? matches : <li className="col-span-full py-6 text-center text-sm">{t('home.noResults')}</li>}
            </ul>
        </>
    );
};

export default function ContributorsPage({ onClose }: { onClose: () => void }) {
    const { t } = useTranslation();
    const reduced = useKitReducedMotion();
    const isPresent = useIsPresent();
    const [order, setOrder] = useState(() => makeContributorOrder(people.length));
    const [found, setFound] = useState(0);
    const [picked, setPicked] = useState<number | null>(null);
    const [showRoster, setShowRoster] = useState(false);
    const [profile, setProfile] = useState<number | null>(null);
    const person = profile === null ? null : people[profile];
    const locate = useRef<((index: number) => void) | null>(null);
    const isDoublePress = useAvatarDoublePress();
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
        <motion.main className="contributor-scene" aria-label={t('help.contributors')} inert={!isPresent}
            initial={reduced ? false : { opacity: 0, scale: 1.035 }}
            animate={{ opacity: 1, scale: 1, transition: kitTransition('unfold', reduced) }}
            exit={{ opacity: 0, scale: 1.025, transition: kitTransition('move', reduced) }}>
            <div className="relative min-h-0 flex-1 overflow-hidden">
                {people.length > 0 && (
                    <ContributorWall count={people.length} onPick={pick} nameAt={nameAt} isLit={index => lit.has(index)}
                        locateRef={locate} onProfile={index => { if (people[index].url) setProfile(index); }}
                        renderTile={index => (
                            <>
                                <Portrait index={index} />
                                {lit.has(index) && <span className="contributor-lit"><Star fill="currentColor" size={18} /></span>}
                            </>
                        )} />
                )}
            </div>
            <header className="contributor-hud">
                <button type="button" className="contributor-brand" aria-label={t('ui.back')} title={t('ui.back')} onClick={onClose}>
                    <ChevronLeft size={24} className="shrink-0 text-[#bffbe0]" />
                    <span>
                        <span className="flex items-baseline gap-2 text-lg font-semibold">
                            <span className="hidden uppercase tracking-[.18em] sm:inline">{t('home.foliaTab')}</span>
                            <span className="text-sm font-medium">{t('help.contributors')}</span>
                        </span>
                        <span aria-live="polite" className="mt-1 flex items-center gap-2 text-xs tabular-nums text-[#ccffe9]">
                            <Star size={12} fill="currentColor" />
                            {t('help.contributorProgress', { found, total: people.length })}
                        </span>
                    </span>
                </button>
                <button type="button" className="contributor-list" aria-label={t('help.contributorList')}
                    aria-haspopup="dialog" aria-expanded={showRoster} title={t('help.contributorList')} onClick={() => setShowRoster(true)}>
                    <List size={19} className="text-[#bffbe0]" />
                    <span className="hidden text-sm font-medium sm:inline">{t('help.contributorList')}</span>
                </button>
            </header>
            <footer className="contributor-console">
                <div className="contributor-prompt" aria-live="polite">
                    {target !== undefined ? (
                        <>
                            <button key={target} type="button" data-testid="contributor-target" data-index={target} className="contributor-target"
                                aria-label={t('help.contributorLocate', { name: nameAt(target) })}
                                onClick={event => {
                                    if (isDoublePress(event) || event.detail === 0) locate.current?.(target);
                                }}>
                                <Portrait index={target} />
                            </button>
                            <div className="min-w-0">
                                <div className="mb-1 grid text-xs font-semibold tracking-wide text-[#bffbe0]">
                                    <span className="contributor-find">{t('help.contributorFind')}</span>
                                    <span className="contributor-tip">{t('help.contributorLocateHint')}</span>
                                </div>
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
            <Sheet isOpen={showRoster} onClose={() => setShowRoster(false)} title={t('help.contributorList')}
                isDaylight={false} size="m" body="fill" from={{ x: 48, y: -36 }}>
                <Roster lit={lit} />
            </Sheet>
            <ConfirmDialog isOpen={!!person} onClose={() => setProfile(null)}
                title={t('help.contributorProfile', { name: person?.name })} description={person?.url}
                onConfirm={() => {
                    if (person?.url) void openOutsideLink(person.url);
                    setProfile(null);
                }} />
        </motion.main>
    );
}
