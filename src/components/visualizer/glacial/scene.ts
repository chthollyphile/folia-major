import { clearCache } from '@chenglou/pretext';
import * as THREE from 'three';
import type { LyricRenderScale } from '../../../types';
import { resolveThemeFontStack, resolveThemeFontWeight } from '../../../utils/fontStacks';
import { resolveLyricPixelRatio } from '../../../utils/lyricRenderQuality';
import type { VisualizerSharedProps } from '../definition';
import { lyricColorRevision } from '../lyricColorScope';
import { createCamera, FAR, NEAR } from './camera';
import { breakIce, makeDebris } from './debris';
import { blastAge, FOV, lingering, planJourney, runnerAt, STAND, toWorld, VERSE_Z, type Scene } from './journey';
import { keepLettersReady, makeLetters } from './letters';
import { createOutliner } from './outline';
import { makePalette, paint } from './palette';
import { chase, followIn, makeRunner, routeThrough, shake, type Waypoint } from './runner';
import { makeSculpture, roundsOf } from './sculpture';
import { makeSparks, scatterSparks } from './sparks';
import { hearTones } from './tones';
import type { GlacialTuning } from './types';

// One scene per mounted view, drawn from song time alone. Two blasts exist at once at most: the one
// being left and the one being run into.

const SHUTTER = 1 / 40;

export type GlacialProps = VisualizerSharedProps & { renderScale: LyricRenderScale; tuning: GlacialTuning };

