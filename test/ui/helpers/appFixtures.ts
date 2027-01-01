import { type Page } from '@playwright/test';
import { APP_VERSION, GUIDE_VERSION_STORAGE_KEY, waitForAppMounted } from '../../helpers/appState';
import { MOTION_SURFACE_IDS } from '../../../src/stores/useMotionSettingsStore';

// test/ui/helpers/appFixtures.ts
// The mocked KuGou / Navidrome / local-library world the UI specs boot the app into. KuGou is the online
// platform here: the dev server playwright.config.ts starts points VITE_KUGOU_API_BASE at /__mock_kugou__,
// which mockKugouApi answers.
//
// This used to live inside app.screenshot.spec.ts, which is where it was written and where it was
// stuck: any other spec that needed a real, populated home surface had to either re-mock all of it
// or give up and test something narrower.


export type MockKugouMode = 'logged-in' | 'guest';

/** The path VITE_KUGOU_API_BASE points at in playwright.config.ts; every request under it is the mock's. */
export const KUGOU_MOCK_PATH = '/__mock_kugou__';
export const KUGOU_MOCK_ROUTE = `**${KUGOU_MOCK_PATH}/**`;

export const NAVIDROME_SERVER = 'http://navidrome.test';

export const svgDataUrl = (label: string, background: string, foreground = '#ffffff') =>
  `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">
      <rect width="600" height="600" fill="${background}" rx="48"/>
      <text x="50%" y="50%" fill="${foreground}" font-size="56" font-family="Arial, sans-serif" text-anchor="middle" dominant-baseline="middle">${label}</text>
    </svg>`
  )}`;

export const createNavidromeCoverSvg = (label: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">
    <defs>
      <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#1f2937" />
        <stop offset="100%" stop-color="#0f766e" />
      </linearGradient>
    </defs>
    <rect width="600" height="600" fill="url(#bg)" rx="48"/>
    <circle cx="300" cy="300" r="160" fill="rgba(255,255,255,0.14)" />
    <text x="50%" y="50%" fill="#f8fafc" font-size="56" font-family="Arial, sans-serif" text-anchor="middle" dominant-baseline="middle">${label}</text>
  </svg>`;

export const kugouFixtures = {
  token: 'fixture-token',
  profile: {
    userid: 1001,
    nickname: 'Fixture Listener',
    pic: svgDataUrl('User', '#2563eb'),
  },
  // The account's own playlists as KuGouMusicApi's /user/playlist lists them (type 0: made by the account).
  playlists: [
    {
      listid: 11,
      global_collection_id: 'collection_3_1001_11_0',
      name: 'Daily Mix',
      pic: svgDataUrl('Mix', '#ef4444'),
      count: 18,
      play_count: 1204,
      type: 0,
    },
    {
      listid: 12,
      global_collection_id: 'collection_3_1001_12_0',
      name: 'Late Night Drive',
      pic: svgDataUrl('Drive', '#7c3aed'),
      count: 32,
      play_count: 420,
      type: 0,
    },
  ],
};

/** A collected album as /user/playlist lists it among the playlists (`source: 2` marks an album). */
export const kugouAlbumEntry = (album: { id: number; name: string; size: number }) => ({
  source: 2,
  album_id: album.id,
  name: album.name,
  count: album.size,
});

/**
 * KuGou's /user/playlist answer: the account's playlists and collected albums in one list (the app tells them
 * apart, kugouProvider.ts getKugouUserCollectionType). Only the first page has rows.
 */
export const kugouUserPlaylistAnswer = (albums: ReturnType<typeof kugouAlbumEntry>[] = [], page = 1) => {
  const info = [...kugouFixtures.playlists, ...albums];
  return { status: 1, error_code: 0, data: { info: page > 1 ? [] : info, total: info.length } };
};

