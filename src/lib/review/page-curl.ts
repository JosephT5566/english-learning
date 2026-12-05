import * as THREE from "three";

export const PAGE_TURN = {
  durationMs: 1100,
  cameraDistanceFactor: 1.9,
  lag: 0.46,
  lagWeightX: 0.6,
  lagWeightY: 0.4,
  belly: 1.0,
  shadow: 0.38,
  highlight: 0.18,
} as const;

// Normalized coordinates run from left to right and from top to bottom.
export function pageTurnVertexDelay(nx: number, nyFromTop: number) {
  const x = Math.min(1, Math.max(0, nx));
  const y = Math.min(1, Math.max(0, nyFromTop));
  return (
    ((1 - x) * PAGE_TURN.lagWeightX + y * PAGE_TURN.lagWeightY) * PAGE_TURN.lag
  );
}

export function pageTurnProgress(t: number, direction: "forward" | "reverse") {
  const clamped = Math.min(1, Math.max(0, t));
  const eased = 1 - (1 - clamped) ** 3;
  return direction === "forward" ? eased : 1 - eased;
}

const VERT = /* glsl */ `
uniform float uProgress;
uniform vec2 uSize;
varying vec2 vUv;
varying float vShade;
void main() {
  vUv = uv;
  vec3 p = position;
  float w = uSize.x;
  float hinge = -0.5 * w;
  float rel = p.x - hinge;
  float lag = ${PAGE_TURN.lag.toFixed(2)};
  // The top-right corner leads as the sheet peels diagonally around the left hinge.
  float nx = clamp((p.x / w) + 0.5, 0.0, 1.0);
  float nyFromTop = clamp(0.5 - (p.y / max(uSize.y, 1.0)), 0.0, 1.0);
  float delay = ((1.0 - nx) * ${PAGE_TURN.lagWeightX.toFixed(2)} + nyFromTop * ${PAGE_TURN.lagWeightY.toFixed(2)}) * lag;
  float local = clamp((uProgress - delay) / (1.0 - lag), 0.0, 1.0);
  local = local * local * (3.0 - 2.0 * local);
  float angle = local * 3.14159265;
  float belly = sin(angle) * rel * (1.0 - rel / max(w, 1.0)) * ${PAGE_TURN.belly.toFixed(2)};
  p.x = hinge + rel * cos(angle);
  p.z = rel * sin(angle) + belly;
  vShade = sin(angle);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`;

const FRAG = /* glsl */ `
uniform sampler2D uFront;
varying vec2 vUv;
varying float vShade;
void main() {
  vec4 front = texture2D(uFront, vUv);
  // Verso is plain paper; the meaning face sits underneath as the page turns left.
  vec4 paper = vec4(0.848, 0.807, 0.711, 1.0);
  vec4 color = gl_FrontFacing ? front : paper;
  float shade = vShade;
  color.rgb *= 1.0 - ${PAGE_TURN.shadow.toFixed(2)} * shade;
  color.rgb += vec3(${PAGE_TURN.highlight.toFixed(2)}) * shade * shade;
  color.a = 1.0;
  gl_FragColor = color;
  #include <colorspace_fragment>
}
`;

export async function playPageTurn(
  canvas: HTMLCanvasElement,
  snapshot: HTMLCanvasElement,
  {
    width,
    height,
    durationMs = PAGE_TURN.durationMs,
    direction = "forward",
    signal,
  }: {
    width: number;
    height: number;
    durationMs?: number;
    direction?: "forward" | "reverse";
    signal?: AbortSignal;
  },
): Promise<void> {
  signal?.throwIfAborted();
  if (width <= 0 || height <= 0)
    throw new Error("The review card has no visible area");
  const duration = Math.max(1, durationMs);

  let renderer: THREE.WebGLRenderer | undefined;
  let texture: THREE.CanvasTexture | undefined;
  let geometry: THREE.PlaneGeometry | undefined;
  let material: THREE.ShaderMaterial | undefined;
  try {
    const view = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
    });
    renderer = view;
    view.debug.onShaderError = () => {
      throw new Error("Could not compile the paper turn shader");
    };
    view.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    view.setSize(width, height, false);
    view.setClearColor(0x000000, 0);

    const scene = new THREE.Scene();
    const distance = width * PAGE_TURN.cameraDistanceFactor;
    const fov = (2 * Math.atan(height / 2 / distance) * 180) / Math.PI;
    const camera = new THREE.PerspectiveCamera(fov, width / height, 1, 6000);
    camera.position.z = distance;

    texture = new THREE.CanvasTexture(snapshot);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    geometry = new THREE.PlaneGeometry(width, height, 80, 32);

    const progress = { value: 0 };
    material = new THREE.ShaderMaterial({
      uniforms: {
        uFront: { value: texture },
        uProgress: progress,
        uSize: { value: new THREE.Vector2(width, height) },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      side: THREE.DoubleSide,
    });
    scene.add(new THREE.Mesh(geometry, material));
    const context = view.getContext();

    await new Promise<void>((resolve, reject) => {
      let frameId = 0;
      function stop() {
        cancelAnimationFrame(frameId);
        signal?.removeEventListener("abort", abort);
        canvas.removeEventListener("webglcontextlost", contextLost);
      }
      function abort() {
        stop();
        reject(signal?.reason);
      }
      function contextLost() {
        stop();
        reject(new Error("Paper turn WebGL context lost"));
      }
      const start = performance.now();
      function frame(now: number) {
        try {
          if (context.isContextLost()) {
            contextLost();
            return;
          }
          const t = (now - start) / duration;
          progress.value = pageTurnProgress(t, direction);
          view.render(scene, camera);
          if (t < 1) frameId = requestAnimationFrame(frame);
          else {
            stop();
            resolve();
          }
        } catch (error) {
          stop();
          reject(error);
        }
      }
      signal?.addEventListener("abort", abort, { once: true });
      canvas.addEventListener("webglcontextlost", contextLost, { once: true });
      frame(start);
    });
  } finally {
    geometry?.dispose();
    material?.dispose();
    texture?.dispose();
    renderer?.dispose();
    renderer?.forceContextLoss();
  }
}
