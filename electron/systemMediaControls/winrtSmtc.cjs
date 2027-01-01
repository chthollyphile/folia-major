'use strict';

// electron/systemMediaControls/winrtSmtc.cjs
// Windows：用 koffi 直接调 WinRT 登记 SMTC（Windows.Media.SystemMediaTransportControls），不经 Chromium、不要额外的原生
// 模块。ISystemMediaTransportControlsInterop::GetForWindow 要一个顶层窗口：用一个自己建的隐藏顶层窗口（STATIC 类，
// WS_POPUP，从不显示；Chromium 用的 gfx::SingletonHwnd 也是这样），不挂在主窗口上——主窗口在壁纸模式下被挂到
// WorkerW 底下、还可能被重建，SMTC 不跟着它走。DisplayUpdater 写
// 标题、歌手、专辑和缩略图；缩略图是 SHCreateMemStream 的内存流包成的 IRandomAccessStream，读的一方（系统浮窗、
// Wallpaper Engine 这类读 GlobalSystemMediaTransportControlsSession 的程序）拿到的就是交进来的字节，不再被缩成 150 像素。
//
// 按键：ButtonPressed 要一个 COM 委托。委托在 JS 这边拼：一块放 vtable 指针的内存、一张四个函数指针的表
// （QueryInterface / AddRef / Release / Invoke 都是 koffi.register 的回调）。SMTC 在线程池线程上调它，koffi 把调用排回
// 主线程的事件循环执行，那条线程等着（koffi 文档 callbacks.md 的 Asynchronous callbacks）；所以 Invoke 里只读出按钮、
// 挪到 setImmediate 里再交出去，不在别的线程等着的时候跑应用逻辑。委托答应 IAgileObject：不答应的话 WinRT 要把它
// 封送回登记时的单线程套间，而这块 JS 拼的对象没有封送能力。引用计数是假的（对象活到进程结束），回调登记了就不撤：
// 线程池里可能还有一次在路上的调用，撤了它会调到已释放的桩上。
//
// 全部 WinRT 调用都在主线程上做（主线程由 Chromium 初始化成单线程套间）。vtable 下标取自 Windows SDK 10.0.22621 的
// winrt/windows.media.h 与 windows.storage.streams.h。

const S_OK = 0;
const E_NOINTERFACE = -2147467262;
const POINTER_SIZE = 8;
const TICKS_PER_SECOND = 10_000_000;

const IID = Object.freeze({
    unknown: '00000000-0000-0000-c000-000000000046',
    agileObject: '94ea2b94-e9cc-49e0-c0ff-ee64ca8f5b90',
    interop: 'ddb0472d-c911-4a1f-86d9-dc3d71a95f5a',
    smtc: '99fa3ff4-1742-42a6-902e-087d41f965ec',
    smtc2: 'ea98d2f6-7f3c-4af2-a586-72889808efb1',
    musicProperties2: '00368462-97d3-44b9-b00f-008afcefaf18',
    timeline: '5125316a-c3a2-475b-8507-93534dc88f15',
    randomAccessStream: '905a0fe1-bc53-11df-8c49-001e4fc686da',
    streamReferenceStatics: '857309dc-3fbf-4e7d-986f-ef3b1a07a964',
    // TypedEventHandler<SystemMediaTransportControls, SystemMediaTransportControlsButtonPressedEventArgs>
    buttonPressedHandler: '0557e996-7b23-5bae-aa81-ea0d671143a4',
});

