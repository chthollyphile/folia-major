import * as THREE from 'three';
import type { Line, Theme } from '../../../types';
import { createVisualizerRng } from '../visualizerSeedHash';
import { turnShader } from './debris';
import { makeGlyphAtlas } from './glyphAtlas';
import { VERSE_Z } from './journey';
import { REACH, type Outliner } from './outline';
import { commonShader, type Palette } from './palette';
import { LEAD, type Meeting } from './runner';
import { layoutVerse } from './verseLayout';
import { freezeTimeline } from './verseTiming';
import { wordGroups } from './wordGroups';

// The words of one line, cut from the same ice as the debris: thin plates with a ground edge that bend
// what is behind them, and fill with light as they are sung. A piece is a single quad; its fragment
// shader walks the ray on to the glyph's outline, which gives true side walls from any angle.

/** Thickness in em. */
const SLAB = 0.06;
/** Width of the ground edge in em: near half a stroke, so that thin strokes are rounded all the way over. */
const BEVEL = 0.034;

/**
 * How far along a piece is, `since` its moment: it leans towards the runner as it nears, and is swept
 * home in its wake, one movement and never two. The air has all but set: slow to take, quick for a
 * moment, then dragging to a stop that it only creeps up on.
 */
export const driftShader = `
    float drag(float t) { return t <= 0. ? 0. : 1.-exp(-6.2*t*t/(t+.14)); }
    float carried(float since) {
        float swept = since+${(LEAD + 0.1).toFixed(2)};
        return .17*exp(min(0.,swept)/.45)+.83*drag(swept);
    }
`;

type Backdrop = Record<string, THREE.IUniform>;

