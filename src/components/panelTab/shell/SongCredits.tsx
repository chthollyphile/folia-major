import React from 'react';
import { Pencil } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Album, Artist, SongResult, UnifiedSong } from '../../../types';
import { canResolveSongCatalogRef } from '../../../services/onlineMusic/catalogRefs';
import { getProviderSongMetadata, getProviderSongPageUrl } from '../../../services/onlineMusic/songMetadata';
import { copyText } from '../../../utils/system/clipboard';
import { openOutsideLink } from '../../../utils/system/outsideLink';
import { isPrimaryModifierPressed } from '../../../utils/platform';

// src/components/panelTab/shell/SongCredits.tsx
// The playing song in words, under the large cover: its title, its artists and its album. A click
// on the title copies the song's line, Ctrl/Cmd+click opens its page on the platform; an artist or the
// album opens its page in the app. For a local song each of the three lines has a pencil over its end, shown while the
// pointer or the keyboard focus is on the line (on touch only the title's, always), that opens the song's match window.

interface SongCreditsProps {
    currentSong: SongResult | null;
    onAlbumSelect: (song: SongResult, album: Album) => void;
    onSelectArtist: (song: SongResult, artist: Artist) => void;
    onOpenCurrentLocalAlbum: () => void;
    onOpenCurrentLocalArtist: (entityId?: string) => void;
    onOpenCurrentNavidromeAlbum: () => void;
    onOpenCurrentNavidromeArtist: () => void;
    onCopySongInfoSuccess: () => void;
    /** Opens the match window of the local song; left out where its metadata cannot be edited (no pencils then). */
    onEditLocalSongInfo?: () => void;
}

const LINK_CLASS = 'st-t-fast cursor-pointer transition-colors hover:text-[color:var(--st-t1)]';

type EditableLineProps = {
    onEdit?: () => void;
    label: string;
    /**
     * The title: the pencil sits at the end of its first line rather than between its two, and it is the one line that
     * keeps its pencil where nothing can hover (touch).
     */
    isTitle?: boolean;
    children: React.ReactNode;
};

// The pencil lies over the end of the line instead of taking width from it, so a local song's lines break and
// truncate exactly where an online song's do (and the header keeps the same height and cover size). While it shows,
// the text under it fades out (a mask, so it works over any panel background); for the title only its first line.
// Tailwind only builds classes it finds written out whole, so they are spelled out in full here.
const LINE_TEXT_CLASS = 'min-w-0'
    + ' group-hover/edit-line:[mask-image:linear-gradient(to_left,transparent_20px,#000_40px)]'
    + ' group-has-[:focus-visible]/edit-line:[mask-image:linear-gradient(to_left,transparent_20px,#000_40px)]';
// Two mask layers: the fading one over the first line (26px), a plain one over the rest. They do nothing until the
// image is set: while the pencil shows, and always on touch, where the title keeps its pencil.
const TITLE_TEXT_CLASS = 'min-w-0 [mask-size:100%_26px,100%_calc(100%_-_26px)] [mask-position:top,bottom] [mask-repeat:no-repeat]'
    + ' group-hover/edit-line:[mask-image:linear-gradient(to_left,transparent_20px,#000_40px),linear-gradient(#000,#000)]'
    + ' group-has-[:focus-visible]/edit-line:[mask-image:linear-gradient(to_left,transparent_20px,#000_40px),linear-gradient(#000,#000)]'
    + ' [@media(hover:none)]:[mask-image:linear-gradient(to_left,transparent_20px,#000_40px),linear-gradient(#000,#000)]';
// Hidden, it takes no clicks either: it lies over the end of the text, which may be a link or the title's copy click.
const PENCIL_CLASS = 'st-t-fast pointer-events-none absolute right-0 grid h-[18px] w-[18px] place-items-center rounded'
    + ' text-[color:var(--st-t3)] opacity-0 transition-opacity hover:text-[color:var(--st-t1)] focus-visible:text-[color:var(--st-t1)]'
    + ' group-hover/edit-line:pointer-events-auto group-hover/edit-line:opacity-100'
    + ' group-has-[:focus-visible]/edit-line:pointer-events-auto group-has-[:focus-visible]/edit-line:opacity-100';
const TITLE_PENCIL_CLASS = `${PENCIL_CLASS} top-1 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100`;
const LINE_PENCIL_CLASS = `${PENCIL_CLASS} top-1/2 -translate-y-1/2 [@media(hover:none)]:hidden`;

/**
 * One line with the pencil over its end. Hovering the line shows it, and so does the keyboard focus on it (or on a
 * link of the line); where nothing can hover (touch) only the title keeps one, always shown.
 */
const EditableLine: React.FC<EditableLineProps> = ({ onEdit, label, isTitle, children }) => {
    if (!onEdit) return <>{children}</>;
    return (
        <div className="group/edit-line relative min-w-0">
            <div className={isTitle ? TITLE_TEXT_CLASS : LINE_TEXT_CLASS}>{children}</div>
            <button
                type="button"
                aria-label={label}
                title={label}
                onClick={onEdit}
                className={isTitle ? TITLE_PENCIL_CLASS : LINE_PENCIL_CLASS}
            >
                <Pencil size={12} />
            </button>
        </div>
    );
};

