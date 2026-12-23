export function registerThreeComponent(bundle) {
  for (const [name, asset] of Object.entries(bundle)) {
    const wrapper = /components\/SjProductModelPreview\.json$/.test(name) || name === 'pages/design/preview.json';
    const arPage = /package-model\/ar\/(?:index|diagnostic)\.json$/.test(name);
    if ((!wrapper && !arPage) || asset.type !== 'asset') continue;
    const json = JSON.parse(String(asset.source));
    json.usingComponents = { ...json.usingComponents, 'sj-three-scene': '/package-model/wxcomponents/three-scene/index' };
    if (wrapper) json.componentPlaceholder = { ...json.componentPlaceholder, 'sj-three-scene': 'view' };
    asset.source = JSON.stringify(json, null, 2);
  }
}

export function modelComponentPlugin() {
  return {
    name: 'sj-package-model-component',
    generateBundle: { order: 'post', handler(_options, bundle) {
      if (process.env.UNI_PLATFORM === 'mp-weixin') registerThreeComponent(bundle);
    } },
  };
}
