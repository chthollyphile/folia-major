import * as THREE from 'three';
import type { Line, Theme } from '../../../types';
import { createVisualizerRng } from '../visualizerSeedHash';
import { makeGlyphAtlas } from './glyphAtlas';
import { VERSE_Z } from './journey';
import { letterMaterial, type Backdrop } from './letterMaterial';
import type { Outliner } from './outline';
import type { Palette } from './palette';
import type { Meeting } from './runner';
import { layoutVerse } from './verseLayout';
import { freezeTimeline } from './verseTiming';
import { wordGroups } from './wordGroups';

// The words of one line, cut from the same ice as the debris: thin plates with a ground edge that bend
// what is behind them, and fill with light as they are sung.

/** Draws nothing, but keeps the letters' shader compiled from the start and through breaks without words. */
export const keepLettersReady = (palette: Palette, behind: Backdrop) => {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.instanceCount = 0;
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(9), 3));
    const mesh = new THREE.Mesh(geometry, letterMaterial(palette, behind, null));
    mesh.frustumCulled = false;
    return mesh;
};

export const makeLetters = (
    line: Line, font: (em: number) => string, theme: Theme, width: number, height: number, scale: number, palette: Palette,
    behind: Backdrop, outliner: Outliner,
) => {
    const text = { ...line, fullText: line.fullText.replace(/[\r\n\t]/g, ' ') };
    const timeline = freezeTimeline(text);
    const groups = wordGroups(text, timeline);
    const atlas = makeGlyphAtlas(line, timeline, groups, font, theme);
    const seed = `${line.fullText}:${line.startTime}`;
    const poses = layoutVerse(atlas.words, width, height, scale, seed, atlas.rightToLeft);
    const random = createVisualizerRng(`${seed}:throw`);
    const list = { cell: [] as number[], half: [] as number[], place: [] as number[], loose: [] as number[], tilt: [] as number[], timing: [] as number[], tint: [] as number[] };
    const tint = new THREE.Color();
    atlas.pieces.forEach((piece, i) => {
        const pose = poses[i];
        list.cell.push(piece.u, piece.v, piece.halfU, piece.halfV);
        list.half.push(piece.halfW, piece.halfH);
        list.place.push(pose.x, pose.y + 0.5, pose.z + VERSE_Z, pose.size);
        list.loose.push(pose.loose.x, pose.loose.y + 0.5, pose.loose.z + VERSE_Z, pose.loose.turn);
        list.tilt.push(pose.pitch, pose.yaw, pose.roll);
        list.timing.push(piece.start, piece.length, random(), random());
        if (piece.color) tint.set(piece.color);
        list.tint.push(tint.r, tint.g, tint.b, piece.color ? 1 : 0);
    });
    // The runner meets each piece partway between where it hangs and where it belongs.
    const meetings: Meeting[] = atlas.pieces.map((piece, i) => {
        const { x, y, z, loose } = poses[i];
        return {
            time: piece.start,
            x: x + (loose.x - x) * 0.3, y: y + (loose.y - y) * 0.3 + 0.5, z: VERSE_Z + z + (loose.z - z) * 0.3,
        };
    });
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.instanceCount = atlas.pieces.length;
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
    geometry.setIndex([0, 1, 2, 2, 1, 3]);
    for (const [name, size] of [['cell', 4], ['half', 2], ['place', 4], ['loose', 4], ['tilt', 3], ['timing', 4], ['tint', 4]] as const) {
        geometry.setAttribute(name === 'half' ? 'extent' : name, new THREE.InstancedBufferAttribute(new Float32Array(list[name]), size));
    }
    const outline = outliner.trace(atlas.canvas, atlas.em);
    const material = letterMaterial(palette, behind, outline.texture);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    return {
        mesh,
        meetings,
        draw(age: number, elapsed: number, fade: number) {
            material.uniforms.age.value = age;
            material.uniforms.elapsed.value = elapsed;
            material.uniforms.fade.value = fade;
            mesh.visible = fade > 0.01 && age > 0.01;
        },
        dispose() {
            mesh.removeFromParent();
            outline.dispose();
            geometry.dispose();
            material.dispose();
        },
    };
};