export const navidromeFixtures = {
  config: {
    serverUrl: NAVIDROME_SERVER,
    username: 'fixture',
    passwordHash: 'fixture-password',
  },
  albums: [
    {
      id: 'album-aurora',
      name: 'Aurora Echoes',
      artist: 'Test Ensemble',
      artistId: 'artist-1',
      coverArt: 'cover-aurora',
      songCount: 8,
      duration: 1620,
      year: 2024,
    },
    {
      id: 'album-sunrise',
      name: 'Sunrise Circuit',
      artist: 'Signal Bloom',
      artistId: 'artist-2',
      coverArt: 'cover-sunrise',
      songCount: 11,
      duration: 1980,
      year: 2023,
    },
  ],
  playlists: [
    {
      id: 'playlist-main',
      name: 'Workspace Rotation',
      owner: 'fixture',
      coverArt: 'cover-playlist-main',
      songCount: 12,
    },
  ],
  artists: [
    {
      id: 'artist-1',
      name: 'Test Ensemble',
      albumCount: 1,
    },
    {
      id: 'artist-2',
      name: 'Signal Bloom',
      albumCount: 1,
    },
  ],
  randomSongs: [
    {
      id: 'song-random-1',
      title: 'Random Access Heart',
      album: 'Aurora Echoes',
      albumId: 'album-aurora',
      artist: 'Test Ensemble',
      artistId: 'artist-1',
      coverArt: 'cover-aurora',
      duration: 210,
      track: 1,
    },
  ],
  favoriteSongs: [
    {
      id: 'song-favorite-1',
      title: 'Starboard Lights',
      album: 'Sunrise Circuit',
      albumId: 'album-sunrise',
      artist: 'Signal Bloom',
      artistId: 'artist-2',
      coverArt: 'cover-sunrise',
      duration: 225,
      track: 2,
    },
  ],
};

export const localImportFixture = {
  rootName: 'Fixture Library',
  entries: [
    {
      kind: 'file',
      name: 'Test Artist - Midnight Train.mp3',
      type: 'audio/mpeg',
      content: 'fake-audio-data',
      lastModified: 1710000000000,
    },
    {
      kind: 'file',
      name: 'Test Artist - Midnight Train.lrc',
      type: 'text/plain',
      content: '[00:00.00]Midnight Train\n[00:12.00]Leaves the station',
      lastModified: 1710000000000,
    },
    {
      kind: 'file',
      name: 'cover.jpg',
      type: 'image/jpeg',
      content: 'fixture-cover',
      lastModified: 1710000000000,
    },
  ],
};