const letterMaterial = (palette: Palette, behind: Backdrop, outline: THREE.Texture | null) => new THREE.ShaderMaterial({
    uniforms: { ...palette, ...behind, atlas: { value: outline }, age: { value: 0 }, elapsed: { value: 0 }, fade: { value: 1 } },
    blending: THREE.NoBlending,
    side: THREE.DoubleSide,
    vertexShader: turnShader + driftShader + `
        uniform float age, elapsed;
        attribute vec4 cell, place, loose, timing, tint;
        attribute vec2 extent;
        attribute vec3 tilt;
        varying vec2 vEm;
        varying vec3 vEye, vFrom, vBlast, vUpward;
        varying vec4 vTint, vCell;
        varying vec2 vExtent;
        varying float vSung, vSince, vGrown, vDepth, vSeed;
        varying vec3 vWorld, vHeart;
        vec3 pitchYaw(vec3 v) { return turnBy(turnBy(turnBy(v,vec3(0.,0.,1.),tilt.z),vec3(1.,0.,0.),tilt.x),vec3(0.,1.,0.),tilt.y); }
        vec3 unpitchYaw(vec3 v) { return turnBy(turnBy(turnBy(v,vec3(0.,1.,0.),-tilt.y),vec3(1.,0.,0.),-tilt.x),vec3(0.,0.,1.),-tilt.z); }
        void main() {
            float since = elapsed-timing.x;
            vSung = clamp(since/timing.y,0.,1.);
            vSince = since-timing.y;
            // Frost takes hold as the runner goes by, ahead of the voice, and the light then fills it.
            vGrown = clamp((since+${(LEAD + 0.08).toFixed(2)})/.62,0.,1.);
            // Thrown out of the blast and stopped in mid-air, turned any way.
            float flight = min(1.,age);
            float spill = 1.-flight;
            float moved = carried(since);
            float turned = carried(since-.06);
            vec3 axis = normalize(vec3((timing.z-.5)*1.3,(timing.w-.5)*1.3,.75));
            float angle = loose.w*(1.-turned) + spill*spill*(3.+3.*timing.w) + (age-1.)*step(1.,age)*(timing.z-.5)*mix(3.,.8,turned);
            float creep = max(0.,age-1.);
            vec3 rest = mix(loose.xyz,place.xyz,moved);
            // It is swung round a little on the way, not slid along a rule.
            vec2 course = place.xy-loose.xy;
            rest.xy += vec2(-course.y,course.x)*(timing.z-.5)*.7*moved*(1.-moved)*2.;
            rest.z += moved*(1.-moved)*1.6;
            vec3 centre = rest*vec3(vec2(flight),1.)*mix(.06,1.,flight)
                + vec3(rest.xy*.1,.7)*creep + vec3(rest.xy*.5,0.)*creep*creep;
            float kick = sin(3.14159*clamp(since/.42,0.,1.))*step(0.,since);
            float size = place.w*(1.+.04*kick);
            centre.z += kick*.16;
            vEm = position.xy*extent;
            vec3 p = centre+turnBy(pitchYaw(vec3(vEm*size,0.)),axis,angle);
            vec4 world = modelMatrix*vec4(p,1.);
            mat3 toModel = transpose(mat3(modelMatrix));
            vec3 eye = toModel*(cameraPosition-modelMatrix[3].xyz);
            // Ray, light and up in the piece's own frame, in em.
            vEye = unpitchYaw(turnBy(eye-centre,axis,-angle))/size;
            vBlast = unpitchYaw(turnBy(-centre,axis,-angle))/size;
            vUpward = unpitchYaw(turnBy(vec3(0.,1.,0.),axis,-angle));
            vFrom = vec3(vEm,0.);
            vTint = tint;
            vCell = cell;
            vExtent = extent;
            vSeed = timing.w;
            vec4 view = viewMatrix*world;
            vDepth = -view.z;
            vWorld = world.xyz;
            vHeart = modelMatrix[3].xyz;
            gl_Position = projectionMatrix*view;
        }`,
    fragmentShader: commonShader + `
        uniform sampler2D atlas, joined, vapourMap;
        uniform float fade, age, clear;
        varying vec2 vEm, vExtent;
        varying vec3 vEye, vFrom, vBlast, vUpward;
        varying vec4 vTint, vCell;
        varying float vSung, vSince, vGrown, vDepth, vSeed;
        varying vec3 vWorld, vHeart;
        // Distance to the outline in em, negative inside.
        float away(vec2 em, float lod) {
            vec2 k = em/vExtent;
            float d = textureLod(atlas,vCell.xy+clamp(k,-1.,1.)*vCell.zw,lod).r;
            return max(abs(k.x),abs(k.y)) > 1. ? ${REACH.toFixed(2)} : d;
        }
        // Window frost: the plate is shared out among feathers, each with a spine and slanting barbs.
        // x: how white the crystal is here, y: which feather, z: how far from its root.
        vec3 feathers(vec2 p, float soft) {
            vec2 cell = floor(p);
            float nearest = 9.;
            vec2 root = vec2(0.);
            vec2 id = vec2(0.);
            for (int y=-1;y<=1;y++) for (int x=-1;x<=1;x++) {
                vec2 c = cell+vec2(x,y);
                vec2 q = p-c-vec2(hash(c+vSeed*17.),hash(c.yx+vSeed*31.+5.));
                float r = dot(q,q);
                if (r < nearest) { nearest = r; root = q; id = c; }
            }
            float turn = hash(id+vSeed*7.)*6.283;
            vec2 along = vec2(cos(turn),sin(turn));
            float u = dot(root,along);
            float v = dot(root,vec2(-along.y,along.x));
            // No two barbs alike: each has its own length and weight.
            float pitch = (u-abs(v)*.7)*7.+.5*sin(u*9.+turn*3.);
            float own = hash(vec2(floor(pitch),sign(v))+id);
            float barb = 1.-abs(fract(pitch)-.5)*2.;
            float spine = exp(-v*v*420.);
            float white = smoothstep(.35,1.,barb)*(.3+.7*own)*(1.-smoothstep(.2+.5*own,.35+.6*own,abs(v)));
            white = mix(.35,white,soft);
            return vec3(max(white,spine*soft),hash(id+3.7),sqrt(nearest));
        }
        void main() {
            vec3 ray = normalize(vFrom-vEye);
            mat2 perPixel = mat2(dFdx(vEm),dFdy(vEm));
            float pixel = max(1e-4,.5*(length(perPixel[0])+length(perPixel[1])));
            float lod = max(0.,log2(pixel*float(textureSize(atlas,0).x)*vCell.z/vExtent.x));
            float d = away(vEm,lod);
            // It starts where the runner touched the piece and spreads from there, feather by feather.
            vec2 spot = vEm/vExtent;
            float reach = length(spot-vec2(-.5,.5*sin(vSeed*50.)))*.5;
            vec3 frost = feathers(vEm*3.6,1.-smoothstep(.014,.04,pixel));
            float arrival = reach*.7+frost.y*.12+frost.z*.2+(1.-frost.x)*.06;
            float rimed = smoothstep(0.,.1,vGrown*1.12-arrival);
            // Crystals stand out past the cut edge until the light smooths it over.
            vec2 grit = floor(vEm*46.+.35*sin(vEm.yx*90.));
            d -= rimed*(1.-smoothstep(.2,1.,vSung))*.014*pow(hash(grit+vSeed*9.),7.)*(1.-smoothstep(.02,.05,abs(d)));
            float face = clamp(.5-d/pixel,0.,1.);
            float wall = 0.;
            float deepness = 0.;
            vec2 at = vEm;
            if (face < 1.) {
                vec2 slant = ray.xy/max(.12,abs(ray.z))*${SLAB.toFixed(2)};
                float run = length(slant);
                float nearest = d;
                float gone = 0.;
                for (int i=0;i<14;i++) {
                    gone += max(nearest < pixel*.3 ? pixel*.3 : away(vEm+slant*min(1.,gone/run),lod),pixel*.25);
                    if (gone >= run) gone = run;
                    float here = away(vEm+slant*gone/run,lod);
                    if (here < nearest) { nearest = here; at = vEm+slant*gone/run; deepness = gone/run; }
                    if (here < 0. || gone >= run) break;
                }
                wall = clamp(.5-nearest/pixel,0.,1.);
            }
            float solid = max(face,wall);
            // Thinning out as it rushes past the lens.
            float presence = fade*smoothstep(2.8,7.,vDepth)*min(1.,age*5.);
            solid *= presence;
            // The glow behind is held back a little around a lit piece, so that it reads against bright vapour.
            float hush = .32*vSung*presence*(1.-day)*pow(max(0.,1.-max(d,0.)/.13),2.);
            if (max(solid,hush) < .01) discard;
            // Only the ice itself stands in the way of the streak, the sparks and its neighbours.
            gl_FragDepth = solid > .4 ? gl_FragCoord.z : 1.;

            float e = max(.007,pixel);
            vec2 outward = vec2(away(at+vec2(e,0.),lod)-away(at-vec2(e,0.),lod),away(at+vec2(0.,e),lod)-away(at-vec2(0.,e),lod))/(2.*e);
            float front = ray.z > 0. ? -1. : 1.;
            float ground = 1.-clamp(-d/${BEVEL.toFixed(3)},0.,1.);
            // No plate is quite flat: a slight bow lets reflections travel over it.
            vec2 bow = vec2(.16,.22)*at+.03*vec2(sin(at.y*5.+vSeed*40.),sin(at.x*4.+vSeed*23.));
            vec3 flatN = normalize(vec3(outward*ground*1.25+bow,front));
            vec3 N = normalize(mix(vec3(outward,.25*front),flatN,face));
            vec3 L = normalize(vBlast-vec3(at,0.));
            float facing = abs(dot(ray,N));
            float fresnel = .045+.955*pow(1.-facing,5.);

            // What lies behind, bent by the surface and spread into colours where it slopes.
            vec2 uv = gl_FragCoord.xy/vec2(textureSize(joined,0));
            vec4 back = texture2D(joined,uv);
            back.rgb *= 1.-hush;
            float area = perPixel[0].x*perPixel[1].y-perPixel[0].y*perPixel[1].x;
            mat2 toPixel = mat2(perPixel[1].y,-perPixel[0].y,-perPixel[1].x,perPixel[0].x)/(abs(area) < 1e-9 ? 1e-9 : area);
            vec3 seen = vec3(0.);
            vec3 split = vec3(0.);
            for (int i=0;i<6;i++) {
                float w = float(i);
                vec3 bent = refract(ray,N,1./(1.26+.035*w));
                vec2 shift = toPixel*((bent-ray).xy*(.42+.06*w))/vec2(textureSize(joined,0));
                shift *= min(1.,.07/max(1e-4,length(shift)));
                seen += texture2D(joined,uv+shift).rgb*band(w);
                split += surroundings(normalize(bent+N*(.3+.05*w)),L)*band(w);
            }
            vec3 mirror = surroundings(reflect(ray,N),L);

            // The light is quicker: it runs along the cut edges first and wells up inside after them.
            float inside = clamp(-d/.05,0.,1.);
            float front_ = vSung*1.45-.1-reach-inside*.16;
            float frozen = vSung >= 1. ? 1. : smoothstep(0.,.16,front_);
            float frontier = vSung <= 0. || vSung >= 1. ? 0. : exp(-abs(front_)*12.);
            float afterglow = vSung*exp(-max(0.,vSince)*1.5);
            float growing = rimed*(1.-rimed)*4.*step(.001,vGrown)*step(vGrown,.999);

            vec3 body = mix(ink,vTint.rgb,vTint.a);
            float slope = mix(1.,ground,face);
            // The very lip of the edge, where light inside the plate gets out.
            float lip = face*exp(-pow((d+pixel*.9)/max(pixel*.8,.0045),2.));
            float lit = .35+.65*max(0.,dot(normalize(vec3(outward,.3)),normalize(mix(vUpward,L,.45))));
            vec3 clearIce = seen*vec3(.72,.82,.9)+split*(.1+.34*slope)+mirror*(fresnel+.1);
            clearIce += lip*(blaze*.6+split*.8+core*.5)*lit;
            // Filled: bright along the middle of each stroke for reading, still glass towards the edge.
            float height = smoothstep(-.46,.46,at.y+.18*at.x);
            float fill = mix(.93,.3,slope*slope);
            vec3 cold = mix(mix(blaze,core,.66),vec3(1.),max(height,vTint.a));
            vec3 glow = body*cold*mix(.8,.98,height)*(1.+afterglow*.3+pulse*.05);
            vec3 filled = mix(seen*.62+blaze*.1,glow,fill)+(split*.5*slope+mirror*(fresnel*.8+.08))*mix(1.,.45,vTint.a);
            filled += lip*mix(core,body,vTint.a)*lit*.9;
            // On the clear plate the feathers stand out white; once it is lit they are only its grain.
            float glint = pow(.5+.5*sin(hash(grit*1.7)*80.+dot(ray,vec3(60.,45.,0.))+time*.35),24.)*step(.72,hash(grit+.5));
            filled *= 1.+rimed*face*(frost.x-.3)*.13*(1.+1.4*slope);
            filled += rimed*glint*face*mix(core,body,vTint.a*.6)*.6;
            vec3 hoar = mix(mix(vapour,blaze,.35),body,.3+.5*vTint.a);
            clearIce = mix(clearIce,hoar*(.35+.65*frost.x),rimed*face*(.12+.6*frost.x+.25*slope));
            // The sides pass on the light the plate is filled with.
            filled = mix(seen*.45+mix(blaze*.55,body,vTint.a*.7)*(.35+.5*lit)+split*.25,filled,face);
            if (day > .5) {
                clearIce = seen*vec3(.66,.79,.9)+(split-.45)*.3*slope+blaze*lip*.1;
                filled = mix(seen*.5+body*.3,body*(1.+.25*afterglow),mix(1.,.72,slope*slope))+mirror*(fresnel*.35+.02)+blaze*afterglow*.2+rimed*face*frost.x*.06;
            }
            vec3 colour = mix(clearIce,filled,frozen);
            colour += growing*(.15+frost.x)*face*mix(mix(blaze,core,.6)*1.3,blaze*.4,day);
            // The runner's light catches the edges first, and the faces only as it comes close.
            vec3 lamp = passing(vWorld,normalize(cameraPosition-vWorld));
            colour += lamp*(.1+slope*.55)*mix(1.,.4,frozen)*(1.-day*.7);
            colour += mix(core*2.6,blaze*1.2,day)*frontier*mix(.5,1.,face);
            colour *= 1.-.35*(1.-face)*deepness;
            // Seen from behind the blast, the vapour lies in front.
            vec3 sight = vWorld-cameraPosition;
            if (dot(vHeart-cameraPosition,sight) < dot(sight,sight)) {
                vec4 v = texture2D(vapourMap,uv);
                colour = mix(v.rgb,colour,v.a);
            }
            float cover = max(back.a,mix(.35+.5*slope,1.,max(frozen,frontier)));
            gl_FragColor = mix(back,vec4(colour,clear > .5 ? cover : blurOf(vDepth)),solid);
        }`,
});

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
