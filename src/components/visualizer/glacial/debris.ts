import * as THREE from 'three';
import { createVisualizerRng } from '../visualizerSeedHash';
import { FOV, STAND, VERSE_Z } from './journey';
import { commonShader, type Palette } from './palette';

// Broken glass and ice thrown out from one point. Each splinter keeps the direction it was thrown
// in, so the age of the blast alone says where it is and how far it has turned.

const COUNT = 640;
const LARGE = 130;
const EYE = VERSE_Z + STAND;

/** Whether something here would stand between the camera and the words. */
export const blocksVerse = (x: number, y: number, z: number, radius: number) => {
    if (z < VERSE_Z - 0.8 || z > EYE + 1) return false;
    const near = Math.max(0.1, (EYE - z) / STAND);
    const half = STAND * Math.tan(FOV * Math.PI / 360);
    return Math.abs(x) < half * 1.35 * near + radius * 0.7 && Math.abs(y - 0.3) < half * 0.52 * near + radius * 0.7;
};

/** Directions bunch into a few jets, as a blast through solid ice breaks along its faults. */
export const makeJets = (random: () => number, count: number) => {
    const jets = Array.from({ length: count }, () => new THREE.Vector3(random() - 0.5, (random() - 0.5) * 0.8, random() - 0.5).normalize());
    return (loose: number) => {
        const direction = new THREE.Vector3(random() * 2 - 1, random() * 2 - 1, random() * 2 - 1).normalize();
        return direction.multiplyScalar(loose).add(jets[Math.floor(random() * count)]).normalize();
    };
};

/** A pane with a ground edge: two flat faces and the sloping facets between them, which do the splitting of light. */
const breakPane = (random: () => number, length: number, breadth: number, thickness: number) => {
    const corners = 3 + Math.floor(random() * 4);
    const turn = random() * 6.28;
    const rim = Array.from({ length: corners }, (_, i) => {
        const angle = turn + (i + random() * 0.7) * Math.PI * 2 / corners;
        const radius = 0.6 + random() * 0.55;
        return new THREE.Vector2(Math.cos(angle) * length * radius, Math.sin(angle) * breadth * radius);
    });
    const middle = rim.reduce((sum, p) => sum.add(p), new THREE.Vector2()).divideScalar(corners);
    // The faces are not quite parallel, as in any broken piece.
    const wedge = new THREE.Vector2(random() - 0.5, random() - 0.5).multiplyScalar(0.3 * thickness / length);
    const inset = Math.min(0.3, thickness * 1.5 / breadth);
    const at = (p: THREE.Vector2, side: number) => {
        const q = side ? p.clone().lerp(middle, inset * (side > 0 ? 1 : 0.5)) : p;
        return new THREE.Vector3(q.x, q.y, side * (thickness / 2 + q.dot(wedge)));
    };
    const triangles: { points: THREE.Vector3[]; edges: number[]; ground: number }[] = [];
    rim.forEach((a, i) => {
        const b = rim[(i + 1) % corners];
        for (const side of [1, -1]) {
            const [p, q] = side > 0 ? [a, b] : [b, a];
            const hub = new THREE.Vector3(middle.x, middle.y, side * (thickness / 2 + middle.dot(wedge)));
            triangles.push({ points: [hub, at(p, side), at(q, side)], edges: [1, 0, 0], ground: 0 });
            triangles.push({ points: [at(p, side), at(p, 0), at(q, 0)], edges: [1, 0, 0], ground: 1 });
            triangles.push({ points: [at(p, side), at(q, 0), at(q, side)], edges: [1, 0, 1], ground: 1 });
        }
    });
    return triangles;
};

