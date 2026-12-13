import { createVisualizerRng } from '../visualizerSeedHash';

// src/components/visualizer/bit/bitCity.ts
// 比特「码城」场景的城市模型：沿左下 → 右上对角大道排三条楼带，镜头顺着大道往右上滑，
// 楼从左边出画后在右上方地平线外重生，重生的楼从地面缓缓升起。随机量都从按种子播种的随机流取，
// 同一首歌每次打开城市一样。只有数据和推进，不碰 GL。

/** 镜头基准高度、垂直视场和非对称消失点（与 makeBitProjection 一致）。 */
export const BIT_CAM_BASE_Y = 6.2;
export const BIT_CAM_FOV = 0.88;
export const BIT_CAM_VP_X = -0.2;
export const BIT_CAM_VP_Y = 0.12;
/** 镜头巡航速度（原型的「推进」默认值），光团尾迹和精灵节奏按它归一。 */
export const BIT_CRUISE_SPEED = 5.5;

// 大道方向 dir 指向右上（+X、-Z），perp 把楼带推到前景空地后面。
const DIR_X = 0.8;
const DIR_Z = -0.6;
const PERP_X = -0.6;
const PERP_Z = -0.8;
const U_MIN = -115.0; // 完全出了左边画外
const U_MAX = 285.0; // 完全在右上地平线外

const LANES = [
    { vMin: 82, vMax: 98, count: 28 },
    { vMin: 104, vMax: 132, count: 34 },
    { vMin: 138, vMax: 172, count: 38 },
];

export interface BitBuilding {
    u: number;
    v: number;
    x: number;
    z: number;
    width: number;
    height: number;
    depth: number;
    /** 0..1 升起进度。 */
    grow: number;
    growTriggerU: number;
    growSpeed: number;
    seed: number;
    glyphScale: number;
    density: number;
}

export interface BitCity {
    camX: number;
    camY: number;
    camZ: number;
    buildings: BitBuilding[];
    rand: (min: number, max: number) => number;
}

const uvToWorld = (u: number, v: number) => ({
    x: u * DIR_X + v * PERP_X,
    z: u * DIR_Z + v * PERP_Z,
});

/** 一栋楼：三种体量（细高 / 中等 / 矮宽），远处楼带略大、字符也放大，远看还认得出。 */
const createBuilding = (city: Pick<BitCity, 'rand'>, u: number, v: number, initialStagger: boolean): BitBuilding => {
    const { rand } = city;
    const { x, z } = uvToWorld(u, v);
    const depthNorm = Math.max(0, Math.min(1, (v - 78) / 95));
    const scaleBoost = 0.92 + depthNorm * 0.34;
    const type = rand(0, 1);
    let width: number;
    let depth: number;
    let height: number;
    if (type < 0.34) {
        width = rand(4.8, 7.6) * scaleBoost;
        depth = rand(4.8, 7.6) * scaleBoost;
        height = rand(21, 36);
    } else if (type < 0.72) {
        width = rand(6.4, 10.2) * scaleBoost;
        depth = rand(6.2, 9.8) * scaleBoost;
        height = rand(12, 22);
    } else {
        width = rand(7.8, 12.2) * scaleBoost;
        depth = rand(6.8, 10.8) * scaleBoost;
        height = rand(6.0, 13.0);
    }
    return {
        u,
        v,
        x,
        z,
        width,
        height,
        depth,
        grow: initialStagger ? (u > 205 ? rand(0.15, 0.7) : 1.0) : 0.0,
        growTriggerU: rand(175, 245),
        growSpeed: rand(0.16, 0.26),
        seed: rand(1, 999),
        glyphScale: rand(0.76, 1.02) / (1.0 + depthNorm * 0.9),
        density: rand(0.64, 0.86),
    };
};

export const createBitCity = (seed: string | number): BitCity => {
    const next = createVisualizerRng(`bit-city:${seed}`);
    const city: BitCity = {
        camX: 0,
        camY: BIT_CAM_BASE_Y,
        camZ: 0,
        buildings: [],
        rand: (min, max) => min + next() * (max - min),
    };
    for (const lane of LANES) {
        for (let i = 0; i < lane.count; i += 1) {
            const frac = (i + city.rand(0.12, 0.88)) / lane.count;
            const u = U_MIN + frac * (U_MAX - U_MIN);
            city.buildings.push(createBuilding(city, u, city.rand(lane.vMin, lane.vMax), true));
        }
    }
    return city;
};

/**
 * 推进一帧：moving 时镜头沿大道滑（巡航速度 × speed 倍），楼跟地面 1:1 往左下走、出画的在右上重生；
 * 镜头高度一直缓缓起伏（静止时也算，time 不走就不动）。
 */
export const stepBitCity = (city: BitCity, dt: number, time: number, moving: boolean, speed = 1) => {
    city.camY = BIT_CAM_BASE_Y + Math.sin(time * 0.28) * 0.65;
    if (!moving || dt <= 0 || speed <= 0) return;
    const du = BIT_CRUISE_SPEED * speed * 1.15 * dt;
    city.camX += DIR_X * du;
    city.camZ += -DIR_Z * du;
    for (let i = 0; i < city.buildings.length; i += 1) {
        const b = city.buildings[i];
        b.u -= du;
        if (b.u < U_MIN) {
            city.buildings[i] = createBuilding(city, U_MAX + city.rand(0, 22), b.v, false);
            continue;
        }
        const pos = uvToWorld(b.u, b.v);
        b.x = pos.x;
        b.z = pos.z;
        if (b.grow < 1 && b.u <= b.growTriggerU) {
            b.grow = Math.min(1, b.grow + b.growSpeed * dt);
        }
    }
};
