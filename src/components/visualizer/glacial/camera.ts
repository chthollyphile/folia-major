import * as THREE from 'three';
import { makeCloud } from './cloud';
import { commonShader, type Palette } from './palette';

// Everything between the lit scene and the screen: the vapour, the words that bend it, the broken
// glass that bends both, the lens (depth of field), the sparks it cannot focus on its own, bloom and the grade. Light stays linear until the end.

export const NEAR = 0.2;
export const FAR = 90;
const CLOUD_SHARE = 3;

const vertexShader = `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = vec4(position.xy,0.,1.); }`;

export const createCamera = (renderer: THREE.WebGLRenderer, palette: Palette) => {
    const half = { type: THREE.HalfFloatType, depthBuffer: false } as const;
    const solids = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType) });
    const vapour = new THREE.WebGLRenderTarget(1, 1, half);
    const joined = new THREE.WebGLRenderTarget(1, 1, half);
    const glazed = new THREE.WebGLRenderTarget(1, 1, {
        type: THREE.HalfFloatType, samples: 4, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter,
    });
    const film = new THREE.WebGLRenderTarget(1, 1, half);
    const bloom = new THREE.WebGLRenderTarget(1, 1, { ...half, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    const shared = {
        depthMap: { value: solids.depthTexture },
        clip: { value: new THREE.Vector2(NEAR, FAR) },
        pixels: { value: 1 },
        previousView: { value: new THREE.Matrix4() },
    };
    const lens = {
        clear: { value: 0 },
        rush: { value: 0 },
        vanish: { value: new THREE.Vector2(0.5, 0.5) },
    };
    // Each layer of glass bends the picture as it was before that layer was drawn.
    const behindWords = { ...lens, joined: { value: joined.texture }, vapourMap: { value: vapour.texture } };
    const behind = { ...shared, ...lens, joined: { value: solids.texture }, vapourMap: { value: vapour.texture } };
    const cloud = makeCloud(palette, shared);
    const pass = (uniforms: Record<string, THREE.IUniform>, fragmentShader: string) => new THREE.ShaderMaterial({
        uniforms: { ...palette, ...shared, ...lens, ...uniforms }, vertexShader,
        fragmentShader: commonShader + `
            uniform float clear, rush;
            uniform vec2 clip, vanish;
            varying vec2 vUv;
        ` + fragmentShader,
        depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
    const join = pass({ vapourMap: { value: vapour.texture } }, `
        uniform sampler2D vapourMap;
        void main() {
            // A tent over the neighbouring samples takes the march's grain off the vapour.
            vec2 d = 1./vec2(textureSize(vapourMap,0));
            vec4 v = texture2D(vapourMap,vUv)*.25;
            for (int i=0;i<4;i++) {
                vec2 k = vec2(i < 2 ? 1. : 0.,i < 2 ? 0. : 1.)*(i%2 == 0 ? 1. : -1.);
                vec2 q = vec2(i%2 == 0 ? 1. : -1.,i < 2 ? 1. : -1.);
                v += texture2D(vapourMap,vUv+d*k)*.125+texture2D(vapourMap,vUv+d*q)*.0625;
            }
            vec2 p = vUv-.5;
            vec3 open = mix(deep,air,smoothstep(-.45,.6,p.y+.12*sin(p.x*3.)))*(1.-dot(p,p)*mix(.7,.2,day));
            // Mid-dash one blast is behind and the next still far off: the air itself lights up on the way.
            vec2 off = (vUv-vanish)*vec2(1.5,1.);
            open += mix(blaze,vapour,.3)*pow(rush,.55)*(.075+.17*exp(-dot(off,off)*5.))*(1.-day);
            if (clear > .5) {
                gl_FragColor = vec4(v.rgb,1.-v.a);
                return;
            }
            gl_FragColor = vec4(open*v.a+v.rgb,blurOf(focus.x+2.));
        }`);
    const copy = pass({ joined: { value: null } }, `
        uniform sampler2D joined;
        void main() { gl_FragColor = texture2D(joined,vUv); }`);
    const focus = pass({ joined: { value: glazed.texture } }, `
        uniform sampler2D joined;
        void main() {
            vec4 here = texture2D(joined,vUv);
            if (clear > .5) { gl_FragColor = here; return; }
            vec2 size = vec2(textureSize(joined,0));
            vec2 ratio = vec2(size.y/size.x,1.);
            float turn = hash(gl_FragCoord.xy)*.7;
            vec3 sum = here.rgb;
            float total = 1.;
            // Golden-angle disc. A neighbour counts only if its own blur reaches this far, so sharp letters stay clean.
            // Taps further out are read coarser, so that the gaps between them never show.
            for (int i=1;i<=48;i++) {
                float r = sqrt(float(i)/48.);
                float a = float(i)*2.39996+turn;
                float far = r*.05;
                vec2 at = vUv+vec2(cos(a),sin(a))*ratio*far;
                vec4 tap = textureLod(joined,at,log2(1.+size.y*far*.5));
                float w = smoothstep(far-.003,far+.003,tap.a)*step(.0008,tap.a);
                sum += min(tap.rgb,vec3(6.))*w;
                total += w;
            }
            gl_FragColor = vec4(sum/total,1.);
        }`);
    const extract = pass({ film: { value: film.texture } }, `
        uniform sampler2D film;
        void main() {
            vec2 d = 1./vec2(textureSize(film,0));
            vec3 c = vec3(0.);
            for (int x=-1;x<=1;x+=2) for (int y=-1;y<=1;y+=2) {
                vec3 tap = min(texture2D(film,vUv+d*vec2(x,y)).rgb,vec3(8.));
                float peak = max(tap.r,max(tap.g,tap.b));
                c += tap*max(0.,peak-mix(.72,1.15,day))/max(peak,.001);
            }
            gl_FragColor = vec4(c*.25,1.);
        }`);
    const grade = pass({ film: { value: film.texture }, bloom: { value: bloom.texture } }, `
        uniform sampler2D film, bloom;
        // Straight up to the knee, so a theme's own colours come out as they went in; a soft shoulder above.
        vec3 shoulder(vec3 c) {
            const float k = .62;
            return mix(c,k+(1.-k)*(1.-exp(-(c-k)/(1.-k))),step(k,c));
        }
        void main() {
            vec2 p = vUv-.5;
            vec4 c = texture2D(film,vUv);
            if (rush > .01) {
                // Streaks out of the point being run towards, none at the point itself.
                vec2 away = vUv-vanish;
                vec2 d = away*rush*.16*smoothstep(0.,.5,length(away));
                float j = hash(gl_FragCoord.xy+7.);
                vec4 sum = vec4(0.);
                for (int i=0;i<14;i++) sum += texture2D(film,vUv-d*(float(i)+j)/14.);
                c = mix(c,sum/14.,smoothstep(0.,.25,rush));
            }
            vec3 light = textureLod(bloom,vUv,1.).rgb*.22+textureLod(bloom,vUv,2.5).rgb*.3
                +textureLod(bloom,vUv,4.).rgb*.34+textureLod(bloom,vUv,5.5).rgb*.3;
            c.rgb += light*mix(1.,.5,day);
            if (clear < .5) c.rgb *= 1.-mix(.55,.14,day)*smoothstep(.25,.85,length(p));
            c.rgb = shoulder(max(c.rgb,0.));
            c.rgb = mix(c.rgb*12.92,1.055*pow(max(c.rgb,1e-5),vec3(1./2.4))-.055,step(.0031308,c.rgb));
            c.rgb += (hash(gl_FragCoord.xy+fract(time*7.)*91.)-.5)*mix(.022,.012,day)*c.a;
            gl_FragColor = vec4(c.rgb,clear > .5 ? clamp(max(c.a,max(c.r,max(c.g,c.b))),0.,1.) : 1.);
        }`);
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), join);
    quad.frustumCulled = false;
    const flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const run = (material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) => {
        quad.material = material;
        renderer.setRenderTarget(target);
        renderer.render(quad, flat);
    };
    const targets = [solids, vapour, joined, glazed, film, bloom];
    return {
        shared,
        lens,
        behind,
        behindWords,
        cloud: cloud.state,
        resize(w: number, h: number) {
            shared.pixels.value = h;
            solids.setSize(w, h);
            joined.setSize(w, h);
            glazed.setSize(w, h);
            film.setSize(w, h);
            vapour.setSize(Math.ceil(w / CLOUD_SHARE), Math.ceil(h / CLOUD_SHARE));
            bloom.setSize(Math.ceil(w / 4), Math.ceil(h / 4));
        },
        render(scene: THREE.Scene, glass: THREE.Scene, sparks: THREE.Scene, view: THREE.PerspectiveCamera) {
            renderer.autoClear = true;
            run(cloud.material, vapour);
            run(join, joined);
            copy.uniforms.joined.value = joined.texture;
            run(copy, solids);
            renderer.autoClear = false;
            renderer.render(scene, view);
            renderer.autoClear = true;
            copy.uniforms.joined.value = solids.texture;
            run(copy, glazed);
            renderer.autoClear = false;
            renderer.render(glass, view);
            run(focus, film);
            renderer.setRenderTarget(film);
            renderer.render(sparks, view);
            renderer.autoClear = true;
            run(extract, bloom);
            run(grade, null);
        },
        dispose() {
            for (const target of targets) target.dispose();
            solids.depthTexture?.dispose();
            for (const material of [join, copy, focus, extract, grade]) material.dispose();
            quad.geometry.dispose();
            cloud.dispose();
        },
    };
};