export const breakIce = (seed: string) => {
    const random = createVisualizerRng(seed);
    const throwOut = makeJets(random, 13);
    const data = { position: [] as number[], normal: [] as number[], centre: [] as number[], spin: [] as number[], facet: [] as number[] };
    const turn = new THREE.Quaternion();
    const face = new THREE.Vector3();
    const side = new THREE.Vector3();
    for (let i = 0; i < COUNT; i++) {
        const large = i < LARGE;
        const size = large ? 0.4 + 1.05 * random() ** 1.7 : 0.03 + 0.36 * random() ** 2.6;
        const place = new THREE.Vector3();
        let free = false;
        for (let attempt = 0; attempt < 30 && !free; attempt++) {
            if (i % 3) place.copy(throwOut(0.4 + random() * 0.9)).multiplyScalar(3.2 + 10 * random());
            // The rest fills what the camera sees from where it stands.
            else place.set((random() - 0.5) * 20, (random() - 0.5) * 12, random() * 20 - 7);
            free = place.length() > 3 + size && !blocksVerse(place.x, place.y, place.z, size)
                && Math.hypot(place.x, place.y, place.z - EYE) > 1.6 + size * 2;
        }
        if (!free) continue;
        const splinter = random() < 0.4;
        const thickness = (splinter ? 0.16 : 0.07) * size + 0.012;
        const triangles = breakPane(random, size, size * (splinter ? 0.16 + random() * 0.14 : 0.5 + random() * 0.45), thickness);
        // Splinters fly point first; panes tumble.
        turn.setFromUnitVectors(new THREE.Vector3(1, 0, 0), place.clone().normalize())
            .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(
                random() * 6.28, (random() - 0.5) * (splinter ? 0.5 : 6.28), (random() - 0.5) * (splinter ? 0.5 : 6.28))));
        const axis = new THREE.Vector3(random() - 0.5, random() - 0.5, random() - 0.5).normalize();
        const speed = (1.2 + random() * 3.5) / (0.45 + size * 1.5);
        for (const { points, edges, ground } of triangles) {
            points.forEach(point => point.applyQuaternion(turn));
            face.subVectors(points[1], points[0]).cross(side.subVectors(points[2], points[0])).normalize();
            points.forEach((point, k) => {
                data.position.push(point.x, point.y, point.z);
                data.normal.push(face.x, face.y, face.z);
                data.centre.push(place.x, place.y, place.z);
                data.spin.push(axis.x, axis.y, axis.z, speed);
                data.facet.push(edges[k], ground, thickness);
            });
        }
    }
    const geometry = new THREE.BufferGeometry();
    for (const [name, width] of [['position', 3], ['normal', 3], ['centre', 3], ['spin', 4], ['facet', 3]] as const) {
        geometry.setAttribute(name, new THREE.Float32BufferAttribute(data[name], width));
    }
    return geometry;
};

/** Rotation about an axis, shared with the letters. */
export const turnShader = `
    vec3 turnBy(vec3 v, vec3 axis, float angle) {
        float c = cos(angle), s = sin(angle);
        return v*c + cross(axis,v)*s + axis*dot(axis,v)*(1.-c);
    }
`;

