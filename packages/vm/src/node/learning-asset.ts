import type { AssetFile, EntryProject } from '@entropy/compiler';
import fs from 'node:fs';

// Only mark the model as local if that exact file came from the archive.
export function withLocalLearning(project: EntryProject, assets: AssetFile[], prefix: string): EntryProject {
  const learning = project.learning as Record<string, unknown> | undefined;
  if ((learning?.type !== 'text' && learning?.type !== 'number' && learning?.type !== 'image' && learning?.type !== 'regression' && learning?.type !== 'decisionTree' && learning?.type !== 'svm' && learning?.type !== 'logisticRegression') || typeof learning.url !== 'string') return project;
  const path = learning.url.replace(/^\/+|\/+$/g, '');
  if (!/^learning\/models\/[\w/-]+$/.test(path) || path.split('/').includes('..')) return project;
  const name = `${path}/model.json`;
  const found = assets.find(asset => asset.target === name || asset.target === `uploads/${name}`);
  if (!found) return project;
  if ((learning.type === 'image' || learning.type === 'regression' || learning.type === 'logisticRegression')) {
    // A Layers model is only usable offline if every declared weight shard is present.
    // Do not suppress the remote model with an incomplete or malformed archive.
    try {
      const manifest = JSON.parse(fs.readFileSync(found.source, 'utf8')) as { weightsManifest?: Array<{ paths?: unknown }> };
      if (!Array.isArray(manifest.weightsManifest)) return project;
      const directory = found.target.slice(0, -'model.json'.length);
      for (const group of manifest.weightsManifest) {
        if (!Array.isArray(group.paths)) return project;
        for (const entry of group.paths) {
          if (typeof entry !== 'string' || !/^(?:\.\/)?[\w.-]+$/.test(entry) || entry.includes('..')) return project;
          if (!assets.some(asset => asset.target === directory + entry.replace(/^\.\//, '') && fs.existsSync(asset.source))) return project;
        }
      }
    } catch { return project; }
  }
  return { ...project, learning: { ...learning, _entropyModelUrl: `${prefix}${found.target}` } };
}
