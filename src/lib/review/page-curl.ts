import * as THREE from "three";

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
  float lag = 0.34;
  // Right edge leads so the sheet bends instead of spinning as a rigid card.
  float nx = clamp((p.x / w) + 0.5, 0.0, 1.0);
  float local = clamp((uProgress - (1.0 - nx) * lag) / (1.0 - lag), 0.0, 1.0);
  local = local * local * (3.0 - 2.0 * local);
  float angle = local * 3.14159265;
  float belly = sin(angle) * rel * (1.0 - rel / max(w, 1.0)) * 0.62;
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
  color.rgb *= 1.0 - 0.22 * shade;
  color.rgb += vec3(0.10) * shade * shade;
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
    durationMs = 900,
    signal,
  }: {
    width: number;
    height: number;
    durationMs?: number;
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
    const distance = width * 2.6;
    const fov = (2 * Math.atan(height / 2 / distance) * 180) / Math.PI;
    const camera = new THREE.PerspectiveCamera(fov, width / height, 1, 6000);
    camera.position.z = distance;

    texture = new THREE.CanvasTexture(snapshot);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    geometry = new THREE.PlaneGeometry(width, height, 80, 8);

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
          const t = Math.min(1, Math.max(0, (now - start) / duration));
          progress.value = t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2;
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
