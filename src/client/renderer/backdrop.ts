/** A picture that stands behind the ground of a map, in front of its sky */
export interface Backdrop {
  image: TexImageSource;
  /** Its corners in map units, x and y: upper left, upper right, lower left, lower right */
  corners: Float32Array;
  opacity: number;
}

export const BACKDROP_VERTEX = `#version 300 es
precision highp float;
uniform vec4 bounds;
uniform vec2 corners[4];
out vec2 uv;

void main() {
  vec2 p = (corners[gl_VertexID] - bounds.xz) / (bounds.yw - bounds.xz);
  uv = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0);
}`;

export const BACKDROP_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D tile;
uniform float opacity;
in vec2 uv;
out vec4 color;

void main() {
  color = texture(tile, uv) * opacity;
}`;