/** Broken or cut, all clear ice is the same: it bends the picture one band of the spectrum at a time. `vLit` is light from within. */
export const glassShader = commonShader + `
    uniform sampler2D joined, vapourMap, depthMap;
    uniform vec2 clip;
    uniform mat4 projectionMatrix;
    uniform float age, shown, clear;
    varying vec3 vWorld, vNormal, vBlast, vFacet, vBow;
    varying float vDepth, vLit;
    void main() {
        vec2 uv = gl_FragCoord.xy/vec2(textureSize(joined,0));
        float z = texture2D(depthMap,uv).r;
        if (clip.x*clip.y/(clip.y-z*(clip.y-clip.x)) < vDepth) discard;
        vec3 I = normalize(vWorld-cameraPosition);
        // No broken pane is flat: the slight bow is what lets a reflection travel across it.
        vec3 N = normalize(vNormal+vBow*mix(.34,.12,vFacet.y));
        if (dot(N,I) > 0.) N = -N;
        vec3 away = vWorld-vBlast;
        float r = length(away);
        vec3 L = -away/r;
        float facing = max(dot(-I,N),0.);
        float fresnel = .05+.95*pow(max(0.,1.-facing),5.);
        float ground = vFacet.y;
        float light = (1.+pulse*.45)*9./(6.+r*r*.5);
        vec3 seen = vec3(0.);
        vec3 split = vec3(0.);
        // Bending grows with the slope of the facet; the spread between bands grows with it.
        float pull = mix(.10,.5,ground)*(.35+vFacet.z*5.);
        for (int i=0;i<6;i++) {
            float w = float(i);
            float n = 1.27+.032*w*(1.+ground);
            vec3 bent = refract(I,N,1./n);
            vec2 shift = ((viewMatrix*vec4(bent-I,0.)).xy)*pull*(1.+w*.11)*vec2(projectionMatrix[0][0],projectionMatrix[1][1])/max(1.,vDepth);
            vec3 through = texture2D(joined,uv+shift).rgb;
            // Light that has crossed the piece and left by another facet: steeper, so further apart.
            vec3 out_ = normalize(bent+N*(.34+.045*w)*(1.+ground));
            vec3 glint = surroundings(out_,L);
            seen += through*band(w);
            split += glint*band(w);
        }
        vec3 mirror = surroundings(reflect(I,N),L);
        float edge = 1.-smoothstep(0.,max(.02,fwidth(vFacet.x)*1.6),vFacet.x);
        vec3 tone = mix(vec3(.84,.92,.98),vec3(.9,.95,.98),day);
        vec3 colour = seen*tone*mix(.94,.7,ground)+split*mix(.3,.7,ground)*(.3+light*.9);
        colour += mirror*min(1.,fresnel*1.2+.2);
        // A cut edge gathers what runs inside the pane, and throws it out as a narrow spectrum.
        float phase = dot(vWorld,vec3(1.3,2.1,-1.7))*1.1+dot(N,KEY)*3.+facing*4.;
        vec3 rainbow = .5+.5*dispersion*cos(6.283*(phase*.35+vec3(0.,.33,.67)));
        colour += edge*(mix(core,rainbow*1.3,.5))*pow(.5+.5*sin(phase*2.7+vFacet.z*90.),2.)*(.08+.8*light)*mix(.85,.3,day);
        colour += passing(vWorld,N)*(.1+edge*.9+ground*.5)*(1.-day*.6);
        float within = vLit*(.16+ground*.5+edge*1.1);
        // By day light cannot stand out against white vapour; a deeper blue does.
        colour = mix(colour+mix(blaze,core,.35)*within,mix(colour,mix(blaze*.45,ink,.35),min(.85,vLit*.5+within*.9)),day);
        float haze = 1.-exp(-max(0.,vDepth-10.)*.055);
        vec3 back = texture2D(joined,uv).rgb;
        // Behind the heart of the blast the vapour lies in front of the glass.
        vec4 v = texture2D(vapourMap,uv);
        if (dot(vBlast-cameraPosition,I) < dot(vWorld-cameraPosition,I)) colour = mix(v.rgb*.9,colour,v.a);
        float near = smoothstep(.45,1.3,vDepth)*min(1.,age*3.)*(1.-haze*.75)*shown;
        float a = texture2D(joined,uv).a;
        gl_FragColor = vec4(mix(back,colour,near),clear > .5 ? max(a,near*(.16+fresnel+edge*.6+ground*.3)) : mix(a,blurOf(vDepth),smoothstep(0.,.3,near)));
    }`;

/** Drawn over the finished picture, which it bends. */
export const makeDebris = (palette: Palette, behind: Record<string, THREE.IUniform>, geometry: THREE.BufferGeometry) => {
    const material = new THREE.ShaderMaterial({
        uniforms: { ...palette, ...behind, age: { value: 0 }, shown: { value: 1 } },
        blending: THREE.NoBlending,
        side: THREE.DoubleSide,
        vertexShader: turnShader + `
            uniform float age;
            attribute vec3 centre, facet;
            attribute vec4 spin;
            varying vec3 vWorld, vNormal, vBlast, vFacet, vBow;
            varying float vDepth, vLit;
            void main() {
                vLit = 0.;
                float angle = (age-1.)*spin.w;
                vec3 p = centre*age + turnBy(position,spin.xyz,angle)*smoothstep(0.,.25,age);
                vec4 world = modelMatrix*vec4(p,1.);
                vWorld = world.xyz;
                vNormal = mat3(modelMatrix)*turnBy(normal,spin.xyz,angle);
                vBow = mat3(modelMatrix)*turnBy(position,spin.xyz,angle);
                vBlast = modelMatrix[3].xyz;
                vFacet = facet;
                vec4 view = viewMatrix*world;
                vDepth = -view.z;
                gl_Position = projectionMatrix*view;
            }`,
        fragmentShader: glassShader,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    return mesh;
};
