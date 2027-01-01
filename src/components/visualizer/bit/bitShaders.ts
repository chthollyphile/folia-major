// src/components/visualizer/bit/bitShaders.ts
// 比特的 GLSL 源码（WebGL2）：天空与字符流星雨、代码楼体与棱线、黑曜石地面的 PCB 电路与倒影、
// 泛光提取 / 高斯模糊 / ACES 合成，以及合成之后叠上去、按场景深度被楼挡住的像素光团。
// 从 folia-lyrics-demo 的原型原样搬来；sky / bright / blur / composite 共用全屏三角形的 BIT_SKY_VS。

export const BIT_SKY_VS = `#version 300 es
  layout(location=0) in vec2 aPos;
  out vec2 vUv;
  void main() {
    vUv = aPos * 0.5 + 0.5;
    gl_Position = vec4(aPos, 0.9999, 1.0);
  }`;

export const BIT_SKY_FS = `#version 300 es
  precision highp float;
  in vec2 vUv;
  out vec4 fragColor;
  uniform float uTime;
  uniform float uMirror;
  uniform vec3 uSkyTop;
  uniform vec3 uSkyHor;
  uniform vec3 uAccent;
  uniform vec2 uScreenGlowPos;
  uniform sampler2D uAtlas;
  uniform float uAspect;
  uniform vec3 uHot;

  float hash(vec2 p) {
    p = fract(p * vec2(234.34, 435.345));
    p += dot(p, p + 34.23);
    return fract(p.x * p.y);
  }

  // Glyph meteor shower: short streams of characters falling from upper-right to lower-left.
  // 12 independent slots; each fires on most of its cycles (~3-4 streaks on screen at any time).
  // Drawn in the sky pass, so buildings rendered afterwards naturally occlude them.
  vec3 glyphMeteors(vec2 uv) {
    vec3 acc = vec3(0.0);
    vec2 P = vec2(uv.x * uAspect, uv.y);
    vec2 dir = normalize(vec2(-1.0, -0.62));
    for (int i = 0; i < 12; i++) {
      float fi = float(i);
      float period = 3.2 + fract(fi * 0.618) * 2.6;
      float tt = uTime + fi * 1.37;
      float cyc = floor(tt / period);
      float h = hash(vec2(mod(cyc, 1024.0) + 0.5, fi * 7.1 + 1.3));
      float age = tt - cyc * period;
      if (h < 0.12 || age > 2.8) continue;

      // Size doubles as depth: small streaks are dimmer and slower (far), big ones bright and fast (near)
      float depthK = fract(h * 13.7);
      float size = mix(0.018, 0.042, depthK);
      float spacing = size * 1.2;
      vec2 start = vec2(mix(0.45, 1.15, fract(h * 7.3)) * uAspect, 1.06);
      vec2 head = start + dir * age * mix(0.45, 0.85, depthK) * mix(0.9, 1.1, fract(h * 3.1));
      float k = floor(dot(P - head, -dir) / spacing + 0.5);  // glyph index behind the head
      if (k < 0.0 || k > 11.0) continue;

      vec2 local = (P - (head - dir * k * spacing)) / size + 0.5;
      if (any(lessThan(local, vec2(0.0))) || any(greaterThan(local, vec2(1.0)))) continue;
      // Keep hash inputs small enough for fract even after hours of playback.
      float tick = mod(floor(uTime * 12.0 + k * 3.0), 1024.0);
      float gi = floor(hash(vec2(k + fi * 31.0, tick * 0.37 + mod(cyc, 1024.0))) * 64.0);
      vec2 cellUv = clamp((vec2(local.x, 1.0 - local.y) - 0.08) / 0.84, 0.0, 1.0);
      float m = textureLod(uAtlas, (vec2(mod(gi, 8.0), floor(gi / 8.0)) + cellUv) / 8.0, 0.0).r;
      float fade = 1.0 - k / 12.0;
      acc += (k < 0.5 ? uHot * 2.4 : uAccent * (0.5 + 1.3 * fade * fade)) * m * fade * mix(0.45, 1.0, depthK);
    }
    return acc;
  }

  void main() {
    // Horizon sits at y = 0.44 in UV (56% down from top -> leaves bottom 44% wide open for ground & pixel sprites!)
    float hor = 0.44;
    float skyT = uMirror > 0.0
      ? clamp((vUv.y - hor) / (1.0 - hor), 0.0, 1.0)
      : clamp((hor - vUv.y) / hor, 0.0, 1.0);

    // Deep petrol-teal night sky gradient with soft volumetric horizon glow
    vec3 col = mix(uSkyHor, uSkyTop, pow(skyT, 0.62));

    // Subtle atmospheric horizon band right behind the distant skyline
    float band = exp(-pow(skyT * 4.2, 2.0));
    col += uAccent * band * 0.075;

    // Soft glowing mist halo cast by the fixed left holographic terminal screen
    vec2 gPos = uScreenGlowPos;
    if (uMirror < 0.0) gPos.y = hor - (gPos.y - hor);
    vec2 d = (vUv - gPos) * vec2(1.45, 1.0);
    float scrHalo = exp(-dot(d, d) * 6.5);
    col += uAccent * scrHalo * 0.13;

    // Crisp subtle stars / digital sky motes
    vec2 starGrid = floor(vUv * vec2(260.0, 145.0));
    float r = hash(starGrid);
    if (r > 0.992 && skyT > 0.08) {
      float tw = 0.55 + 0.45 * sin(uTime * (1.2 + fract(r * 31.0) * 2.5) + r * 90.0);
      col += mix(uAccent, vec3(0.92, 1.0, 0.96), 0.5) * tw * 0.36 * skyT;
    }

    if (uMirror > 0.0) {
      col += glyphMeteors(vUv) * smoothstep(hor + 0.02, hor + 0.12, vUv.y);
    }

    fragColor = vec4(col, 1.0);
  }`;