const SongCredits: React.FC<SongCreditsProps> = ({
    currentSong,
    onAlbumSelect,
    onSelectArtist,
    onOpenCurrentLocalAlbum,
    onOpenCurrentLocalArtist,
    onOpenCurrentNavidromeAlbum,
    onOpenCurrentNavidromeArtist,
    onCopySongInfoSuccess,
    onEditLocalSongInfo,
}) => {
    const { t } = useTranslation();
    const isLocalSong = Boolean(currentSong && (((currentSong as any).isLocal === true) || (currentSong as any).localRef?.songId));
    const isNavidromeSong = Boolean(currentSong && (currentSong as any).isNavidrome === true);
    const isStageSong = Boolean(currentSong && (currentSong as any).isStage === true);
    const songMetadata = currentSong ? getProviderSongMetadata(currentSong) : null;
    const displayArtists = songMetadata?.artists || [];
    const displayAlbumName = songMetadata?.album?.name || '';
    const canOpenAlbum = Boolean(currentSong && !isStageSong && (
        isLocalSong
        || isNavidromeSong
        || canResolveSongCatalogRef(currentSong as UnifiedSong, 'album', currentSong.album)
    ));
    const displayArtistNames = displayArtists.map((artist) => artist.name).join(', ');
    const copyTitleLine = currentSong
        ? `${currentSong.name || ''} - ${displayArtistNames} - ${displayAlbumName}`
        : '';
    const songPageUrl = getProviderSongPageUrl(currentSong);
    const copyPayload = copyTitleLine
        ? [copyTitleLine, songPageUrl || ''].filter(Boolean).join('\n')
        : '';
    const canCopySongInfo = Boolean(copyPayload);
    const onEdit = isLocalSong && !isStageSong ? onEditLocalSongInfo : undefined;

    const openProviderSongPage = () => {
        if (!songPageUrl) {
            return;
        }

        void openOutsideLink(songPageUrl).catch((error) => {
            console.error('Failed to open provider song page:', error);
        });
    };

    // Normal click copies song info; Ctrl/Cmd+click opens the provider song page when available.
    const handleSongTitleClick = (event: React.MouseEvent<HTMLHeadingElement>) => {
        if (isPrimaryModifierPressed(event) && songPageUrl) {
            openProviderSongPage();
            return;
        }

        if (!copyPayload) {
            return;
        }

        void copyText(copyPayload)
            .then(() => {
                onCopySongInfoSuccess();
            })
            .catch((error) => {
                console.error('Failed to copy current song info:', error);
            });
    };

    return (
        // A new song's lines come in as a page of the kit does.
        <div key={currentSong?.id ?? ''} className="st-page-in">
            <EditableLine onEdit={onEdit} label={t('panel.localSongEditTitle')} isTitle>
                <h2
                    className={`line-clamp-2 text-lg font-semibold leading-[26px]${canCopySongInfo ? ' st-t-fast cursor-pointer transition-opacity hover:opacity-80' : ''}`}
                    onClick={handleSongTitleClick}
                >
                    {currentSong?.name || t('ui.noTrack')}
                </h2>
            </EditableLine>
            {displayArtists.length > 0 && (
                <EditableLine onEdit={onEdit} label={t('panel.localSongEditArtists')}>
                    <p className="mt-0.5 truncate text-[13px] leading-5 text-[color:var(--st-t2)]">
                        {displayArtists.map((a, i) => {
                            const canOpenArtist = Boolean(currentSong && !isStageSong && (
                                isLocalSong
                                || isNavidromeSong
                                || canResolveSongCatalogRef(currentSong as UnifiedSong, 'artist', a)
                            ));
                            return (
                                <React.Fragment key={`${a.entityId || a.id}-${i}`}>
                                    {i > 0 && <span className="mx-1.5 text-[color:var(--st-t3)]">/</span>}
                                    <span
                                        className={canOpenArtist ? LINK_CLASS : undefined}
                                        onClick={() => {
                                            if (!canOpenArtist) {
                                                return;
                                            }
                                            if (isLocalSong) {
                                                onOpenCurrentLocalArtist(a.entityId);
                                                return;
                                            }
                                            if (isNavidromeSong) {
                                                onOpenCurrentNavidromeArtist();
                                                return;
                                            }
                                            if (currentSong) onSelectArtist(currentSong, a);
                                        }}
                                    >
                                        {a.name}
                                    </span>
                                </React.Fragment>
                            );
                        })}
                    </p>
                </EditableLine>
            )}
            {displayAlbumName && (
                <EditableLine onEdit={onEdit} label={t('panel.localSongEditAlbum')}>
                    <p className="truncate text-xs leading-[18px] text-[color:var(--st-t3)]">
                        <span
                            className={canOpenAlbum ? LINK_CLASS : undefined}
                            onClick={() => {
                                if (!canOpenAlbum) {
                                    return;
                                }
                                if (isLocalSong) {
                                    onOpenCurrentLocalAlbum();
                                    return;
                                }
                                if (isNavidromeSong) {
                                    onOpenCurrentNavidromeAlbum();
                                    return;
                                }
                                const album = currentSong?.album;
                                if (currentSong && album) onAlbumSelect(currentSong, album);
                            }}
                        >
                            {displayAlbumName}
                        </span>
                    </p>
                </EditableLine>
            )}
        </div>
    );
};

export default SongCredits;