export async function installBaseState(
  page: Page,
  options: {
    kugouMode?: MockKugouMode;
    navidromeEnabled?: boolean;
    localImportFixture?: typeof localImportFixture;
    preserveNativeMediaQueries?: boolean;
  } = {},
) {
  await page.addInitScript((payload: {
    navidromeServer: string;
    kugouMode: MockKugouMode;
    kugouSession: { token: string; userid: string };
    navidromeEnabled: boolean;
    navidromeConfig: typeof navidromeFixtures.config;
    localImportFixture?: typeof localImportFixture;
    appVersion: string;
    guideVersionStorageKey: string;
    motionSurfaces: string[];
    preserveNativeMediaQueries: boolean;
  }) => {
    const createMatchMediaResult = (query: string) => ({
      matches: query.includes('light'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    });

    if (!payload.preserveNativeMediaQueries) {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: (query: string) => createMatchMediaResult(query),
      });
    }

    Object.defineProperty(navigator, 'language', {
      configurable: true,
      value: 'en-US',
    });
    Object.defineProperty(navigator, 'languages', {
      configurable: true,
      value: ['en-US', 'en'],
    });

    localStorage.clear();
    localStorage.setItem('folia_app_language', 'en');
    localStorage.setItem('default_theme_daylight', 'true');
    localStorage.setItem('static_mode', 'true');
    // 动效不再跟随系统偏好（issue #370），所以 emulateMedia({ reducedMotion: 'reduce' }) 自己
    // 已经冻结不了任何东西了。截图基线要的是静止画面，得把每个动效面显式降级 —— 清单直接取自
    // MOTION_SURFACE_IDS，新增一面（例如歌单展开转场）不必再回来改这里。
    for (const surface of payload.motionSurfaces) {
      localStorage.setItem(`reduce_motion_${surface}`, 'true');
    }
    localStorage.setItem('last_app_view', 'home');
    localStorage.setItem('last_home_view_tab', 'playlist');
    // 必须写当前版本：写死旧版本会让用户指引弹窗自动弹出并盖住整页，后续点击全部被拦截
    localStorage.setItem(payload.guideVersionStorageKey, payload.appVersion);
    // 「资料库界面」那一页每个安装都要问一次、不看版本（2026-10-10），不种就会在每条用例开头弹出来。
    localStorage.setItem('library_suite_prompt_seen', 'true');

    if (payload.navidromeEnabled) {
      localStorage.setItem('navidrome_enabled', 'true');
      localStorage.setItem('navidrome_config', JSON.stringify(payload.navidromeConfig));
    }

    // KuGou's web session is the token and the account id in its page store (kugouTransport.ts); with them
    // the app reads the account at start, without them it asks nothing until a sign-in.
    if (payload.kugouMode === 'logged-in') {
      localStorage.setItem('online_provider:kugou:token', payload.kugouSession.token);
      localStorage.setItem('online_provider:kugou:userid', payload.kugouSession.userid);
    }

    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: {
        getAudioCacheUsage: async () => 0,
        clearAudioCache: async () => {},
        getAudioCacheStats: async () => ({ size: 0, count: 0 }),
        isWindowMaximized: async () => false,
        // WindowControls 一挂载就订阅全屏变化并查询一次；桩里缺了它们，整个应用在首屏就抛错。
        isWindowFullscreen: async () => false,
        onWindowFullscreenChanged: () => () => {},
        // AppShell 一挂载就问窗口带不带系统红绿灯。
        hasNativeTrafficLights: async () => false,
        // useElectronWindowChrome 一挂载就把窗口按钮在哪一侧告诉主进程，调用时不带 `?.`：桩里缺它整个应用也抛错。
        setMainWindowClickThroughUnlockHover: async () => false,
      },
    });

    window.alert = () => {};

    if (!payload.localImportFixture) {
      return;
    }

    // 这段函数由 Playwright 的 Babel 编译后原样送进浏览器。`#private` 字段会被改写成调用
    // `_classPrivateFieldInitSpec` 等辅助函数，而浏览器里没有它们，构造时直接 ReferenceError。
    // 所以这里只能用 TS 的 `private`（编译期擦除）。
    class MockAudio extends EventTarget {
      duration = 126;
      private srcValue = '';

      set src(value: string) {
        this.srcValue = value;
        void this.srcValue;
        setTimeout(() => {
          this.dispatchEvent(new Event('loadedmetadata'));
        }, 0);
      }

      get src() {
        return this.srcValue;
      }
    }

    const OriginalWorker = window.Worker;
    class MockWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      private readonly url: string;

      constructor(url: string | URL) {
        this.url = String(url);

        if (!this.url.includes('metadataParser.worker')) {
          return new OriginalWorker(url as string, { type: 'module' }) as unknown as MockWorker;
        }
      }

      postMessage(message: { type: string; requestId: string; file?: File; cover?: Blob; }) {
        if (!this.url.includes('metadataParser.worker')) {
          return;
        }

        if (message.type === 'hash-cover' && message.cover) {
          setTimeout(() => {
            this.onmessage?.({
              data: {
                type: 'result',
                requestId: message.requestId,
                data: {
                  cover: message.cover,
                  coverAssetId: `sha256:${'f'.repeat(64)}`,
                },
              },
            } as MessageEvent);
          }, 0);
          return;
        }

        if (message.type !== 'parse-metadata' || !message.file) {
          return;
        }

        const baseName = message.file.name.replace(/\.[^.]+$/, '');
        const [artist = 'Fixture Artist', title = baseName] = baseName.split(' - ');
        const response = {
          type: 'result',
          requestId: message.requestId,
          data: {
            title,
            artist,
            album: 'Fixture Album',
            duration: 126000,
          },
        };

        setTimeout(() => {
          this.onmessage?.({ data: response } as MessageEvent);
        }, 0);
      }

      terminate() {}

      addEventListener() {}

      removeEventListener() {}
    }

    Object.defineProperty(window, 'Worker', {
      configurable: true,
      value: MockWorker,
    });
    Object.defineProperty(window, 'Audio', {
      configurable: true,
      value: MockAudio,
    });

    const createFileHandle = (entry: typeof localImportFixture.entries[number]) => ({
      kind: 'file' as const,
      name: entry.name,
      async getFile() {
        return new File([entry.content], entry.name, {
          type: entry.type,
          lastModified: entry.lastModified,
        });
      },
    });

    const createDirectoryHandle = (fixture: typeof localImportFixture) => {
      const fileHandles = fixture.entries.map(createFileHandle);

      return {
        kind: 'directory' as const,
        name: fixture.rootName,
        async *values() {
          for (const handle of fileHandles) {
            yield handle;
          }
        },
        async getFileHandle(name: string) {
          const handle = fileHandles.find(item => item.name === name);
          if (!handle) {
            throw new DOMException(`Missing file: ${name}`, 'NotFoundError');
          }
          return handle;
        },
        async getDirectoryHandle() {
          throw new DOMException('Nested directories are not defined in this fixture', 'NotFoundError');
        },
        async queryPermission() {
          return 'granted';
        },
        async requestPermission() {
          return 'granted';
        },
      };
    };

    Object.defineProperty(window, 'showDirectoryPicker', {
      configurable: true,
      value: async () => createDirectoryHandle(payload.localImportFixture!),
    });
  }, {
    navidromeServer: NAVIDROME_SERVER,
    kugouMode: options.kugouMode ?? 'guest',
    kugouSession: { token: kugouFixtures.token, userid: String(kugouFixtures.profile.userid) },
    navidromeEnabled: options.navidromeEnabled ?? false,
    navidromeConfig: navidromeFixtures.config,
    localImportFixture: options.localImportFixture,
    appVersion: APP_VERSION,
    guideVersionStorageKey: GUIDE_VERSION_STORAGE_KEY,
    motionSurfaces: [...MOTION_SURFACE_IDS],
    preserveNativeMediaQueries: options.preserveNativeMediaQueries ?? false,
  });
}

