// Isolated timeline renderer. Only the player can turn a lyric index into a seek time.
const list = document.getElementById('lines');
const find = document.getElementById('find');
const count = document.getElementById('count');
const empty = document.getElementById('empty');
const follow = document.getElementById('follow');
const timestamps = document.getElementById('timestamps');
const lock = document.getElementById('lockBackground');
const lockFailed = document.getElementById('lockFailed');
let lockToken;
const project = document.getElementById('project');
const output = document.getElementById('output');
const display = document.getElementById('display');
const fullscreen = document.getElementById('fullscreen');
const black = document.getElementById('black');
const failed = document.getElementById('failed');
const listeners = new AbortController();
const { signal } = listeners;
let songId;
let labels = {};
let projection = {};
let rows = [];
let current;

function timestamp(seconds) {
    const ticks = Math.max(0, Math.round(seconds * 100));
    const pair = n => String(n).padStart(2, '0');
    return `${pair(Math.floor(ticks / 6000))}:${pair(Math.floor(ticks / 100) % 60)}.${pair(ticks % 100)}`;
}

function span(name, text) {
    const element = document.createElement('span');
    element.className = name;
    element.dir = 'auto';
    element.textContent = text;
    return element;
}

function createRow(line, index) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'line';
    row.dataset.index = String(index);
    const text = document.createElement('span');
    text.append(span('lyric', line.fullText));
    if (line.translation) text.append(span('translation', line.translation));
    const card = document.createElement('span');
    card.className = 'card';
    card.append(span('stamp', timestamp(line.startTime)), text);
    row.append(card);
    return row;
}

function setDisabled(disabled) {
    list.setAttribute('aria-disabled', String(disabled));
    for (const row of rows) row.disabled = disabled;
}

function pauseFollowing() {
    follow.setAttribute('aria-pressed', 'false');
}

function showCurrent() {
    if (!current || follow.getAttribute('aria-pressed') !== 'true') return;
    // Instant movement leaves no animation in flight when the operator presses a row.
    const block = current.offsetHeight > list.clientHeight ? 'start' : 'center';
    current.scrollIntoView({ block, behavior: 'instant' });
}

function highlight(index) {
    if (rows[index] === current) return;
    current?.removeAttribute('aria-current');
    current = rows[index];
    current?.setAttribute('aria-current', 'true');
    showCurrent();
}

// Hide other rows in place so repeated lyrics retain their original seek indices.
function filterRows() {
    const query = find.value.trim().toLowerCase();
    let matches = 0;
    for (const row of rows) {
        row.hidden = !!query && !row.textContent.toLowerCase().includes(query);
        if (!row.hidden) matches++;
    }
    count.hidden = !query;
    count.textContent = `${matches} / ${rows.length}`;
    list.hidden = !matches;
    empty.hidden = !!matches;
    empty.textContent = rows.length ? labels.noMatch || count.textContent : labels.empty;
    list.scrollTop = 0;
}

function loadSong(song) {
    labels = song.labels;
    showProjection();
    document.title = labels.title;
    document.getElementById('title').textContent = labels.title;
    document.getElementById('timeLabel').textContent = labels.timestamps;
    document.getElementById('lockLabel').textContent = labels.lockBackground;
    lockToken = song.lock.token;
    lock.disabled = !lockToken;
    lock.checked = song.lock.locked;
    lock.parentElement.title = labels.lockHint;
    lockFailed.hidden = !song.lock.failed;
    lockFailed.textContent = labels.lockFailed;
    document.documentElement.classList.toggle('daylight', song.daylight);
    const style = document.documentElement.style;
    if (song.accent && CSS.supports('color', song.accent)) style.setProperty('--theme-accent', song.accent);
    else style.removeProperty('--theme-accent');
    list.setAttribute('aria-label', labels.title);
    find.placeholder = labels.find;
    find.setAttribute('aria-label', labels.find);
    follow.textContent = labels.follow;
    // The player assigns a new id whenever its lyric array changes. Locale or
    // daylight updates for the same snapshot must not disturb a pending click.
    if (songId !== song.id) {
        songId = song.id;
        find.value = '';
        follow.setAttribute('aria-pressed', 'true');
        rows = song.lines.map(createRow);
        list.replaceChildren(...rows);
        filterRows();
    } else if (!empty.hidden) {
        filterRows();
    }
    setDisabled(song.disabled);
    highlight(song.active);
}

function showProjection() {
    const { active, ready, number, count, black: blank, fullscreen: full } = projection;
    project.textContent = active ? labels.stop : labels.start;
    project.setAttribute('aria-pressed', String(!!active));
    output.hidden = !ready;
    failed.hidden = !(projection.failed || projection.fallback);
    failed.textContent = projection.failed ? labels.failed : labels.fallback;
    display.textContent = (full ? labels.screen : labels.preview) + (count > 1 ? ' ' + number : '');
    display.disabled = count <= 1;
    fullscreen.textContent = full ? labels.windowed : labels.fullscreen;
    black.textContent = blank ? labels.resume : labels.black;
    black.setAttribute('aria-pressed', String(!!blank));
    if (ready) showCurrent();
}

for (const [button, command] of [[project, 'toggle'], [display, 'choose'], [black, 'black'], [fullscreen, 'fullscreen']]) {
    button.addEventListener('click', () => window.timeline.project(command), { signal });
}

list.addEventListener('wheel', pauseFollowing, { signal, passive: true });
list.addEventListener('pointerdown', pauseFollowing, { signal });
list.addEventListener('focusin', pauseFollowing, { signal });
list.addEventListener('click', event => {
    const row = event.target.closest('.line');
    if (row && !row.disabled && !row.hidden) window.timeline.seek(songId, Number(row.dataset.index));
}, { signal });

lock.addEventListener('change', () => window.timeline.lock(lockToken, lock.checked), { signal });
timestamps.addEventListener('change', () => {
    window.timeline.timestamps(timestamps.checked);
    showCurrent();
}, { signal });
find.addEventListener('input', () => {
    pauseFollowing();
    filterRows();
}, { signal });
follow.addEventListener('click', () => {
    if (find.value) {
        find.value = '';
        filterRows();
    }
    follow.setAttribute('aria-pressed', 'true');
    showCurrent();
}, { signal });
window.addEventListener('keydown', event => {
    if (event.isComposing || event.repeat) return;
    if (event.key === 'Escape') {
        event.preventDefault();
        window.close();
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        find.focus();
        find.select();
    }
}, { signal });
window.addEventListener('resize', showCurrent, { signal });

const unsubscribe = window.timeline.onUpdate(message => {
    if (message.type === 'song') loadSong(message);
    else if (message.type === 'projection') {
        projection = message;
        showProjection();
    }
    else if (message.type === 'timestamps') {
        timestamps.checked = message.visible;
        showCurrent();
    } else if (message.id === songId) {
        if (message.type === 'current') highlight(message.active);
        if (message.type === 'disabled') setDisabled(message.disabled);
    }
});
window.addEventListener('pagehide', () => {
    listeners.abort();
    unsubscribe?.();
}, { once: true });
