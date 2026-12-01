import type { SongResult, StatusMessage } from '../../../types';
import type {
    LocalGridViewCollectionDescriptor,
    NavidromeGridViewCollectionDescriptor,
    OnlineGridViewCollectionDescriptor,
} from '../collection/collection.contract';

// src/library/core/shared/ports.contract.ts
// 宿主提供给 Library Core 的端口：播放端口（交给应用的播放控制器）与变更动作的来源端口
// （本地曲库、Navidrome、对话框、账户刷新、应用内通知）。Core 只依赖这些接口，不知道它们怎么实现。

/** 把「播放 / 入队」交给应用现有的播放控制器；核心层不知道队列怎么构造。 */
export interface LibraryPlaybackPort {
    playTrack: (track: SongResult, queue: SongResult[]) => void | Promise<void>;
    /** 以这些歌为队列从头播放；`shuffle` 时先打乱再入队（怎么打乱由宿主的播放控制器决定：均匀洗牌，或开着「一轮不重复」时按轮洗）。 */
    playAll(tracks: SongResult[], options?: LibraryPlayAllOptions): void;
    enqueueTrack(track: SongResult): void;
    /**
     * 整批入队。`suppressToast` 让队列不弹自己的「已加入」提示（调用方要报自己的，例如歌手页的「已加入 N 首热门歌曲」）；
     * 返回队列真正收下的条数（已在队列里的不算），宿主不报数时为 void。
     */
    enqueueAll(tracks: SongResult[], options?: LibraryEnqueueOptions): number | void;
    /**
     * fb3：暂停 / 继续正在播放的那首（宿主的播放开关）。「播放后进入的视图」是「留在原处」时，网格卡片上正在播放的
     * 那首的播放键改为它。宿主没给时为 undefined（卡片照旧「立即播放」）。
     */
    togglePlayback?(): void;
    /**
     * 收进速记簿（不动队列的暂存区）：这一首或这一批，origin 说从哪收来的（集合名）。宿主没给时为 undefined，
     * 集合的 collect / collect-scope 入口就不出现。和播放、入队一样是「这些歌交给应用」，所以放在播放端口上。
     */
    collectTracks?(tracks: SongResult[], origin?: LibraryCollectOrigin): void;
    /**
     * 打开应用的歌单选择器（按歌自己的来源列歌单，在线歌还有「我喜欢」一行），把这几首放进去；与集合变更里只管
     * Navidrome 的 add-to-playlist 不是一回事。宿主没给时为 undefined。
     */
    pickPlaylistFor?(tracks: SongResult[]): void;
    /** 这首能不能交给选择器（来源支持歌单或红心）；与 pickPlaylistFor 一起给。 */
    canPickPlaylistFor?(track: SongResult): boolean;
}

/** 整批播放的选项。`shuffle`：以打乱后的顺序入队（随机播放），不是只打乱已有的队列。 */
export type LibraryPlayAllOptions = { shuffle?: boolean };

/** 收进速记簿时记下的出处（速记簿行上的小字）。 */
export type LibraryCollectOrigin = { label: string };

/** 整批入队的选项（与应用播放控制器 addOnlineSongsToQueue 的同名选项一致）。 */
export type LibraryEnqueueOptions = { suppressToast?: boolean };

/** 「加入歌单」选择器里的一项。 */
export type LibraryPlaylistOption = { id: string | number; name: string; description?: string };

/** 本地曲库的来源动作；编辑对话框由宿主挂载。 */
export interface LibraryLocalMutationPort {
    /** 从 Folia 聚合歌单里移除条目，按条目的 key（foliaPlaylistEntryKeyOf）。 */
    removePlaylistSongs?: (playlistId: string, entryKeys: string[]) => Promise<void> | void;
    /** 重新读取本地曲库（歌单、歌曲）。 */
    refresh?: () => Promise<void> | void;
    renamePlaylist?: (playlistId: string, name: string) => Promise<void> | void;
    deletePlaylist?: (playlistId: string) => Promise<void> | void;
    deleteFolder?: (collection: LocalGridViewCollectionDescriptor) => Promise<void> | void;
    resyncFolder?: (collection: LocalGridViewCollectionDescriptor) => Promise<void> | void;
    resyncAllFolders?: () => Promise<void> | void;
    reorderPlaylist?: (playlistId: string) => void;
    exportPlaylist?: (playlistId: string) => Promise<void> | void;
    editEntity?: (entityId: string) => Promise<void> | void;
    organizeFolder?: (collection: LocalGridViewCollectionDescriptor) => Promise<void> | void;
    matchSong?: (songId: string) => Promise<void> | void;
    /** 本地文件夹 / 专辑 / 歌单的自定义封面对话框。 */
    editCover?: (collection: LocalGridViewCollectionDescriptor) => Promise<void> | void;
}

/**
 * Folia 聚合歌单的转存：把一张平台歌单 / 专辑存成 Folia 歌单，以及转存来的歌单从原歌单更新。
 * 两个动作都只是请宿主打开它的对话框（名字、「改由……播放」的选择、读原歌单的进度都在那里）。
 */
export interface LibraryFoliaMutationPort {
    /** 打开「存成 Folia 歌单」的对话框。 */
    saveCollection?: (collection: OnlineGridViewCollectionDescriptor | NavidromeGridViewCollectionDescriptor) => void;
    /** 打开「从原歌单更新」的对话框。 */
    refreshFromOrigin?: (playlistId: string) => void;
    /** 这张 Folia 歌单是不是转存来的（记着出处）。同步读此刻的歌单；出处建歌单时就定了，之后不变。 */
    hasOrigin?: (playlistId: string) => boolean;
}

/** Navidrome 的来源动作。删歌按资源里的原始下标，不是界面上的显示下标。 */
export interface LibraryNavidromeMutationPort {
    availablePlaylists?: LibraryPlaylistOption[];
    removePlaylistSongs?: (playlistId: string, rawIndexes: number[]) => Promise<void> | void;
    renamePlaylist?: (playlistId: string, name: string) => Promise<void> | void;
    deletePlaylist?: (playlistId: string) => Promise<void> | void;
    addToPlaylist?: (playlistId: string | number, songs: SongResult[]) => Promise<void> | void;
    createPlaylist?: (name: string, songs: SongResult[]) => Promise<void> | void;
}

/**
 * 宿主提供的来源动作。在线集合的变更走 omni（由控制器注入），这里只有应用侧才做得到的事：
 * 本地曲库与 Navidrome 的读写、对话框、账户刷新和应用内通知。
 */
export interface LibraryMutationPort {
    local?: LibraryLocalMutationPort;
    navidrome?: LibraryNavidromeMutationPort;
    folia?: LibraryFoliaMutationPort;
    /** 集合在上游变了（删歌、订阅）：刷新账户里的歌单列表等。 */
    onCollectionMutated?: () => Promise<void> | void;
    /** renderer 把动作结果翻译成文案后经由这里显示；控制器自己只返回判别式。 */
    statusMessage?: (message: StatusMessage) => void;
    /** 收藏的专辑变了（订阅 / 取消订阅专辑）。 */
    notifyFavoriteAlbumsChanged?: () => void;
    /** 平台确认了一个在线集合的收藏状态变了（收藏 / 取消收藏）：探索页不再列出从曲库里拿掉的集合。 */
    onCollectionSaved?: (collection: OnlineGridViewCollectionDescriptor, saved: boolean) => void;
}
