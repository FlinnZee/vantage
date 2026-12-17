// The 3D version of the app's icon tile: a thick rounded slab with the type icon
// and a 1px-style border drawn on its face. Grey is data, mint is lit, red is a
// finding, a dashed border is unverified; same rules as the 2D TypeTile.

import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

export const TILE_DEPTH = 0.26;

let bodyGeo: THREE.BufferGeometry | null = null;
let faceGeo: THREE.PlaneGeometry | null = null;

export function tileGeometries(): { body: THREE.BufferGeometry; face: THREE.PlaneGeometry } {
  bodyGeo ??= new RoundedBoxGeometry(1, 1, TILE_DEPTH, 4, 0.17);
  faceGeo ??= new THREE.PlaneGeometry(1, 1);
  return { body: bodyGeo, face: faceGeo };
}

export const TILE_COLORS = {
  body: new THREE.Color("#1e1e1e"),
  edge: new THREE.Color("#3a3a3a"),
  ink: new THREE.Color("#a6a6a6"),
  mint: new THREE.Color("#c5fdda"),
  mintDeep: new THREE.Color("#4e8b5f"),
  alarm: new THREE.Color("#ff6b62"),
};

export function tileBodyMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: TILE_COLORS.body,
    metalness: 0.55,
    roughness: 0.34,
    envMapIntensity: 0.55,
    transparent: true,
  });
}

export function tileFaceMaterial(map: THREE.Texture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    uniforms: {
      uMap: { value: map },
      uInk: { value: TILE_COLORS.ink.clone() },
      uEdge: { value: TILE_COLORS.edge.clone() },
      uEdgeAlpha: { value: 1 },
      uDashed: { value: 0 },
      uOpacity: { value: 1 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform vec3 uInk;
      uniform vec3 uEdge;
      uniform float uEdgeAlpha;
      uniform float uDashed;
      uniform float uOpacity;
      varying vec2 vUv;
      float rbox(vec2 p, vec2 b, float r) {
        vec2 q = abs(p) - b + r;
        return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
      }
      void main() {
        vec2 p = vUv - 0.5;
        float d = rbox(p, vec2(0.455), 0.13);
        float aa = fwidth(d) * 1.3;
        float e = 1.0 - smoothstep(0.0, aa, abs(d + 0.011) - 0.0065);
        // unverified: dashes along the border, measured along whichever side we are on
        float along = abs(p.x) > abs(p.y) ? p.y : p.x;
        e *= mix(1.0, step(0.45, fract(along * 7.0 + 0.5)), uDashed);
        e *= uEdgeAlpha;
        vec2 iu = (vUv - 0.25) / 0.5;
        float ia = (iu.x >= 0.0 && iu.x <= 1.0 && iu.y >= 0.0 && iu.y <= 1.0) ? texture2D(uMap, iu).a : 0.0;
        float a = ia + e * (1.0 - ia);
        if (a * uOpacity < 0.01) discard;
        vec3 col = (uInk * ia + uEdge * e * (1.0 - ia)) / max(a, 0.001);
        gl_FragColor = vec4(col, a * uOpacity);
        #include <colorspace_fragment>
      }
    `,
  });
}

/** Small square marks: outline with a dark middle, used for joints (unexpanded leads). */
export function jointMaterial(color: THREE.Color): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uColor: { value: color.clone() } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      varying vec2 vUv;
      float rbox(vec2 p, vec2 b, float r) {
        vec2 q = abs(p) - b + r;
        return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
      }
      void main() {
        vec2 p = vUv - 0.5;
        float d = rbox(p, vec2(0.42), 0.12);
        float aa = fwidth(d) * 1.3;
        float inside = 1.0 - smoothstep(-aa, aa, d);
        float ring = 1.0 - smoothstep(0.0, aa, abs(d + 0.06) - 0.06);
        vec3 col = mix(vec3(0.03), uColor, ring);
        if (inside < 0.01) discard;
        gl_FragColor = vec4(col, inside);
        #include <colorspace_fragment>
      }
    `,
  });
}