export const createScene = (host: HTMLDivElement, initial: GlacialProps) => {
    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: false, powerPreference: 'high-performance' });
    renderer.setClearColor(0, 0);
    const view = new THREE.PerspectiveCamera(FOV, 1, NEAR, FAR);
    const earlier = view.clone();
    const palette = makePalette();
    const camera = createCamera(renderer, palette);
    const solids = new THREE.Scene();
    const glass = new THREE.Scene();
    const lights = new THREE.Scene();
    const stages = ['ahead', 'behind'].map(seed => {
        const ice = breakIce(seed);
        const grit = scatterSparks(seed);
        const debris = makeDebris(palette, camera.behind, ice);
        const sparks = makeSparks(palette, camera.shared, grit);
        glass.add(debris);
        lights.add(sparks);
        return { debris, sparks };
    });
    // By scene, not by line: a line that is gone back to stands in two places.
    const verses = new Map<number, ReturnType<typeof makeLetters>>();
    const runner = makeRunner(palette, camera.shared);
    lights.add(...runner.meshes);
    const sculptures = new Map<number, ReturnType<typeof makeSculpture>>();
    const uncut = makeSculpture(palette, camera.behind, runner.tones, null, 1);
    glass.add(uncut.mesh);
    const outliner = createOutliner(renderer);
    const ready = keepLettersReady(palette, camera.behindWords);
    solids.add(ready);
    let route: Waypoint[] = [];
    let routed = -1;
    let props = initial;
    let scenes: Scene[] = [];
    let look = '';
    let width = 0;
    let height = 0;
    const clear = () => {
        for (const verse of verses.values()) verse.dispose();
        verses.clear();
        for (const sculpture of sculptures.values()) sculpture.dispose();
        sculptures.clear();
        routed = -1;
    };

    const verseOf = (index: number) => {
        const known = verses.get(index);
        if (known) return known;
        const { theme, lines, lyricsFontScale = 1, tuning } = props;
        const tall = 2 * STAND * Math.tan(FOV * Math.PI / 360);
        const made = makeLetters(
            lines[scenes[index].verse],
            em => `${resolveThemeFontWeight(theme, 600)} ${em}px ${resolveThemeFontStack(theme)}`,
            tuning.keywordColors ? theme : { ...theme, wordColors: [] }, tall * view.aspect * 0.68, tall * (view.aspect < 1 ? 0.5 : 0.46), lyricsFontScale, palette, camera.behindWords, outliner,
        );
        verses.set(index, made);
        solids.add(made.mesh);
        return made;
    };

    const draw = () => {
        if (!width || !height) return;
        const { staticMode = false, showText = true, currentTime, currentLineIndex, audioBands, tuning } = props;
        let time = currentTime.get();
        if (staticMode) {
            const scene = scenes.find(item => item.verse === currentLineIndex && item.verse >= 0) ?? scenes[runnerAt(scenes, time).index];
            // A short line may be left before it has settled.
            time = Math.min(scene.arrive + 0.4, scene.depart - 0.001);
        }
        const { index } = runnerAt(scenes, time);
        const nearby = [index - 1, index, index + 1].filter(at => at >= 0 && at < scenes.length);
        // The next words are made during this line, where a few milliseconds are not missed.
        const wanted = showText ? nearby.filter(at => scenes[at].verse >= 0) : [];
        const made = new Map(wanted.map(at => [at, verseOf(at)]));
        if (routed !== index) {
            route = nearby.flatMap(at => routeThrough(scenes, at,
                scenes[at].verse < 0 ? (tuning.sculptures ? roundsOf(scenes[at], view.aspect) : []) : made.get(at)?.meetings ?? []));
            routed = index;
        }
        hearTones(audioBands, runner.tones);
        runner.tones.forEach((tone, i) => { runner.tones[i] = Math.min(1.5, tone * tuning.response); });
        const running = tuning.runner && !staticMode;
        runner.draw(route, time, running);
        palette.runner.value.w = running ? 1 : 0;
        const look = (at: number) => {
            if (staticMode) return runnerAt(scenes, at);
            const eye = chase(scenes, route, at, tuning.cameraFollow * followIn(view.aspect));
            shake(scenes[eye.index], at, eye.rush, tuning.cameraShake, eye.rotation);
            return eye;
        };
        const { position, rotation, rush } = look(time);
        view.position.copy(position);
        view.quaternion.copy(rotation);
        view.updateMatrixWorld();
        // Focus follows the words, then lets go as they are left behind.
        const sharp = THREE.MathUtils.clamp(toWorld(scenes[index], 0, 0, VERSE_Z).distanceTo(position), 4, 12);
        const past = staticMode ? { position, rotation } : look(time - SHUTTER);
        earlier.position.copy(past.position);
        earlier.quaternion.copy(past.rotation);
        earlier.updateMatrixWorld();
        camera.shared.previousView.value.copy(earlier.matrixWorldInverse);
        palette.time.value = time;
        palette.pulse.value = staticMode ? 0 : Math.min(1, Math.max(0, audioBands.bass.get() / 255)) ** 2 * tuning.response;
        palette.dispersion.value = tuning.dispersion;
        palette.focus.value.set(sharp, 1);
        camera.lens.rush.value = staticMode ? 0 : rush;

        // Neighbouring blasts never share their wreckage.
        const other = rush > 0 ? index - 1 : index + 1;
        const shown = index % 2 ? [other, index] : [index, other];
        camera.cloud.cameraWorld.value.copy(view.matrixWorld);
        const reach = Math.tan(FOV * Math.PI / 360);
        camera.cloud.tangent.value.set(reach * view.aspect, reach);
        stages.forEach(({ debris, sparks }, slot) => {
            const scene = scenes.at(shown[slot]);
            const age = !scene || shown[slot] < 0 ? 0 : blastAge(scene, time);
            const left = scene ? lingering(scenes, shown[slot], time) : 0;
            const visible = age > 0 && left > 0.004;
            debris.visible = visible && tuning.debris;
            sparks.visible = visible && tuning.sparks;
            camera.cloud.blasts.value[slot].set(0, 0, 0, 0);
            if (!visible || !scene) return;
            for (const mesh of [debris, sparks]) {
                mesh.position.copy(scene.origin);
                // The same wreckage, turned and mirrored, is not recognised as the same.
                mesh.rotation.y = scene.yaw;
                mesh.scale.set(scene.seed % 2 ? 1 : -1, scene.seed % 3 ? 1 : -1, 1);
                mesh.updateMatrixWorld();
                mesh.material.uniforms.age.value = age;
                mesh.material.uniforms.shown.value = left;
            }
            sparks.material.uniforms.before.value = blastAge(scene, time - SHUTTER);
            camera.cloud.blasts.value[slot].set(scene.origin.x, scene.origin.y, scene.origin.z, tuning.cloud ? age : 0);
            camera.cloud.fronts.value[slot].set(Math.sin(scene.yaw), 0, Math.cos(scene.yaw));
            camera.cloud.shown.value.setComponent(slot, left);
            camera.cloud.seeds.value.setComponent(slot, scene.seed % 97 * 0.137);
        });
        const aim = new THREE.Vector3(0, 0, -STAND).applyQuaternion(view.quaternion);
        const ahead = scenes[index].origin.clone().sub(view.position);
        aim.copy(ahead).add(view.position).project(view);
        camera.lens.vanish.value.set(
            THREE.MathUtils.clamp(aim.x * 0.5 + 0.5, 0.2, 0.8), THREE.MathUtils.clamp(aim.y * 0.5 + 0.5, 0.25, 0.75));

        for (const [at, verse] of made) {
            const scene = scenes[at];
            const here = scene.launch <= time && (at === index || rush > 0);
            verse.mesh.position.copy(scene.origin);
            verse.mesh.rotation.y = scene.yaw;
            const over = THREE.MathUtils.smoothstep(time, scene.end + 0.35, scene.end + 1.5);
            verse.draw(here ? blastAge(scene, time) : 0, staticMode ? scene.end + 9 : time, (1 - over) * lingering(scenes, at, time));
        }
        for (const [at, verse] of verses) {
            if (made.has(at)) continue;
            verse.dispose();
            verses.delete(at);
        }
        for (const at of nearby) {
            if (scenes[at].verse >= 0 || !tuning.sculptures) continue;
            const scene = scenes[at];
            let sculpture = sculptures.get(at);
            if (!sculpture) {
                sculpture = makeSculpture(palette, camera.behind, runner.tones, scene, view.aspect);
                sculptures.set(at, sculpture);
                glass.add(sculpture.mesh);
            }
            sculpture.mesh.position.copy(scene.origin);
            sculpture.mesh.rotation.y = scene.yaw;
            const here = scene.launch <= time && (at === index || rush > 0);
            sculpture.draw(here ? blastAge(scene, time) : 0, staticMode ? scene.end : time, lingering(scenes, at, time));
        }
        for (const [at, sculpture] of sculptures) {
            if (nearby.includes(at) && tuning.sculptures) continue;
            sculpture.dispose();
            sculptures.delete(at);
        }
        camera.render(solids, glass, lights, view);
    };

    const update = (next: GlacialProps) => {
        const { theme } = next;
        if (!scenes.length || props.lines !== next.lines || props.duration !== next.duration || props.seed !== next.seed) {
            scenes = planJourney(next.lines, next.duration, next.seed);
            clear();
        }
        // The light is led past the words only while they are there.
        if (props.showText !== next.showText || props.tuning.sculptures !== next.tuning.sculptures) routed = -1;
        const nextLook = [resolveThemeFontWeight(theme, 600), resolveThemeFontStack(theme), next.lyricsFontScale, next.tuning.keywordColors && lyricColorRevision(theme),
            next.tuning.keywordColors && JSON.stringify(theme.wordColors ?? [])].join('|');
        if (look !== nextLook) clear();
        const rescaled = props.renderScale !== next.renderScale;
        props = next;
        look = nextLook;
        const day = next.isDaylight ?? new THREE.Color(theme.backgroundColor).getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace).l > 0.5;
        paint(palette, theme, day);
        camera.lens.clear.value = Number(next.tuning.transparent || (!next.isPreviewMode && !!next.background?.transparent));
        if (rescaled) resize(true);
        else draw();
    };
    const resize = (force = false) => {
        const w = host.clientWidth;
        const h = host.clientHeight;
        if (w === width && h === height && !force) return;
        width = w;
        height = h;
        if (!w || !h) return;
        view.aspect = w / h;
        view.updateProjectionMatrix();
        renderer.setPixelRatio(resolveLyricPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(2600000 / (w * h))), props.renderScale));
        renderer.setSize(w, h);
        camera.resize(renderer.domElement.width, renderer.domElement.height);
        clear();
        draw();
    };
    // The traced outlines live only on the GPU, so a lost context loses them too.
    const rebuild = () => { clear(); draw(); };
    // Widths measured before a font arrived are those of the face that stood in for it.
    const remeasure = () => { clearCache(); rebuild(); };
    const observer = new ResizeObserver(() => resize());
    const unsubscribe = initial.currentTime.on('change', () => {
        if (!props.staticMode) draw();
    });
    renderer.domElement.addEventListener('webglcontextrestored', rebuild);
    const destroy = () => {
        unsubscribe();
        observer.disconnect();
        document.fonts.removeEventListener('loadingdone', remeasure);
        clear();
        for (const { debris, sparks } of stages) {
            debris.material.dispose();
            sparks.material.dispose();
            debris.geometry.dispose();
            sparks.geometry.dispose();
        }
        runner.dispose();
        outliner.dispose();
        uncut.dispose();
        ready.geometry.dispose();
        ready.material.dispose();
        camera.dispose();
        renderer.domElement.removeEventListener('webglcontextrestored', rebuild);
        renderer.dispose();
        renderer.forceContextLoss();
        renderer.domElement.remove();
    };
    try {
        host.appendChild(renderer.domElement);
        update(initial);
        resize();
        observer.observe(host);
        document.fonts.addEventListener('loadingdone', remeasure);
    } catch (error) {
        destroy();
        throw error;
    }
    return { update, destroy };
};
