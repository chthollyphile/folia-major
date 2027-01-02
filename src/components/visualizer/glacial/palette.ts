import * as THREE from 'three';
import type { Theme } from '../../../types';
import { mixColors } from '../../../utils/colorMix';

// Silver and ice blue, whatever the theme: that is what stopped time looks like here. A theme whose
// accent is a cousin of blue leans the blast towards it; the lyric takes the theme's own colours. Every other colour in the
// picture is white light the glass has split.

export const makePalette = () => ({
    /** Heart of the blast, the light it throws, the vapour it lights, the air behind, the lyric. */
    core: { value: new THREE.Color() },
    blaze: { value: new THREE.Color() },
    vapour: { value: new THREE.Color() },
    air: { value: new THREE.Color() },
    deep: { value: new THREE.Color() },
    ink: { value: new THREE.Color() },
    day: { value: 0 },
    /** Song position inside the crawl, and how hard the bass pushes the light. */
    time: { value: 0 },
    pulse: { value: 0 },
    /** Where the runner is, and how bright. */
    runner: { value: new THREE.Vector4() },
    /** How far glass splits white light: 0 not at all, 1 as ice would in a strong beam. */
    dispersion: { value: 1 },
    /** Focus distance and how fast things leave it. */
    focus: { value: new THREE.Vector2(9, 1) },
});
export type Palette = ReturnType<typeof makePalette>;

const hsl = { h: 0, s: 0, l: 0 };

export const paint = (palette: Palette, theme: Theme, day: boolean) => {
    const accent = new THREE.Color(theme.accentColor);
    accent.getHSL(hsl, THREE.SRGBColorSpace);
    // A warm accent mixed into blue only turns it mauve, so how far it leans falls off away from blue.
    const near = Math.max(0, Math.cos((hsl.h - 0.58) * Math.PI * 2));
    const lean = hsl.s * (1 - Math.abs(hsl.l - 0.5)) * 0.5 * near;
    palette.day.value = Number(day);
    palette.blaze.value.set(day ? '#6fa6cf' : '#5b9fe0').lerp(accent, lean);
    palette.core.value.set('#f3f8ff');
    palette.air.value.set(mixColors(day ? '#e9eff4' : '#0b1422', theme.backgroundColor, 0.18));
    palette.deep.value.set(mixColors(day ? '#aebfcd' : '#03060b', theme.backgroundColor, 0.15));
    palette.vapour.value.set(mixColors(day ? '#ffffff' : '#b9c6d4', theme.accentColor, 0.03));
    palette.ink.value.set(mixColors(day ? '#0f2f52' : '#f4f8fc', theme.primaryColor, day ? 0.22 : 0.3));
};

export const commonShader = `
    uniform vec3 core, blaze, vapour, air, deep, ink;
    uniform float day, time, pulse, dispersion;
    uniform vec2 focus;
    uniform vec4 runner;
    float hash(vec2 p) {
        vec3 q = fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
        q += dot(q,q.yzx+33.33);
        return fract((q.x+q.y)*q.z);
    }
    // Share of the picture height a point at this distance spreads over, seen through a fast lens.
    // The words hang within the sharp slab around the focus.
    float blurOf(float z) {
        float off = max(0.,abs(z-focus.x)-1.5);
        return min(z < focus.x ? .05 : .016, .042*focus.y*off/max(z,.35));
    }
    // One of six bands across the visible spectrum, red first; the six add up to white.
    vec3 band(float i) {
        float w = i/5.;
        vec3 pure = max(vec3(0.),vec3(1.-abs(w-.08)*2.6+max(0.,w-.82)*1.6,1.-abs(w-.47)*2.5,1.-abs(w-.9)*2.3))*vec3(.52,.42,.47);
        return mix(vec3(1./6.),pure,dispersion);
    }
    // Light from the runner going by.
    vec3 passing(vec3 p, vec3 n) {
        vec3 d = runner.xyz-p;
        float r2 = dot(d,d);
        return mix(blaze,core,.5)*runner.w*(.45+.55*max(0.,dot(n,d)/sqrt(r2+.01)))*1.5/(.55+r2*1.6);
    }
    const vec3 KEY = vec3(-.48,.76,.43);
    // What a polished face sees: dark air, a cold window overhead with hard edges, a thin light low
    // down, and the blast. Hard edges matter: they are what comes apart into colours in the glass.
    vec3 surroundings(vec3 d, vec3 toBlast) {
        vec3 c = mix(deep,air,.5+.5*d.y);
        float a = d.x*.8+d.z*.6;
        float window = smoothstep(.3,.34,d.y)*(1.-smoothstep(.74,.8,d.y))*smoothstep(-.62,-.57,a)*(1.-smoothstep(.1,.16,a));
        float bar = smoothstep(.035,.0,abs(d.y+.28+a*.22));
        c += mix(vapour,core,.6)*(window*1.25+bar*.9)*mix(1.,.55,day);
        float b = dot(d,toBlast);
        return c + (blaze*.5+core*.7)*(smoothstep(.955,.975,b)*2.6+pow(max(b,0.),7.)*.5);
    }
`;