export const BIT_BUILDING_VS = `#version 300 es
  layout(location=0) in vec3 aPos;
  layout(location=1) in vec3 aNorm;

  uniform mat4 uProj;
  uniform float uCamY;
  uniform float uMirror;      // +1 normal, -1 planar water reflection
  uniform vec3 uBoxCenter;    // world (x, yBase, z)
  uniform vec3 uBoxSize;      // (w, h, d)
  uniform float uRiseOffset;  // negative while underground, 0 when fully grown

  out vec3 vLocalPos;
  out vec3 vNormUv;
  out vec3 vWorldPos;
  out vec3 vNormal;
  out float vOrigY;

  void main() {
    vec3 scaled = aPos * uBoxSize;
    vec3 wp = vec3(
      uBoxCenter.x + scaled.x,
      uBoxCenter.y + scaled.y + uRiseOffset,
      uBoxCenter.z + scaled.z
    );
    vOrigY = wp.y;
    vLocalPos = scaled; // World-scale local coords -> zero glyph stretching!
    vNormUv = aPos;     // Normalized box coords: x,z in [-0.5..0.5], y in [0..1]
    vNormal = aNorm;

    // Apply mirror for planar reflection pass
    vec3 renderWp = vec3(wp.x, wp.y * uMirror, wp.z);
    vWorldPos = renderWp;

    vec3 camPos = vec3(renderWp.x, renderWp.y - uCamY, renderWp.z);
    gl_Position = uProj * vec4(camPos, 1.0);
  }`;

