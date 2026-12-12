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
// album opens its page in the app. For a local song each of the three lines has a pencil at its end, shown while the
// pointer is on the line or the pencil has the focus, that opens the song's match window.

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
    /** For the two-line title: the pencil sits by its first line rather than between the two. */
    alignTop?: boolean;
    children: React.ReactNode;
};

/**
 * One line with the pencil at its end. Hovering the line shows it; it also shows when it has the keyboard focus, and
 * always where nothing can hover (touch).
 */
const EditableLine: React.FC<EditableLineProps> = ({ onEdit, label, alignTop, children }) => {
    if (!onEdit) return <>{children}</>;
    return (
        <div className={`group/edit-line flex min-w-0 gap-1 ${alignTop ? 'items-start' : 'items-center'}`}>
            <div className="min-w-0">{children}</div>
            <button
                type="button"
                aria-label={label}
                title={label}
                onClick={onEdit}
                className={`st-t-fast grid h-[18px] w-[18px] shrink-0 place-items-center rounded text-[color:var(--st-t3)] opacity-0 transition-opacity hover:text-[color:var(--st-t1)] focus-visible:opacity-100 group-hover/edit-line:opacity-100 [@media(hover:none)]:opacity-100${alignTop ? ' mt-1' : ''}`}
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
    const editLabel = t('panel.localSongEdit');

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
            <EditableLine onEdit={onEdit} label={editLabel} alignTop>
                <h2
                    className={`line-clamp-2 text-lg font-semibold leading-[26px]${canCopySongInfo ? ' st-t-fast cursor-pointer transition-opacity hover:opacity-80' : ''}`}
                    onClick={handleSongTitleClick}
                >
                    {currentSong?.name || t('ui.noTrack')}
                </h2>
            </EditableLine>
            {displayArtists.length > 0 && (
                <EditableLine onEdit={onEdit} label={editLabel}>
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
                <EditableLine onEdit={onEdit} label={editLabel}>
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
