import type { LocalLibraryGroup } from '../../../types';
import type {
    OnlineProviderId,
    ProviderArtistSummary,
    ProviderCollection,
    ProviderUser,
} from '../../../types/onlineMusic';

// src/library/core/collection/collection.contract.ts
// 集合描述的契约：首页、搜索、播放器面板打开集合时交给导航栈和集合视图的那份数据。
// 原先定义在 components/app/home/gridViewCollectionAdapters.ts，store 为了拿类型不得不反向依赖组件目录；
// 放到 types 之后，组件、store、Library Core 都从这里取；R1 起随 Library Core 归到 core（原 src/types/libraryCollection.ts，现 core/collection/collection.contract.ts）。

export type GridViewCollectionSource = 'online' | 'local' | 'navidrome';

/**
 * 根集合从哪里打开（导航栈的 origin）：首页卡片、搜索结果、播放器面板。返回到底时落回这里；
 * 'home' 时网格的反向移形换影可以落回首页那张卡。原定义在 stores/useCollectionNavigationStore（那里仍转出）。
 */
export type CollectionNavigationOrigin = 'home' | 'search' | 'player';
export type NavidromeGridViewCollectionType = 'album' | 'playlist' | 'artist' | 'random' | 'favorites';

export interface BaseGridViewCollectionDescriptor {
    source: GridViewCollectionSource;
    id: string | number;
    name: string;
    type: string;
    coverUrl?: string;
    description?: string;
    trackCount?: number;
    albumCount?: number;
    isOwned?: boolean;
    artists?: ProviderArtistSummary[];
    aliases?: string[];
    publishedAt?: number;
    publisher?: string;
    playCount?: number;
    updatedAt?: number;
    tracksUpdatedAt?: number;
    isLiked?: boolean;
    providerData?: ProviderCollection['providerData'];
    creator?: ProviderUser;
    albumArtist?: string;
    albumYear?: number;
    albumGenre?: string;
    /** 专辑总时长，单位秒（Navidrome 的 album.duration）。 */
    albumDuration?: number;
    albumCompany?: string;
    albumPublishTime?: number;
}

export interface LocalGridViewCollectionDescriptor extends BaseGridViewCollectionDescriptor {
    source: 'local';
    type: LocalLibraryGroup['type'];
    id: string;
    songIds: string[];
    entityId?: string;
    playlistId?: string;
    isVirtual?: boolean;
    /**
     * 画曲目本身（专辑墙）时，自己没封面的歌用的那张（宿主在交给集合层的描述上写；没有时为 null；没写（undefined）时
     * 就是 coverUrl）。本地专辑是专辑借给这些歌的封面，与播放器、列表行同一张（#1507）：设了自定义专辑封面就是它，
     * 否则是自动封面；文件夹、歌单不借，是由歌推出来的自动封面（设了集合封面也不变）。自带封面的歌照旧画自己的封面，
     * 集合封面只影响没封面的歌（core/collection/cover/localCollectionCover 的 resolveLocalCollectionTrackCover）。
     */
    automaticCoverUrl?: string | null;
}

export interface NavidromeGridViewCollectionDescriptor extends BaseGridViewCollectionDescriptor {
    source: 'navidrome';
    type: NavidromeGridViewCollectionType;
    id: string;
    editable?: boolean;
}

export interface OnlineGridViewCollectionDescriptor extends BaseGridViewCollectionDescriptor {
    source: 'online';
    providerId: OnlineProviderId;
    raw?: any;
}

export type GridViewCollectionDescriptor =
    | OnlineGridViewCollectionDescriptor
    | LocalGridViewCollectionDescriptor
    | NavidromeGridViewCollectionDescriptor;

/** 与渲染形态无关的名字；新代码用它，旧的 GridView* 名字保留作兼容。 */
export type LibraryCollectionDescriptor = GridViewCollectionDescriptor;

/**
 * 集合导航栈的快照：根集合从哪里打开，以及从根到当前层的每一层（可能有重复的集合，规则见 core/collection/collectionNavigation）。
 * 原定义在 stores/useCollectionNavigationStore（那里仍转出）；纯规则要用它，所以放在契约里。
 */
export type CollectionNavigationSnapshot = {
    origin: CollectionNavigationOrigin;
    stack: GridViewCollectionDescriptor[];
};

/** 判定集合身份需要的最少字段：在线集合必须带 provider。 */
export type LibraryCollectionIdentity =
    | Pick<OnlineGridViewCollectionDescriptor, 'source' | 'providerId' | 'type' | 'id'>
    | Pick<LocalGridViewCollectionDescriptor | NavidromeGridViewCollectionDescriptor, 'source' | 'type' | 'id'>;
