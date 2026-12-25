import { WEATHER_SIZE, type WeatherKind } from './weatherTexture';

// The ZitroStats replay viewer uses three independently moving copies of a seamless tile.
// Velocities are world units per Soldat tick. Wind is [x amplitude, period, y amplitude, period].
interface Layer {
  scale: number;
  dx: number;
  dy: number;
  opacity: number;
  wind?: [number, number, number, number];
}
const LAYERS: Record<WeatherKind, Layer[]> = {
  1: [
    { scale: 1, dx: 1, dy: 12.5, opacity: 1 },
    { scale: 0.83, dx: 0.9, dy: 11.2, opacity: 0.8 },
    { scale: 0.69, dx: 0.8, dy: 10, opacity: 0.6 },
  ],
  2: [
    { scale: 1, dx: 9.6, dy: 7.6, opacity: 1, wind: [34, 260, 10, 150] },
    { scale: 0.84, dx: 8.8, dy: 7, opacity: 0.8, wind: [30, 230, 9, 170] },
    { scale: 0.71, dx: 8.2, dy: 6.4, opacity: 0.65, wind: [26, 210, 8, 190] },
  ],
  3: [
    { scale: 1, dx: 0.95, dy: 2.8, opacity: 1, wind: [12, 200, 0, 1] },
    { scale: 0.8, dx: 0.8, dy: 2.3, opacity: 0.85, wind: [9, 250, 0, 1] },
    { scale: 0.62, dx: 0.62, dy: 1.8, opacity: 0.7, wind: [7, 170, 0, 1] },
  ],
};

export class WeatherFrame {
  readonly center = new Float32Array(6);
  readonly axes = new Float32Array(9);
  readonly opacity = new Float32Array(3);
  private lastX = 0;
  private lastY = 0;
  private offsetX = 0;
  private offsetY = 0;

  constructor(readonly kind: WeatherKind, readonly pixels: Uint8ClampedArray) {}

  update(camera: { centerX: number; centerY: number; zoom: number }, width: number, height: number, ms: number) {
    // At overview zoom maintain a minimum screen size and speed. Integrate the camera
    // deltas in this scale so zooming about the center doesn't jump to a new tile.
    const zoom = Math.max(this.kind === 2 ? 1.6 : 1, camera.zoom);
    const scale = camera.zoom / zoom;
    this.offsetX += (camera.centerX - this.lastX) * scale;
    this.offsetY += (camera.centerY - this.lastY) * scale;
    this.lastX = camera.centerX;
    this.lastY = camera.centerY;
    const ticks = ms * 0.06;
    for (let i = 0; i < 3; i++) {
      const layer = LAYERS[this.kind][i];
      const period = WEATHER_SIZE / 4.5 * layer.scale;
      const lean = this.kind === 1 ? layer.dx / layer.dy : 0;
      const wind = layer.wind;
      let x = this.offsetX - ticks * layer.dx;
      let y = this.offsetY - ticks * layer.dy;
      if (wind) {
        x -= wind[0] * Math.sin(2 * Math.PI * ticks / wind[1] + 1.7 * i);
        y -= wind[2] * Math.sin(2 * Math.PI * ticks / wind[3] + 1.7 * i + 1);
      }
      const u = (x - lean * y) / period + 0.37 * i;
      const v = y / period + 0.61 * i;
      // Wrap coordinates on the CPU before conversion to GPU float precision.
      this.center[i * 2] = u - Math.floor(u);
      this.center[i * 2 + 1] = v - Math.floor(v);
      const half = 0.5 / (zoom * period);
      this.axes[i * 3] = width * half;
      this.axes[i * 3 + 1] = lean * height * half;
      this.axes[i * 3 + 2] = -height * half;
      this.opacity[i] = layer.opacity * 105 / 255;
    }
  }
}

export const WEATHER_VERTEX = `#version 300 es
precision highp float;
uniform vec2 centers[3];
uniform vec3 axes[3];
out vec2 uv[3];

void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
  for (int i = 0; i < 3; i++) {
    uv[i] = centers[i] + vec2(dot(axes[i].xy, p), axes[i].z * p.y);
  }
}`;

export const WEATHER_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D tile;
uniform vec3 opacity;
in vec2 uv[3];
out vec4 color;

void main() {
  vec4 front = texture(tile, uv[0]) * opacity.x;
  vec4 middle = texture(tile, uv[1]) * opacity.y;
  vec4 back = texture(tile, uv[2]) * opacity.z;
  color = front + (1.0 - front.a) * (middle + (1.0 - middle.a) * back);
}`;