// vtable 下标（前 6 个是 IInspectable 的）。
const VT = Object.freeze({
    queryInterface: 0,
    release: 2,
    interopGetForWindow: 6,
    smtcPutPlaybackStatus: 7,
    smtcGetDisplayUpdater: 8,
    smtcPutIsEnabled: 11,
    smtcPutIsPlayEnabled: 13,
    smtcPutIsStopEnabled: 15,
    smtcPutIsPauseEnabled: 17,
    smtcPutIsPreviousEnabled: 25,
    smtcPutIsNextEnabled: 27,
    smtc2PutPlaybackRate: 11,
    smtcAddButtonPressed: 32,
    smtcRemoveButtonPressed: 33,
    smtc2UpdateTimelineProperties: 12,
    updaterPutType: 7,
    updaterPutThumbnail: 11,
    updaterGetMusicProperties: 12,
    updaterUpdate: 17,
    musicPutTitle: 7,
    musicPutArtist: 11,
    music2PutAlbumTitle: 7,
    timelinePutStartTime: 7,
    timelinePutEndTime: 9,
    timelinePutMinSeekTime: 11,
    timelinePutMaxSeekTime: 13,
    timelinePutPosition: 15,
    streamReferenceCreateFromStream: 8,
    buttonArgsGetButton: 6,
});

/** SMTC 的 PlaybackStatus。 */
const PLAYBACK_STATUS = Object.freeze({ Closed: 0, Changing: 1, Stopped: 2, Playing: 3, Paused: 4 });
const MEDIA_PLAYBACK_TYPE_MUSIC = 1;
/** SystemMediaTransportControlsButton → 交给页面的命令；录音、快进、频道这些 Folia 没有。 */
const BUTTON_COMMANDS = Object.freeze({ 0: 'play', 1: 'pause', 2: 'stop', 6: 'next', 7: 'previous' });

const parseGuid = (text) => {
    const hex = text.replace(/-/g, '');
    return {
        Data1: Number.parseInt(hex.slice(0, 8), 16),
        Data2: Number.parseInt(hex.slice(8, 12), 16),
        Data3: Number.parseInt(hex.slice(12, 16), 16),
        Data4: Array.from({ length: 8 }, (_, index) => Number.parseInt(hex.slice(16 + index * 2, 18 + index * 2), 16)),
    };
};

const hresultText = hr => `0x${(hr >>> 0).toString(16).padStart(8, '0')}`;

let winrt = null;
/** 登记过的按键委托（内存和 koffi 回调）；不撤不放，见文件头。 */
const liveDelegates = [];