export const BIT_BUILDING_FS = `#version 300 es
  precision highp float;
  in vec3 vLocalPos;
  in vec3 vNormUv;
  in vec3 vWorldPos;
  in vec3 vNormal;
  in float vOrigY;
  out vec4 fragColor;

  uniform sampler2D uAtlas;
  uniform float uTime;
  uniform float uSeed;
  uniform float uGlyphScale;
  uniform float uDensity;
  uniform vec3 uBoxSize;
  uniform float uEmerging;   // >0 while actively rising out of ground
  uniform float uBeat;
  uniform vec3 uAccent;
  uniform vec3 uHot;
  uniform vec3 uSkyHor;

  float hash21(vec2 p) {
    p = fract(mod(p, 1024.0) * vec2(127.1, 311.7));
    p += dot(p, p + 34.53);
    return fract(p.x * p.y);
  }

  float stoneNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
      mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  void main() {
    // Clip cleanly at the obsidian ground plane y = 0 so monoliths rise cleanly out of the floor!
    if (vOrigY < 0.0) discard;

    vec3 n = abs(vNormal);
    bool isRoof = n.y > 0.5;
    vec2 faceCoord = n.x > 0.5 ? vec2(vLocalPos.z, vLocalPos.y) : vec2(vLocalPos.x, vLocalPos.y);

    // Chiseled dark obsidian stone body (subtle mineral sheen so blocks feel like real dark stone monoliths!)
    float grain = stoneNoise(faceCoord * 0.85 + uSeed) * 0.65 + stoneNoise(faceCoord * 2.4 + uSeed * 1.7) * 0.35;
    float faceLight = isRoof ? 0.52 : (n.x > 0.5 ? 0.36 : 0.78);
    vec3 col = mix(vec3(0.005, 0.015, 0.017), uSkyHor * 0.32, grain * faceLight * 0.55);

    // Face shading so the block reads as a solid: camera-facing front lighter, flank darker (roof is lit below)
    col += uSkyHor * (isRoof ? 0.0 : (n.x > 0.5 ? 0.02 : 0.10));

    // Architectural trim (all widths in world units, clamped to >= ~1px far away):
    //  - hairline vertical corners that fade out toward the ground
    //  - bright L-shaped corner brackets at the top (HUD viewfinder style)
    //  - a "crown": rim line + a parallel inset line wrapping the top of the tower
    //  - floor-height tick marks on the corners, and a light pulse climbing the corners now and then
    float horizEdge = n.x > 0.5 ? abs(vNormUv.z) : abs(vNormUv.x);
    vec3 halfSize = uBoxSize * 0.5;
    float H = uBoxSize.y;
    float yN = clamp(vLocalPos.y / H, 0.0, 1.0);
    // Two in-plane distances: on walls a = to vertical corner, b = to top edge; on the roof a/b = to the x/z rims
    float aD = isRoof ? halfSize.x - abs(vLocalPos.x) : (n.x > 0.5 ? halfSize.z - abs(vLocalPos.z) : halfSize.x - abs(vLocalPos.x));
    float bD = isRoof ? halfSize.z - abs(vLocalPos.z) : H - vLocalPos.y;
    float fwA = fwidth(aD), fwB = fwidth(bD);
    float wHa = max(0.04, fwA * 0.5), wHb = max(0.04, fwB * 0.5);
    float wBa = max(0.12, fwA * 0.9), wBb = max(0.12, fwB * 0.9);
    float lineA = 1.0 - smoothstep(wHa, wHa + fwA, aD);
    float lineB = 1.0 - smoothstep(wHb, wHb + fwB, bD);
    float brA = 1.0 - smoothstep(wBa, wBa + fwA, aD);
    float brB = 1.0 - smoothstep(wBb, wBb + fwB, bD);

    float armLen = min(2.6, H * 0.18);
    float bracket = max(brA * step(bD, armLen), brB * step(aD, armLen));

    float hair = isRoof ? max(lineA, lineB) * 0.5 : max(lineA * (0.06 + 0.44 * yN * yN), lineB * 0.5);

    float crownD = isRoof ? abs(min(aD, bD) - 0.55) : abs(bD - 0.55);
    float fwC = fwidth(crownD);
    float crown = (1.0 - smoothstep(max(0.035, fwC * 0.5), max(0.035, fwC * 0.5) + fwC, crownD)) * 0.5;

    float tickY = abs(mod(vLocalPos.y + 1.1, 2.2) - 1.1);
    float fwT = fwidth(tickY);
    float ticks = isRoof ? 0.0 : (1.0 - smoothstep(0.035, 0.035 + fwT, tickY)) * step(aD, 0.42) * step(armLen + 0.6, bD) * 0.45 * yN;

    float pulseY = fract(uTime * 0.07 + uSeed * 0.173) * H * 1.6;   // ~40% of the cycle it is off-tower
    float pulse = isRoof ? 0.0 : brA * exp(-abs(vLocalPos.y - pulseY) * 0.9) * 1.3;

    vec3 trimHot = mix(uAccent, uHot, 0.55);
    vec3 edgeEmit = uAccent * (hair + crown + ticks) + trimHot * (bracket * 1.05 + pulse);

    vec3 glyphEmit = vec3(0.0);
    if (!isRoof) {
      // Keep characters cleanly inset slightly inside the stone corners so glyphs never slice awkwardly
      float cornerMargin = step(horizEdge, 0.455) * step(vNormUv.y, 0.965);

      vec2 cellSpace = faceCoord * uGlyphScale;
      vec2 cellId = floor(cellSpace);
      vec2 cellUv = fract(cellSpace);

      // Per-column falling code speed & phase
      float colHash = hash21(vec2(cellId.x + uSeed * 1.7, uSeed * 0.37));
      float colSpeed = 1.4 + colHash * 3.2;
      float drop = fract((cellId.y * 0.055) + uTime * colSpeed * 0.075 + colHash * 17.0);

      float cluster = hash21(floor(cellId * vec2(0.5, 0.35)) + uSeed);
      float cellRand = hash21(cellId + vec2(uSeed * 3.1, uSeed * 1.3));
      float activeCell = step(1.0 - uDensity * (0.68 + 0.48 * cluster), cellRand) * cornerMargin;

      float charStep = floor(uTime * (0.65 + colHash * 1.6) + cellRand * 19.0);
      float glyphIdx = floor(hash21(cellId + mod(charStep, 2048.0) * 0.13) * 64.0);
      vec2 atlasCell = vec2(mod(glyphIdx, 8.0), floor(glyphIdx / 8.0));
      vec2 paddedUv = clamp((cellUv - 0.08) / 0.84, 0.0, 1.0);
      vec2 atlasUv = (atlasCell + paddedUv) / 8.0;

      float mask = texture(uAtlas, atlasUv).r;
      float borderCut = step(0.06, cellUv.x) * step(cellUv.x, 0.94) * step(0.06, cellUv.y) * step(cellUv.y, 0.94);
      mask *= borderCut;

      float isHot = smoothstep(0.87, 0.99, drop) * step(0.35, cellRand);
      float twinkle = 0.75 + 0.25 * sin(uTime * (2.2 + cellRand * 4.5) + cellRand * 40.0);

      // Crisp 3D front-vs-side block shading so rectangular stone volume pops immediately
      float faceShade = n.x > 0.5 ? 0.48 : 1.0;
      float hGlow = 0.74 + 0.32 * smoothstep(0.0, 14.0, vOrigY);

      vec3 glyphCol = mix(uAccent * 0.88, uHot * 1.32, clamp(isHot * 0.88 + cellRand * 0.30, 0.0, 1.0));
      float intensity = mask * activeCell * twinkle * faceShade * hGlow * (0.85 + uBeat * 0.18);
      intensity += mask * activeCell * isHot * faceShade * 0.92;

      glyphEmit = glyphCol * intensity;
    } else {
      // Flat chiseled dark obsidian rooftop catching subtle night sky glow
      col += uSkyHor * (0.18 + 0.14 * grain);
    }
    glyphEmit += edgeEmit;  // edges are emissive too, so they survive the distance haze like glyphs

    // Soft subtle emergence seam right at floor contact while rising/sinking (gentle, never flashing!)
    if (uEmerging > 0.01) {
      float seam = exp(-vOrigY * 1.8) * uEmerging;
      col += mix(uAccent, uHot, 0.35) * seam * 0.55;
    }

    // Exponential distance fog tuned for distant skyline (z = -86..-188)
    float dist = length(vWorldPos - vec3(0.0, 6.2, 0.0));
    float fog = 1.0 - exp(-pow(dist * 0.0056, 2.0));
    float fogAmt = clamp(fog, 0.0, 0.86);
    col = mix(col, uSkyHor * 0.78, fogAmt);
    // Glyphs are emissive: let them punch through the haze much more than the stone body
    col += glyphEmit * (1.0 - 0.5 * fogAmt);

    fragColor = vec4(col, 1.0);
  }`;

