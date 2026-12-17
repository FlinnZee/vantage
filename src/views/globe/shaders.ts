// Materials for the globe. All of them write their final colour through
// <colorspace_fragment> so the hex values below match the CSS tokens on screen.

import * as THREE from "three";

export const COLORS = {
  stage: new THREE.Color("#131313"),
  core: new THREE.Color("#0d0d0d"),
  coreRim: new THREE.Color("#1a1a1a"),
  landLo: new THREE.Color("#3a3a3a"),
  landHi: new THREE.Color("#5a5a5a"),
  mint: new THREE.Color("#c5fdda"),
  mint2: new THREE.Color("#8fe3b0"),
  mint3: new THREE.Color("#4e8b5f"),
  alarm: new THREE.Color("#ff6b62"),
  grey: new THREE.Color("#9a9a9a"),
  wire: new THREE.Color("#3a3a3a"),
};

/** Instanced rounded squares sitting flat on the sphere, one per land point. */
export function landMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uSize: { value: 0.0135 },
      uLo: { value: COLORS.landLo.clone() },
      uHi: { value: COLORS.landHi.clone() },
      uFocusColor: { value: COLORS.mint3.clone() },
      uFocus: { value: new THREE.Vector3(0, 0, 1) },
      uFocusAmt: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aDir;
      attribute float aShade;
      attribute float aBorn;
      uniform float uTime;
      uniform float uSize;
      uniform vec3 uFocus;
      varying vec2 vUv;
      varying float vShade;
      varying float vFacing;
      varying float vFade;
      varying float vFocus;
      void main() {
        vec3 n = normalize(aDir);
        vec3 up = abs(n.y) > 0.999 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
        vec3 t = normalize(cross(up, n));
        vec3 b = cross(n, t);
        float born = clamp((uTime - aBorn) / 0.9, 0.0, 1.0);
        // new dots rise out of the core as they arrive
        float r = mix(0.965, 1.0, born);
        vec3 p = n * r + (t * position.x + b * position.y) * uSize * mix(0.4, 1.0, born);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vec3 nView = normalize(normalMatrix * n);
        vFacing = dot(nView, normalize(-mv.xyz));
        vFade = born;
        vUv = uv;
        vShade = aShade;
        vFocus = smoothstep(0.9945, 0.99985, dot(n, uFocus));
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uLo;
      uniform vec3 uHi;
      uniform vec3 uFocusColor;
      uniform float uFocusAmt;
      varying vec2 vUv;
      varying float vShade;
      varying float vFacing;
      varying float vFade;
      varying float vFocus;
      float rbox(vec2 p, vec2 b, float r) {
        vec2 q = abs(p) - b + r;
        return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
      }
      void main() {
        if (vFacing < -0.02) discard;
        vec2 p = vUv - 0.5;
        float d = rbox(p, vec2(0.5), 0.16);
        float aa = fwidth(d) * 1.2;
        float shape = 1.0 - smoothstep(-aa, aa, d);
        vec3 col = mix(uLo, uHi, vShade);
        // darker toward the limb so the sphere reads as round without any lighting
        col *= mix(0.55, 1.0, smoothstep(0.0, 0.55, vFacing));
        col = mix(col, uFocusColor, vFocus * uFocusAmt * 0.85);
        float alpha = shape * vFade * smoothstep(-0.02, 0.18, vFacing);
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(col, alpha);
        #include <colorspace_fragment>
      }
    `,
  });
}

/** The dark body of the globe. It hides the far side and gets a faint lift at the rim. */
export function coreMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uCore: { value: COLORS.core.clone() }, uRim: { value: COLORS.coreRim.clone() } },
    vertexShader: /* glsl */ `
      varying float vFacing;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vFacing = dot(normalize(normalMatrix * normal), normalize(-mv.xyz));
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uCore;
      uniform vec3 uRim;
      varying float vFacing;
      void main() {
        vec3 col = mix(uRim, uCore, smoothstep(0.0, 0.7, vFacing));
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
}

/** A faint mint fresnel halo just outside the sphere. */
export function atmosphereMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    // The canvas is see-through and the stage colour comes from CSS behind it.
    // Plain additive blending would also add alpha, turning the halo into an
    // opaque ring darker than the stage; add colour only and leave alpha alone,
    // so the page compositor adds the glow on top of whatever is underneath.
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
    uniforms: { uColor: { value: COLORS.mint3.clone() }, uStrength: { value: 0.03 } },
    vertexShader: /* glsl */ `
      varying float vFacing;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vFacing = dot(normalize(normalMatrix * normal), normalize(-mv.xyz));
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uStrength;
      varying float vFacing;
      void main() {
        // back faces: facing runs from 0 at the outer silhouette toward -1 at the centre;
        // the planet's own edge sits near 0.48, so the halo is brightest there and fades outward
        float f = clamp(-vFacing / 0.48, 0.0, 1.0);
        float glow = pow(f, 2.2);
        gl_FragColor = vec4(uColor * glow * uStrength, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
}

/**
 * The square head of a pin, drawn camera-facing. Mode 0 solid (exact),
 * 1 outline (city), 2 dashed ring (region or country).
 */
export function pinHeadMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uColor: { value: COLORS.grey.clone() },
      uMode: { value: 1 },
      uGlow: { value: 0 },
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
      uniform vec3 uColor;
      uniform float uMode;
      uniform float uGlow;
      uniform float uOpacity;
      varying vec2 vUv;
      float rbox(vec2 p, vec2 b, float r) {
        vec2 q = abs(p) - b + r;
        return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
      }
      void main() {
        vec2 p = vUv - 0.5;
        float aa = fwidth(p.x) * 1.4;
        float box = rbox(p, vec2(0.2), 0.06);
        float a;
        float backing = 0.0;
        if (uMode < 0.5) {
          a = 1.0 - smoothstep(-aa, aa, box);
        } else if (uMode < 1.5) {
          a = 1.0 - smoothstep(-aa, aa, abs(box + 0.028) - 0.028);
          backing = 1.0 - smoothstep(-aa, aa, box);
        } else {
          float r = length(p);
          float ring = 1.0 - smoothstep(-aa, aa, abs(r - 0.25) - 0.024);
          float ang = atan(p.y, p.x) / 6.2831853;
          float dash = smoothstep(0.42, 0.5, abs(fract(ang * 10.0) - 0.5) * 2.0) ;
          dash = 1.0 - dash;
          float dot_ = 1.0 - smoothstep(-aa, aa, rbox(p, vec2(0.055), 0.015));
          a = max(ring * dash, dot_);
          backing = (1.0 - smoothstep(-aa, aa, r - 0.29)) * 0.7;
        }
        float shapeA = max(a, backing * 0.85);
        // soft light around lit pins, only outside the mark itself
        float halo = exp(-max(box, 0.0) * 16.0) * uGlow * 0.3 * (1.0 - shapeA);
        vec3 col = mix(vec3(0.012), uColor, a);
        col = (col * shapeA + uColor * halo) / max(shapeA + halo, 0.001);
        float alpha = min(1.0, shapeA + halo) * uOpacity;
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(col, alpha);
        #include <colorspace_fragment>
      }
    `,
  });
}

