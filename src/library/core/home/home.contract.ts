import type {
    HomeViewTab,
    LocalLibraryAssignment,
    LocalLibraryEntity,
    LocalLibraryGroup,
    LocalSong,
    SongResult,
    StatusMessage,
    Theme,
} from '../../../types';
import type { FoliaPlaylistSummary } from '../../../types/foliaPlaylist';
import type { OnlineProviderId, ProviderCollection, ProviderUser } from '../../../types/onlineMusic';
import type { NavidromeSong } from '../../../types/navidrome';
import type { GridViewCollectionDescriptor } from '../collection/collection.contract';

// src/library/core/home/home.contract.ts
// 首页 surface 的数据契约：应用的首页模型（buildHomeModel）交给任何一套 suite 的同一份输入——账户与在线歌单、
// 本地曲库、Navidrome、舞台入口、播放回调。原先定义在 components/app/home/homeSurfaceTypes.ts（那里保留同名别名）；
// 放进 core 之后 suite 的首页组件按契约接收，不再依赖应用外壳的类型。P3.3 提取首页模型时在这里继续收拢。
// 契约只引用 src/types，所以 hook 里的几个类型（本地曲库快照、在线 provider 平台）在这里按结构写一份；
// 两边一旦不一致，Home.tsx 把首页模型交给 surface 的那一行就会编译失败。

export type LibraryHomeLocalMusicState = {
    activeRow: 0 | 1 | 2;
    selectedGroup: LocalLibraryGroup | null;
    detailStack: LocalLibraryGroup[];
    detailOriginView: 'home' | 'player' | null;
    focusedFolderIndex: number;
    focusedAlbumIndex: number;
    focusedArtistIndex: number;
    focusedPlaylistIndex: number;
};

/** 与 React 的 `Dispatch<SetStateAction<T>>` 同形；契约不 import react。 */
export type LibraryStateSetter<T> = (next: T | ((previous: T) => T)) => void;

/** 本地曲库的实体与归属快照（与 hooks/useLocalLibraryCatalog 的 LocalLibraryCatalogSnapshot 同形）。 */
export type LibraryLocalCatalogSnapshot = {
    entities: LocalLibraryEntity[];
    assignments: LocalLibraryAssignment[];
    ready: boolean;
    /** 读不出来，也没有之前的可用（hooks/useLocalLibraryCatalog）：等下去不会 ready。 */
    failed?: boolean;
    reload: () => Promise<void>;
    /** 本地专辑借给自己没封面的歌的那张（services/playbackAdapters 的 LocalLibraryDisplayCatalog.albumCoverOf，#1507）。 */
    albumCoverOf?: (albumEntityId: string, size?: number) => string | undefined;
};

/** 首页模型给出的数据与回调（即原 HomeSurfaceProps）。集合宿主与端口也从这里取来源回调。 */
export interface LibraryHomeData {
    /** `from`: the collection on whose page the queue `playlistCtx` is started; none for a queue started anywhere else. */
    onPlaySong: (song: SongResult, playlistCtx?: SongResult[], isFmCall?: boolean, from?: GridViewCollectionDescriptor) => void;
    onBackToPlayer: () => void;
    /**
     * fb3：暂停 / 继续正在播放的那首（与播放条、空格同一个开关）。资料库里「正在播放的那张卡」上的播放键用它，
     * 而不是再「立即播放」一次。身份稳定。
     */
    onTogglePlayback?: () => void;
    /**
     * fb3：进入播放视图——按「播放后进入的视图」去 Lattice 或播放页，「留在原处」时去播放页（与播放胶囊同一条规则）。
     * bravais 正在播放的聚焦卡上的「进入」按钮用它。身份稳定。
     */
    onEnterPlaybackView?: () => void;
    onRefreshUser: () => void;
    user: ProviderUser | null;
    playlists: ProviderCollection[];
    cloudPlaylist?: ProviderCollection | null;
    currentTrack?: SongResult | null;
    localSongs: LocalSong[];
    localLibraryCatalog: LibraryLocalCatalogSnapshot;
    /** Folia 聚合歌单（旧的本地歌单已并进去）；本地页签只显示其中的本地歌。 */
    localPlaylists: FoliaPlaylistSummary[];
    onRefreshLocalPlaylists: () => Promise<void> | void;
    onRefreshLocalSongs: () => Promise<void> | void;
    onAddLocalSongToQueue?: (song: LocalSong) => void;
    focusedPlaylistIndex?: number;
    setFocusedPlaylistIndex?: (index: number) => void;
    localMusicState: LibraryHomeLocalMusicState;
    setLocalMusicState: LibraryStateSetter<LibraryHomeLocalMusicState>;
    onAddNavidromeSongsToQueue?: (songs: NavidromeSong[]) => void;
    navidromeFocusedAlbumIndex?: number;
    setNavidromeFocusedAlbumIndex?: (index: number) => void;
    /** 已经 submitSearch 过的搜索压进历史；sourceTab 与提交时同一个来源（在线页签传当前 provider id）。 */
    onSearchCommitted: (query: string, sourceTab: HomeViewTab | OnlineProviderId, replace?: boolean) => void;
    stageEnabled?: boolean;
    stageIsActive?: boolean;
    onOpenStagePlayer?: () => void;
    theme: Theme;
    onOpenSettings?: (initialTab?: 'help' | 'options') => void;
    /** `source`: what the wall shows (the app's LatticeSource in stores/useAppViewStore); the play queue when left out. */
    onOpenLattice?: (source?: 'queue' | 'explore') => void;
    navidromeEnabled?: boolean;
    /** `options.shuffle`：随机播放，这批歌打乱后再成为队列。 */
    onPlayAll?: (songs: SongResult[], from?: GridViewCollectionDescriptor, options?: { shuffle?: boolean }) => void;
    onAddAllToQueue?: (songs: SongResult[], options?: { suppressToast?: boolean }) => number | void;
    onAddSongToQueue?: (song: SongResult) => void;
    onStatusMessage?: (message: StatusMessage) => void;
}