export const BIT_GROUND_VS = `#version 300 es
  layout(location=0) in vec3 aPos;
  uniform mat4 uProj;
  uniform float uCamY;
  out vec3 vWorldPos;
  void main() {
    vWorldPos = aPos;
    vec3 camPos = vec3(aPos.x, aPos.y - uCamY, aPos.z);
    gl_Position = uProj * vec4(camPos, 1.0);
  }`;

export const BIT_GROUND_FS = `#version 300 es
  precision highp float;
  in vec3 vWorldPos;
  out vec4 fragColor;

  uniform sampler2D uReflTex;
  uniform vec2 uRes;
  uniform float uTime;
  uniform vec2 uCamXZ;
  uniform float uCamY;
  uniform float uWaveStrength; // Controls etched circuit trace brightness
  uniform vec3 uAccent;
  uniform vec3 uHot;
  uniform vec3 uSkyHor;
  uniform vec3 uWaterTint;
  uniform vec2 uScreenBase;

  float hash21(vec2 p) {
    p = fract(mod(p, 1024.0) * vec2(127.1, 311.7));
    p += dot(p, p + 34.53);
    return fract(p.x * p.y);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash21(i + vec2(0.0, 0.0)), hash21(i + vec2(1.0, 0.0)), u.x),
      mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  // Ridged obsidian basalt mineral surface (rough stone veins + smooth glossy dark facets)
  float obsidianHeight(vec2 p) {
    float h = 0.0;
    float n1 = noise(p * 0.24);
    float n2 = noise(p * 0.68 + 13.7);
    float n3 = noise(p * 1.90 + 41.2);
    // Ridged facets give genuine chiseled obsidian / volcanic glass texture (NOT watery sine waves!)
    h += (1.0 - abs(n1 * 2.0 - 1.0)) * 0.52;
    h += (1.0 - abs(n2 * 2.0 - 1.0)) * 0.30;
    h += n3 * 0.18;
    return h;
  }

  float sdSeg(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
    return length(pa - ba * h);
  }

  float sdBox(vec2 p, vec2 b) {
    vec2 d = abs(p) - b;
    return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
  }

  // 1 if the shared cell edge identified by 'id' carries a trace bus. Both neighbouring cells
  // evaluate the same edge id, which is what makes traces continuous across cells.
  float edgeOn(vec2 id, float salt) {
    return step(0.45, hash21(id + vec2(salt, salt * 1.73)));
  }

  const float PCB_LANE = 0.16;  // spacing between the 3 parallel lanes of a bus (cell units)
  const float PCB_W = 0.026;    // trace half-width
  const float PCB_R = 0.06;     // via pad radius

  // Bus entering from the +X edge that ends in a row of staggered via pads (canonical frame).
  void pcbStub(vec2 qs, float aa, inout float dTrace, inout float via) {
    for (int i = 0; i < 3; i++) {
      float o = (float(i) - 1.0) * PCB_LANE;
      float e = (i == 1) ? 0.27 : 0.37;
      dTrace = min(dTrace, sdSeg(qs, vec2(0.5, o), vec2(e + PCB_R, o)));
      float dP = length(qs - vec2(e, o));
      via = max(via, (1.0 - smoothstep(PCB_R, PCB_R + aa, dP)) * smoothstep(PCB_R * 0.42, PCB_R * 0.42 + aa, dP));
    }
  }

  // Procedural PCB. Each cell routes its active edges as: straight 3-lane runs (which carry data
  // pulses), concentric 45-degree chamfered bends, or via-terminated stubs. Empty cells may hold
  // an IC footprint. Returns (static copper glow, travelling data pulse).
  vec2 circuitPattern(vec2 p, float distFade) {
    const float CELL = 3.2;   // world units per routing cell
    vec2 g = p / CELL;
    vec2 c = floor(g);
    vec2 q = fract(g) - 0.5;
    float aa = max(0.004, length(fwidth(g)) * 0.9);  // derivatives taken before any branching

    float eE = edgeOn(c + vec2(1.0, 0.0), 3.1);
    float eW = edgeOn(c, 3.1);
    float eN = edgeOn(c + vec2(0.0, 1.0), 7.9);
    float eS = edgeOn(c, 7.9);
    float n = eE + eW + eN + eS;
    float sel = hash21(c + 41.7);

    bool runH = eE > 0.5 && eW > 0.5 && (n < 3.5 || sel < 0.5);
    bool runV = eN > 0.5 && eS > 0.5 && !runH;
    bool bend = n > 1.5 && n < 2.5 && !runH && !runV;

    float dTrace = 1e3;
    float via = 0.0;
    float pulse = 0.0;
    float chip = 0.0;

    // Straight runs + data pulses travelling along each lane
    if (runH || runV) {
      for (int i = 0; i < 3; i++) {
        float o = (float(i) - 1.0) * PCB_LANE;
        float dl = runH ? abs(q.y - o) : abs(q.x - o);
        dTrace = min(dTrace, dl);
        float lh = hash21(vec2(runH ? c.y : c.x, float(i)) + (runH ? 5.3 : 17.9));
        float dir = lh > 0.5 ? 1.0 : -1.0;
        float coord = runH ? p.x : p.y;
        float wave = pow(max(0.0, sin(coord * 0.35 * dir - uTime * (2.0 + lh * 2.5) + lh * 31.0)), 24.0);
        pulse = max(pulse, (1.0 - smoothstep(PCB_W, PCB_W + aa, dl)) * wave);
      }
    }

    // Concentric chamfered bend between two adjacent edges (canonical: +X edge to +Y edge)
    if (bend) {
      vec2 qc = q * vec2(eE > 0.5 ? 1.0 : -1.0, eN > 0.5 ? 1.0 : -1.0);
      for (int i = 0; i < 3; i++) {
        float o = (float(i) - 1.0) * PCB_LANE;
        float a = 0.12 + o * 0.41421;  // keeps the 45-degree segments evenly spaced
        dTrace = min(dTrace, sdSeg(qc, vec2(0.5, o), vec2(a, o)));
        dTrace = min(dTrace, sdSeg(qc, vec2(a, o), vec2(o, a)));
        dTrace = min(dTrace, sdSeg(qc, vec2(o, a), vec2(o, 0.5)));
      }
    }

    // Remaining active edges end in via pads
    if (!bend) {
      if (eE > 0.5 && !runH) pcbStub(q, aa, dTrace, via);
      if (eW > 0.5 && !runH) pcbStub(-q, aa, dTrace, via);
      if (eN > 0.5 && !runV) pcbStub(vec2(q.y, -q.x), aa, dTrace, via);
      if (eS > 0.5 && !runV) pcbStub(vec2(-q.y, q.x), aa, dTrace, via);
    }

    // Unrouted cells: IC footprint (outline, two rows of pins, pin-1 marker)
    if (n < 0.5 && sel > 0.3) {
      vec2 chipQ = hash21(c + 9.1) > 0.5 ? q : q.yx;
      float body = sdBox(chipQ, vec2(0.27, 0.15));
      chip = (1.0 - smoothstep(PCB_W * 0.7, PCB_W * 0.7 + aa, abs(body))) * 0.75;
      chip += (1.0 - smoothstep(0.0, aa, body)) * 0.10;
      for (int k = 0; k < 6; k++) {
        float x = -0.225 + float(k) * 0.09;
        float pin = min(sdBox(chipQ - vec2(x, 0.205), vec2(0.022, 0.035)),
                        sdBox(chipQ - vec2(x, -0.205), vec2(0.022, 0.035)));
        chip = max(chip, 1.0 - smoothstep(0.0, aa, pin));
      }
      chip = max(chip, (1.0 - smoothstep(0.025, 0.025 + aa, length(chipQ - vec2(-0.2, 0.08)))) * 0.8);
    }

    float copper = 1.0 - smoothstep(PCB_W, PCB_W + aa, dTrace);
    float baseCircuit = clamp(copper * 0.62 + via * 0.95 + chip, 0.0, 1.0) * distFade;
    return vec2(baseCircuit, pulse * distFade);
  }

  void main() {
    vec2 screenUv = gl_FragCoord.xy / uRes;
    // World-anchored obsidian slab coords moving smoothly with the camera
    vec2 wp = vec2(vWorldPos.x + uCamXZ.x, vWorldPos.z - uCamXZ.y);
    float dist = length(vWorldPos - vec3(0.0, uCamY, 0.0));

    // Obsidian rock micro-normal (static relative to the stone floor -> feels SOLID, not liquid!)
    float eps = 0.20;
    float hC = obsidianHeight(wp);
    float hX = obsidianHeight(wp + vec2(eps, 0.0));
    float hZ = obsidianHeight(wp + vec2(0.0, eps));
    vec3 N = normalize(vec3((hC - hX) * 0.58 / eps, 1.0, (hC - hZ) * 0.58 / eps));

    vec3 V = normalize(vec3(0.0, uCamY, 0.0) - vWorldPos);
    float NoV = max(dot(N, V), 0.0);
    // Glossy polished obsidian patches vs matte basalt troughs
    float polish = smoothstep(0.32, 0.78, hC);
    float fresnel = (0.18 + 0.72 * pow(1.0 - NoV, 2.6)) * (0.55 + 0.45 * polish);

    // Soft rough-obsidian GGX specular reflection (heavily blurred in reflFBO, NO sharp mirror-lake copy!)
    float distDamp = clamp(24.0 / (dist + 12.0), 0.14, 0.72);
    vec2 distort = vec2(N.x * 0.012, N.z * 0.008) * distDamp;
    vec2 rUv = clamp(screenUv + distort, vec2(0.004), vec2(0.996));
    vec3 refl = texture(uReflTex, rUv).rgb;

    // Reflections hug the distant skyline base softly and dissipate across the rough obsidian foreground
    float reflContact = exp(-max(0.0, 0.44 - screenUv.y) * 7.5);
    float reflStrength = clamp(fresnel * (0.28 + 0.48 * polish) * (0.22 + 0.78 * reflContact), 0.04, 0.54);

    // Deep matte-glossy volcanic obsidian base color
    vec3 obsidianBase = mix(vec3(0.007, 0.017, 0.019), uWaterTint * 0.68, polish * 0.82);

    // Specular grazing highlights on obsidian facets catching skyline & grounded left screen glow
    vec3 L1 = normalize(vec3(0.25, 0.28, -0.92));
    float spec1 = pow(max(dot(N, normalize(L1 + V)), 0.0), 22.0) * (0.4 + 0.6 * polish);

    vec3 L2 = normalize(vec3(-12.0, 5.5, -22.0) - vWorldPos);
    float spec2 = pow(max(dot(N, normalize(L2 + V)), 0.0), 14.0) * (0.5 + 0.5 * polish);

    // Grounded glow pool & live circuit-illumination zone directly beneath the left holographic screen
    vec2 dScr = (screenUv - uScreenBase) * vec2(0.95, 2.9);
    float scrPool = exp(-dot(dScr, dScr) * 6.2);

    // Inlaid glowing PCB circuit traces + moving data pulses (cleanly distance-faded)
    float circuitFade = 1.0 - smoothstep(22.0, 100.0, dist);
    vec2 circ = circuitPattern(wp, circuitFade);
    float circAmt = uWaveStrength;

    vec3 col = mix(obsidianBase, refl * 1.15, reflStrength);
    col += mix(uAccent, uHot, 0.2) * spec1 * 0.22;
    col += mix(uAccent, uHot, 0.4) * spec2 * 0.34;
    col += uAccent * scrPool * (0.20 + 0.16 * polish);

    // Circuits directly underneath the gliding screen light up dynamically as the obsidian floor passes!
    col += uAccent * circ.x * (0.30 + scrPool * 0.85) * circAmt;
    col += mix(uAccent, uHot, 0.72) * circ.y * (1.15 + scrPool * 0.9) * circAmt;

    // Blend seamlessly into distant petrol-teal horizon mist
    float fog = 1.0 - exp(-pow(dist * 0.0068, 2.0));
    col = mix(col, uSkyHor * 0.90, clamp(fog, 0.0, 0.96));

    fragColor = vec4(col, 1.0);
  }`;