/**
 * Answers KuGou's two ways out of the page: KuGouMusicApi at the mock path, and the requests the web build sends
 * to KuGou itself through the lyric proxy (the anonymous search, the legacy play info). Anything the account and
 * the home ask for has an answer; the rest is `{}`. The account is the same whoever asks: whether the app is
 * signed in is the page store installBaseState seeds (or the QR sign-in below writes).
 */
export async function mockKugouApi(page: Page) {
  await page.route(KUGOU_MOCK_ROUTE, async route => {
    const url = new URL(route.request().url());
    const endpoint = url.pathname.slice(url.pathname.indexOf(KUGOU_MOCK_PATH) + KUGOU_MOCK_PATH.length);
    const requestedPage = Number(url.searchParams.get('page') ?? 1);

    const responses: Record<string, unknown> = {
      '/login/qr/key': { status: 1, data: { qrcode: 'fixture-qr-key' } },
      '/login/qr/create': { status: 1, data: { base64: svgDataUrl('QR', '#ffffff', '#111827') } },
      // Status 4 is a confirmed scan; its token and account id become the web session.
      '/login/qr/check': {
        status: 1,
        data: { status: 4, token: kugouFixtures.token, userid: kugouFixtures.profile.userid, nickname: kugouFixtures.profile.nickname },
      },
      '/user/detail': { status: 1, error_code: 0, data: kugouFixtures.profile },
      // Not a youth VIP, and the check fails: the app claims no day of VIP (kugouProvider.ts ensureKugouYouthVip).
      '/youth/union/vip': { status: 0, error_code: 1 },
      '/user/vip/detail': { status: 1, error_code: 0, data: {} },
      '/user/playlist': kugouUserPlaylistAnswer([], requestedPage),
      '/user/listen': { status: 1, error_code: 0, data: { lists: [] } },
      '/playlist/track/all': { status: 1, error_code: 0, data: { songs: [] } },
    };

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(responses[endpoint] ?? {}),
    });
  });
  await blockKugouRelay(page);
}