/** Two rings spreading out on the surface under the selected pin. */
export function pulseMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uColor: { value: COLORS.mint.clone() }, uTime: { value: 0 }, uOn: { value: 0 }, uStill: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uTime;
      uniform float uOn;
      uniform float uStill;
      varying vec2 vUv;
      void main() {
        float r = length(vUv - 0.5) * 2.0;
        float aa = fwidth(r) * 1.5;
        float a = 0.0;
        for (int k = 0; k < 2; k++) {
          float f = uStill > 0.5 ? 0.55 : fract(uTime / 1.8 + float(k) * 0.5);
          float ring = 1.0 - smoothstep(0.0, aa + 0.012, abs(r - f));
          a += ring * (1.0 - f) * 0.9;
        }
        a *= uOn;
        if (a < 0.01) discard;
        gl_FragColor = vec4(uColor, a);
        #include <colorspace_fragment>
      }
    `,
  });
}

/** Great-circle arcs with a mint dash travelling from the earlier place to the later one. */
export function arcMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uBase: { value: new THREE.Color("#7a7a7a") },
      uMint: { value: COLORS.mint.clone() },
      uStill: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute float aT;
      attribute float aPhase;
      attribute float aLit;
      varying float vT;
      varying float vPhase;
      varying float vLit;
      void main() {
        vT = aT;
        vPhase = aPhase;
        vLit = aLit;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uBase;
      uniform vec3 uMint;
      uniform float uStill;
      varying float vT;
      varying float vPhase;
      varying float vLit;
      void main() {
        float head = uStill > 0.5 ? 0.6 : fract(uTime * 0.24 + vPhase);
        float d = head - vT;
        float tail = (d >= 0.0 && d < 0.2) ? pow(1.0 - d / 0.2, 2.2) : 0.0;
        float ends = smoothstep(0.0, 0.05, vT) * smoothstep(1.0, 0.95, vT);
        vec3 base = mix(uBase, uMint * 0.8, vLit);
        vec3 col = mix(base, uMint, tail);
        float a = (0.5 + vLit * 0.3 + tail) * ends;
        gl_FragColor = vec4(col, min(a, 1.0));
        #include <colorspace_fragment>
      }
    `,
  });
}