export const BIT_BRIGHT_FS = `#version 300 es
  precision highp float;
  in vec2 vUv;
  out vec4 fragColor;
  uniform sampler2D uTex;
  void main() {
    vec3 c = texture(uTex, vUv).rgb;
    float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
    float soft = smoothstep(0.26, 0.92, lum);
    fragColor = vec4(c * soft, 1.0);
  }`;

export const BIT_BLUR_FS = `#version 300 es
  precision highp float;
  in vec2 vUv;
  out vec4 fragColor;
  uniform sampler2D uTex;
  uniform vec2 uDir;
  void main() {
    vec3 sum = texture(uTex, vUv).rgb * 0.227027;
    sum += texture(uTex, vUv + uDir * 1.384615).rgb * 0.316216;
    sum += texture(uTex, vUv - uDir * 1.384615).rgb * 0.316216;
    sum += texture(uTex, vUv + uDir * 3.230769).rgb * 0.070270;
    sum += texture(uTex, vUv - uDir * 3.230769).rgb * 0.070270;
    fragColor = vec4(sum, 1.0);
  }`;

export const BIT_COMPOSITE_FS = `#version 300 es
  precision highp float;
  in vec2 vUv;
  out vec4 fragColor;
  uniform sampler2D uScene;
  uniform sampler2D uBloom;
  uniform float uBloomStrength;
  uniform float uTime;

  vec3 acesFilm(vec3 x) {
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  }

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
  }

  void main() {
    vec3 scene = texture(uScene, vUv).rgb;
    vec3 bloom = texture(uBloom, vUv).rgb;
    vec3 col = scene + bloom * (0.95 * uBloomStrength);

    // ACES filmic tone curve for rich deep blacks & luminous mint-white highlights
    col = acesFilm(col * 1.08);

    // Gentle cinematic vignette (keeps foreground ground clearly visible!)
    vec2 d = vUv - vec2(0.5, 0.52);
    float vig = 1.0 - dot(d, d) * 0.38;
    col *= clamp(vig, 0.65, 1.0);

    // Ultra-fine film grain to eliminate gradient banding in dark teal sky
    float g = (hash(vUv * 900.0 + fract(uTime)) - 0.5) * 0.018;
    col += g;

    fragColor = vec4(col, 1.0);
  }`;