/** koffi 的类型和函数一个进程只声明一次（koffi 的具名类型重名会报错）。 */
const loadWinrt = (koffi) => {
    if (winrt) return winrt;
    const GUID = koffi.struct('FoliaSmtcGuid', {
        Data1: 'uint32',
        Data2: 'uint16',
        Data3: 'uint16',
        Data4: koffi.array('uint8', 8),
    });
    const combase = koffi.load('combase.dll');
    const shlwapi = koffi.load('shlwapi.dll');
    const shcore = koffi.load('shcore.dll');
    const user32 = koffi.load('user32.dll');
    winrt = {
        koffi,
        GUID,
        RoInitialize: combase.func('int __stdcall RoInitialize(int initType)'),
        CreateWindowExW: user32.func('void * __stdcall CreateWindowExW(uint32 exStyle, str16 className, str16 windowName, uint32 style, int x, int y, int width, int height, void *parent, void *menu, void *instance, void *param)'),
        DestroyWindow: user32.func('int __stdcall DestroyWindow(void *hwnd)'),
        RoGetActivationFactory: combase.func('int __stdcall RoGetActivationFactory(void *classId, FoliaSmtcGuid *iid, _Out_ void **factory)'),
        RoActivateInstance: combase.func('int __stdcall RoActivateInstance(void *classId, _Out_ void **instance)'),
        WindowsCreateString: combase.func('int __stdcall WindowsCreateString(str16 text, uint32 length, _Out_ void **string)'),
        WindowsDeleteString: combase.func('int __stdcall WindowsDeleteString(void *string)'),
        SHCreateMemStream: shlwapi.func('void * __stdcall SHCreateMemStream(const uint8_t *init, uint32 size)'),
        CreateRandomAccessStreamOverStream: shcore.func('int __stdcall CreateRandomAccessStreamOverStream(void *stream, int options, FoliaSmtcGuid *iid, _Out_ void **out)'),
        proto: {
            release: koffi.proto('uint32 __stdcall FoliaSmtcRelease(void *self)'),
            queryInterface: koffi.proto('int __stdcall FoliaSmtcQueryInterface(void *self, FoliaSmtcGuid *iid, _Out_ void **out)'),
            getForWindow: koffi.proto('int __stdcall FoliaSmtcGetForWindow(void *self, void *hwnd, FoliaSmtcGuid *iid, _Out_ void **out)'),
            getPointer: koffi.proto('int __stdcall FoliaSmtcGetPointer(void *self, _Out_ void **out)'),
            getInt: koffi.proto('int __stdcall FoliaSmtcGetInt(void *self, _Out_ int *value)'),
            putInt: koffi.proto('int __stdcall FoliaSmtcPutInt(void *self, int value)'),
            putPointer: koffi.proto('int __stdcall FoliaSmtcPutPointer(void *self, void *value)'),
            putInt64: koffi.proto('int __stdcall FoliaSmtcPutInt64(void *self, int64 value)'),
            putDouble: koffi.proto('int __stdcall FoliaSmtcPutDouble(void *self, double value)'),
            call: koffi.proto('int __stdcall FoliaSmtcCall(void *self)'),
            createFrom: koffi.proto('int __stdcall FoliaSmtcCreateFrom(void *self, void *source, _Out_ void **out)'),
            addHandler: koffi.proto('int __stdcall FoliaSmtcAddHandler(void *self, void *handler, _Out_ int64 *token)'),
            delegateQueryInterface: koffi.proto('int __stdcall FoliaSmtcDelegateQueryInterface(void *self, void *iid, void *out)'),
            delegateRefCount: koffi.proto('uint32 __stdcall FoliaSmtcDelegateRefCount(void *self)'),
            delegateInvoke: koffi.proto('int __stdcall FoliaSmtcDelegateInvoke(void *self, void *sender, void *args)'),
        },
    };
    // 主线程已经由 Chromium 初始化成单线程套间：这里多半答 S_FALSE（已经初始化），套间不对时答 RPC_E_CHANGED_MODE，
    // 两样都照样能用。不配对 RoUninitialize：套间活到进程结束。
    const hr = winrt.RoInitialize(0);
    if (hr < 0 && hr !== -2147417850) console.info('[SMTC] RoInitialize answered', hresultText(hr));
    return winrt;
};

const WS_POPUP = 0x80000000;
const WS_EX_TOOLWINDOW = 0x00000080;
const WS_EX_NOACTIVATE = 0x08000000;

/** 登记 SMTC 用的隐藏顶层窗口：不进任务栏、不抢焦点、从不显示。 */
const createHiddenWindow = (api) => {
    const hwnd = api.CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, 'STATIC', 'Folia media controls', WS_POPUP, 0, 0, 0, 0, null, null, null, null);
    if (!hwnd) throw new Error('[SMTC] CreateWindowExW failed');
    return hwnd;
};

/**
 * 启动前（ready 之前，还没关 Chromium 的 SMTC 时）探一次：koffi 能加载、WinRT 拿得到 SMTC 的 interop 工厂和
 * RandomAccessStreamReference 的工厂。探不过就抛错，调用方不关 Chromium 的 SMTC，系统媒体控制照旧由它给。
 */
function probeWinrtSmtc(koffi) {
    const api = loadWinrt(koffi);
    const release = (object) => {
        if (!object) return;
        const method = koffi.decode(koffi.decode(object, 'void *'), VT.release * POINTER_SIZE, 'void *');
        koffi.call(method, api.proto.release, object);
    };
    for (const [className, iid] of [
        ['Windows.Media.SystemMediaTransportControls', IID.interop],
        ['Windows.Storage.Streams.RandomAccessStreamReference', IID.streamReferenceStatics],
    ]) {
        const name = [null];
        const created = api.WindowsCreateString(className, className.length, name);
        if (created < 0) throw new Error(`[SMTC] WindowsCreateString failed (${hresultText(created)})`);
        try {
            const out = [null];
            const hr = api.RoGetActivationFactory(name[0], parseGuid(iid), out);
            if (hr < 0) throw new Error(`[SMTC] RoGetActivationFactory(${className}) failed (${hresultText(hr)})`);
            release(out[0]);
        } finally {
            api.WindowsDeleteString(name[0]);
        }
    }
}

