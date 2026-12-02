// SwiftShader's dynamically indexed texture shader is expensive. Smaller
// batches preserve draw order while keeping the generated shader shorter.
export function configureSwiftShaderBatching(renderer: {
  gl: Pick<WebGLRenderingContext, 'getExtension' | 'getParameter'>;
  limits: { maxBatchableTextures: number };
}): void {
  try {
    const info = renderer.gl.getExtension('WEBGL_debug_renderer_info');
    if (!info) return;
    const name = renderer.gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
    if (typeof name === 'string' && /swiftshader/i.test(name)) {
      renderer.limits.maxBatchableTextures = Math.min(renderer.limits.maxBatchableTextures, 4);
    }
  } catch {
    // Browsers may restrict renderer information; retain Pixi's default.
  }
}
