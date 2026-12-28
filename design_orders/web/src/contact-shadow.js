// A soft contact shadow anchors both bases to the same floor. It is outside
// the model bounds so it never changes the camera distance or orbit target.
export function createContactShadow(T, width, depth) {
  const pad = Math.max(width, depth, 1e-6) * .1;
  const geometry = new T.PlaneGeometry(width + 2 * pad, depth + 2 * pad);
  const material = new T.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { halfSize: { value: new T.Vector2(width / 2, depth / 2) }, pad: { value: pad } },
    vertexShader: `
      varying vec2 point;
      void main() {
        point = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      varying vec2 point;
      uniform vec2 halfSize;
      uniform float pad;
      void main() {
        float edge = length(max(abs(point) - halfSize, 0.0)) / pad;
        gl_FragColor = vec4(0., 0., 0., .22 * exp(-5. * edge * edge));
      }`,
  });
  const shadow = new T.Mesh(geometry, material);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = -pad * .01;
  return shadow;
}