/**
 * 登记 SMTC。onButton(command) 在主线程上收按键（'play' | 'pause' | 'stop' | 'next' | 'previous'）。
 * 失败时抛错（交给调用方记一行、报登记不上）。koffi 由调用方给：测试和没有 koffi 的平台不碰它。
 */
function createWinrtSmtc({ onButton, koffi }) {
    const api = loadWinrt(koffi);
    const { proto } = api;
    const held = [];
    let hwnd = null;

    const check = (hr, what) => {
        if (hr < 0) throw new Error(`[SMTC] ${what} failed (${hresultText(hr)})`);
    };
    const methodAt = (object, index) => koffi.decode(koffi.decode(object, 'void *'), index * POINTER_SIZE, 'void *');
    const invoke = (object, index, type, ...args) => koffi.call(methodAt(object, index), type, object, ...args);
    const release = (object) => {
        if (object) invoke(object, VT.release, proto.release);
    };
    const withHString = (text, use) => {
        const out = [null];
        check(api.WindowsCreateString(text, text.length, out), 'WindowsCreateString');
        try {
            return use(out[0]);
        } finally {
            if (out[0]) api.WindowsDeleteString(out[0]);
        }
    };
    const factory = (className, iid) => withHString(className, (name) => {
        const out = [null];
        check(api.RoGetActivationFactory(name, parseGuid(iid), out), `RoGetActivationFactory(${className})`);
        return out[0];
    });
    const activate = className => withHString(className, (name) => {
        const out = [null];
        check(api.RoActivateInstance(name, out), `RoActivateInstance(${className})`);
        return out[0];
    });
    const queryInterface = (object, iid, what) => {
        const out = [null];
        check(invoke(object, VT.queryInterface, proto.queryInterface, parseGuid(iid), out), what);
        return out[0];
    };
    const getPointer = (object, index, what) => {
        const out = [null];
        check(invoke(object, index, proto.getPointer, out), what);
        return out[0];
    };
    const putInt = (object, index, value, what) => check(invoke(object, index, proto.putInt, value), what);
    const putInt64 = (object, index, value, what) => check(invoke(object, index, proto.putInt64, value), what);
    const putText = (object, index, text, what) => withHString(text, name => check(invoke(object, index, proto.putPointer, name), what));

    let smtc = null;
    let smtc2 = null;
    let updater = null;
    let music = null;
    let music2 = null;
    let streamReferences = null;
    let buttonToken = 0n;
    // 构造中途失败时放掉已经拿到的接口和窗口，再把错交出去。
    const releaseHeld = () => {
        for (const object of held.reverse()) {
            try {
                release(object);
            } catch {
                // 放不掉的接口留给进程结束。
            }
        }
        held.length = 0;
        if (hwnd) api.DestroyWindow(hwnd);
        hwnd = null;
    };
    try {
        hwnd = createHiddenWindow(api);
        const interop = factory('Windows.Media.SystemMediaTransportControls', IID.interop);
        held.push(interop);
        const smtcOut = [null];
        check(invoke(interop, VT.interopGetForWindow, proto.getForWindow, hwnd, parseGuid(IID.smtc), smtcOut), 'GetForWindow');
        smtc = smtcOut[0];
        held.push(smtc);
        smtc2 = queryInterface(smtc, IID.smtc2, 'ISystemMediaTransportControls2');
        held.push(smtc2);
        updater = getPointer(smtc, VT.smtcGetDisplayUpdater, 'get_DisplayUpdater');
        held.push(updater);
        // 类型要先定成音乐，不然 get_MusicProperties 答 ERROR_NOT_SUPPORTED。
        putInt(updater, VT.updaterPutType, MEDIA_PLAYBACK_TYPE_MUSIC, 'put_Type');
        music = getPointer(updater, VT.updaterGetMusicProperties, 'get_MusicProperties');
        held.push(music);
        music2 = queryInterface(music, IID.musicProperties2, 'IMusicDisplayProperties2');
        held.push(music2);
        streamReferences = factory('Windows.Storage.Streams.RandomAccessStreamReference', IID.streamReferenceStatics);
        held.push(streamReferences);

        putInt(smtc, VT.smtcPutIsPlayEnabled, 1, 'put_IsPlayEnabled');
        putInt(smtc, VT.smtcPutIsPauseEnabled, 1, 'put_IsPauseEnabled');
        putInt(smtc, VT.smtcPutIsStopEnabled, 1, 'put_IsStopEnabled');
        putInt(smtc, VT.smtcPutIsPreviousEnabled, 1, 'put_IsPreviousEnabled');
        putInt(smtc, VT.smtcPutIsNextEnabled, 1, 'put_IsNextEnabled');

        // 委托：[vtable 指针] → [QueryInterface, AddRef, Release, Invoke]。
        const delegate = koffi.alloc('void *', 1);
        const delegateTable = koffi.alloc('void *', 4);
        const delegateAddress = koffi.address(delegate);
        const acceptedIids = new Set([IID.unknown, IID.agileObject, IID.buttonPressedHandler]);
        const readIid = (pointer) => {
            const bytes = Array.from(koffi.decode(pointer, 'uint8', 16), byte => byte.toString(16).padStart(2, '0'));
            const le = (from, to) => bytes.slice(from, to).reverse().join('');
            return `${le(0, 4)}-${le(4, 6)}-${le(6, 8)}-${bytes.slice(8, 10).join('')}-${bytes.slice(10).join('')}`;
        };
        const callbacks = [
            koffi.register((_self, iid, out) => {
                if (acceptedIids.has(readIid(iid))) {
                    koffi.encode(out, 'void *', delegateAddress);
                    return S_OK;
                }
                koffi.encode(out, 'void *', null);
                return E_NOINTERFACE;
            }, koffi.pointer(proto.delegateQueryInterface)),
            koffi.register(() => 2, koffi.pointer(proto.delegateRefCount)),
            koffi.register(() => 1, koffi.pointer(proto.delegateRefCount)),
            koffi.register((_self, _sender, args) => {
                try {
                    const button = [0];
                    check(invoke(args, VT.buttonArgsGetButton, proto.getInt, button), 'get_Button');
                    const command = BUTTON_COMMANDS[button[0]];
                    if (command) setImmediate(() => onButton(command));
                } catch (error) {
                    console.warn('[SMTC] could not read the pressed button', error);
                }
                return S_OK;
            }, koffi.pointer(proto.delegateInvoke)),
        ];
        koffi.encode(delegateTable, 'void *', callbacks, callbacks.length);
        koffi.encode(delegate, 'void *', koffi.address(delegateTable));
        const tokenOut = [0n];
        check(invoke(smtc, VT.smtcAddButtonPressed, proto.addHandler, delegateAddress, tokenOut), 'add_ButtonPressed');
        buttonToken = tokenOut[0];
        // 回调和委托的内存活到进程结束（见文件头）：放在模块里，不随这次登记被回收。
        liveDelegates.push({ delegate, delegateTable, callbacks });
    } catch (error) {
        releaseHeld();
        throw error;
    }

    let disposed = false;
    const ensureLive = () => {
        if (disposed) throw new Error('[SMTC] used after dispose');
    };

    /** 一张缩略图（图片字节）包成 IRandomAccessStreamReference；交出去后由 DisplayUpdater 持有。 */
    const createThumbnail = (bytes) => {
        const stream = api.SHCreateMemStream(bytes, bytes.length);
        if (!stream) throw new Error('[SMTC] SHCreateMemStream returned null');
        try {
            const randomAccess = [null];
            check(api.CreateRandomAccessStreamOverStream(stream, 0, parseGuid(IID.randomAccessStream), randomAccess), 'CreateRandomAccessStreamOverStream');
            try {
                const reference = [null];
                check(invoke(streamReferences, VT.streamReferenceCreateFromStream, proto.createFrom, randomAccess[0], reference), 'CreateFromStream');
                return reference[0];
            } finally {
                release(randomAccess[0]);
            }
        } finally {
            release(stream);
        }
    };

    return {
        /** 不活动时 SMTC 从系统浮窗里拿掉；活动时显示。 */
        setEnabled: (enabled) => {
            ensureLive();
            putInt(smtc, VT.smtcPutIsEnabled, enabled ? 1 : 0, 'put_IsEnabled');
        },
        setPlaybackStatus: (status) => {
            ensureLive();
            putInt(smtc, VT.smtcPutPlaybackStatus, PLAYBACK_STATUS[status] ?? PLAYBACK_STATUS.Paused, 'put_PlaybackStatus');
        },
        /** 标题、歌手、专辑和缩略图一起写、一起 Update()，系统浮窗不会先换字后换图。thumbnail 为 null 时清掉。 */
        setMetadata: ({ title, artist, album, thumbnail }) => {
            ensureLive();
            putInt(updater, VT.updaterPutType, MEDIA_PLAYBACK_TYPE_MUSIC, 'put_Type');
            putText(music, VT.musicPutTitle, title, 'put_Title');
            putText(music, VT.musicPutArtist, artist, 'put_Artist');
            putText(music2, VT.music2PutAlbumTitle, album, 'put_AlbumTitle');
            const reference = thumbnail ? createThumbnail(thumbnail) : null;
            try {
                check(invoke(updater, VT.updaterPutThumbnail, proto.putPointer, reference), 'put_Thumbnail');
            } finally {
                release(reference);
            }
            check(invoke(updater, VT.updaterUpdate, proto.call), 'Update');
        },
        /** 时间线：位置是此刻的；在放时读的一方按 LastUpdatedTime 和 PlaybackRate 自己往后推。时长未知时只给位置。 */
        setTimeline: ({ positionSec, durationSec, rate = 1 }) => {
            ensureLive();
            check(invoke(smtc2, VT.smtc2PutPlaybackRate, proto.putDouble, rate), 'put_PlaybackRate');
            const timeline = activate('Windows.Media.SystemMediaTransportControlsTimelineProperties');
            try {
                const properties = queryInterface(timeline, IID.timeline, 'ISystemMediaTransportControlsTimelineProperties');
                try {
                    const endTicks = BigInt(Math.round((durationSec ?? 0) * TICKS_PER_SECOND));
                    const positionTicks = BigInt(Math.round(positionSec * TICKS_PER_SECOND));
                    putInt64(properties, VT.timelinePutStartTime, 0n, 'put_StartTime');
                    putInt64(properties, VT.timelinePutEndTime, endTicks, 'put_EndTime');
                    putInt64(properties, VT.timelinePutMinSeekTime, 0n, 'put_MinSeekTime');
                    putInt64(properties, VT.timelinePutMaxSeekTime, endTicks, 'put_MaxSeekTime');
                    putInt64(properties, VT.timelinePutPosition, positionTicks, 'put_Position');
                    check(invoke(smtc2, VT.smtc2UpdateTimelineProperties, proto.putPointer, properties), 'UpdateTimelineProperties');
                } finally {
                    release(properties);
                }
            } finally {
                release(timeline);
            }
        },
        /** 撤掉按键委托、从系统里拿掉会话、放掉持有的接口。之后不能再用。 */
        dispose: () => {
            if (disposed) return;
            disposed = true;
            try {
                check(invoke(smtc, VT.smtcRemoveButtonPressed, proto.putInt64, buttonToken), 'remove_ButtonPressed');
                putInt(smtc, VT.smtcPutPlaybackStatus, PLAYBACK_STATUS.Closed, 'put_PlaybackStatus');
                putInt(smtc, VT.smtcPutIsEnabled, 0, 'put_IsEnabled');
            } catch (error) {
                console.warn('[SMTC] could not take the session down', error);
            }
            releaseHeld();
        },
    };
}

module.exports = {
    IID,
    VT,
    PLAYBACK_STATUS,
    BUTTON_COMMANDS,
    TICKS_PER_SECOND,
    parseGuid,
    probeWinrtSmtc,
    createWinrtSmtc,
};