export const BIT_ORB_VS = `#version 300 es
  layout(location=0) in vec2 aPos;
  uniform mat4 uProj;
  uniform vec3 uCenter;  // view space (camera has no rotation, so view-xy offsets face the camera)
  uniform float uSize;   // half-extent of the sprite quad
  out vec2 vUv;
  void main() {
    vUv = aPos;
    gl_Position = uProj * vec4(uCenter + vec3(aPos * uSize, 0.0), 1.0);
  }`;

export const BIT_ORB_FS = `#version 300 es
  precision highp float;
  in vec2 vUv;
  out vec4 fragColor;
  uniform float uTime;
  uniform float uPhase;
  uniform float uSpeed;  // 0..1 cruise speed (contrail length), 0 when paused
  uniform sampler2D uDepth;   // scene depth, for the post-composite overlay
  uniform float uUseDepth;    // 1 = overlay mode: discard where the city is in front
  uniform vec3 uAccent;
  uniform vec3 uHot;
  // Same look as the original 2D canvas orb: soft halo, 9x9 shimmering pixel disc, faint
  // contrail streaming lower-left. Composited source-over in-shader, output premultiplied.
  void main() {
    if (uUseDepth > 0.5 && gl_FragCoord.z > texelFetch(uDepth, ivec2(gl_FragCoord.xy), 0).r) discard;
    vec2 p = vUv * 5.2;          // radius units; quad spans 5.2 r so the contrail fits
    vec2 q = vec2(p.x, -p.y);    // canvas orientation (y down) to match the original
    vec3 c = vec3(0.0);
    float A = 0.0;

    // 8-bit trail: a dotted line of square pixels (same size as the disc's pixels) streaming
    // lower-left, fading out. Longer while cruising fast; hidden when paused.
    if (uSpeed > 0.05) {
      vec2 dirT = normalize(vec2(-1.0, 0.44));
      float nPix = 3.0 + floor(4.0 * uSpeed);
      for (int j = 0; j < 7; j++) {
        float fj = float(j);
        if (fj >= nPix) break;
        vec2 ctr = dirT * (1.35 + fj * 0.5);
        ctr = (floor(ctr / 0.25) + 0.5) * 0.25;               // snap to the disc's pixel grid
        vec2 dq = abs(q - ctr);
        if (max(dq.x, dq.y) < 0.1025) {
          float a = 0.62 * (1.0 - fj / nPix) * (0.8 + 0.2 * sin(uTime * 9.0 + fj * 1.7 + uPhase));
          c = c * (1.0 - a) + uAccent * a; A = A + a * (1.0 - A);
        }
      }
    }

    // Halo: radial gradient 0.34 @0.2r -> 0.10 @1.2r -> 0 @2.2r
    float rr = length(q);
    float ha = (rr < 1.2 ? mix(0.34, 0.10, clamp((rr - 0.2) / 1.0, 0.0, 1.0)) : mix(0.10, 0.0, clamp((rr - 1.2) / 1.0, 0.0, 1.0)));
    c = c * (1.0 - ha) + uAccent * ha; A = A + ha * (1.0 - A);

    // Pixel disc: cells at -r + k*step (step = r/4), dist measured at the cell corner, 1-px gap
    vec2 k = floor((q + 1.0) / 0.25);
    vec2 corner = -1.0 + k * 0.25;
    vec2 f = fract((q + 1.0) / 0.25);
    float dist = length(corner);
    if (all(greaterThanEqual(k, vec2(0.0))) && all(lessThanEqual(k, vec2(8.0))) && dist <= 1.0 && f.x < 0.82 && f.y < 0.82) {
      float shimmer = 0.45 + 0.55 * sin(k.x * 0.95 + k.y * 0.74 + uTime * 3.2 + uPhase);
      float coreBoost = dist < 0.45 ? 0.85 : (1.0 - dist * 0.65);
      if (shimmer > 0.82 && dist < 0.72) { c = uHot; A = 1.0; }
      else {
        float a = coreBoost * shimmer * 0.68;
        c = c * (1.0 - a) + uAccent * a; A = A + a * (1.0 - A);
      }
    }
    if (A < 0.002) discard;
    fragColor = vec4(c, A);
  }`;