/** The address a lyric proxy request is for, or null where the request is not one. */
export const relayTarget = (requestUrl: string): URL | null => {
  try {
    const target = new URL(requestUrl).searchParams.get('url');
    return target ? new URL(target) : null;
  } catch {
    return null;
  }
};

const isKugouHost = (url: URL) => /(?:^|\.)kugou\.com$/i.test(url.hostname);

/**
 * Keeps the web build's requests to KuGou's own hosts (the dev server's lyric proxy would send them on): the
 * anonymous search finds nothing, the legacy play info gives no URL. Requests for other hosts go on as they would.
 */
export async function blockKugouRelay(page: Page) {
  await page.route('**/api/lyric-proxy?*', async route => {
    const target = relayTarget(route.request().url());
    if (!target || !isKugouHost(target)) {
      await route.fallback();
      return;
    }
    const body = target.hostname === 'complexsearch.kugou.com'
      ? { status: 1, error_code: 0, data: { lists: [] } }
      : {};
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

export async function mockNavidromeApi(page: Page) {
  await page.route(`${NAVIDROME_SERVER}/**`, async route => {
    const url = new URL(route.request().url());
    const endpoint = url.pathname.replace('/rest/', '');

    if (endpoint === 'getCoverArt') {
      const id = url.searchParams.get('id') || 'cover';
      await route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        body: createNavidromeCoverSvg(id.replace(/^cover-/, '').toUpperCase()),
      });
      return;
    }

    const responses: Record<string, unknown> = {
      getAlbumList2: {
        'subsonic-response': {
          status: 'ok',
          albumList2: {
            album: navidromeFixtures.albums,
          },
        },
      },
      getPlaylists: {
        'subsonic-response': {
          status: 'ok',
          playlists: {
            playlist: navidromeFixtures.playlists,
          },
        },
      },
      getArtists: {
        'subsonic-response': {
          status: 'ok',
          artists: {
            index: [
              {
                name: 'F',
                artist: navidromeFixtures.artists,
              },
            ],
          },
        },
      },
      getStarred2: {
        'subsonic-response': {
          status: 'ok',
          starred2: {
            song: navidromeFixtures.favoriteSongs,
          },
        },
      },
      getRandomSongs: {
        'subsonic-response': {
          status: 'ok',
          randomSongs: {
            song: navidromeFixtures.randomSongs,
          },
        },
      },
      getOpenSubsonicExtensions: {
        'subsonic-response': {
          status: 'ok',
          openSubsonic: true,
          openSubsonicExtensions: [
            { name: 'songLyrics', versions: [1] },
            { name: 'formPost', versions: [1] },
          ],
        },
      },
      getUser: {
        'subsonic-response': {
          status: 'ok',
          user: {
            username: navidromeFixtures.config.username,
            scrobblingEnabled: true,
          },
        },
      },
      getMusicFolders: {
        'subsonic-response': {
          status: 'ok',
          musicFolders: {
            musicFolder: [
              { id: 'music', name: 'Music' },
            ],
          },
        },
      },
      getLicense: {
        'subsonic-response': {
          status: 'ok',
          license: {
            valid: true,
          },
        },
      },
      scrobble: {
        'subsonic-response': {
          status: 'ok',
        },
      },
    };

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(responses[endpoint] ?? {
        'subsonic-response': {
          status: 'ok',
        },
      }),
    });
  });
}

export async function openApp(page: Page) {
  await page.goto('/');
  await waitForAppMounted(page);
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  await page.addStyleTag({
    content: `
      *, *::before, *::after {
        caret-color: transparent !important;
      }
      /* 隐藏所有 canvas：shell 背景是 Paper shader（latent 模式），每次加载的相位不同，
         即使 static_mode 冻结了动画，跨加载依然渲染出不同纹理 —— 实测三次加载得到三个哈希。
         不中和它就录不出稳定基线。用 visibility 而非 display，保持布局不变。 */
      canvas {
        visibility: hidden !important;
      }
    `,
  });
}
