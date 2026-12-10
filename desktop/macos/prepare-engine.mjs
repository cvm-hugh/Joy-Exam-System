import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
const [results, userRoot, manifestPath] = process.argv.slice(2);
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
if (!/^[a-f0-9]{64}$/.test(manifest.resultsBuildDigest)) throw new Error('内置服务构建标识无效');
const parent = join(userRoot, '.engine');
const engine = join(parent, manifest.resultsBuildDigest);
const config = join(engine, 'dist/server/wrangler.json');
if (!existsSync(join(engine, '.complete'))) {
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const temporary = join(parent, 'prepare-' + randomUUID());
  try {
    mkdirSync(temporary, { mode: 0o700 });
    cpSync(join(results, 'dist'), join(temporary, 'dist'), { recursive: true, dereference: true });
    writeFileSync(join(temporary, 'package.json'), JSON.stringify({name:'joy-results-runtime',private:true,type:'module'}));
    writeFileSync(join(temporary, '.complete'), manifest.resultsBuildDigest);
    if (existsSync(engine)) throw new Error('已有不完整的服务缓存，请检查数据目录，原数据未覆盖');
    renameSync(temporary, engine);
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}
if (!existsSync(config)) throw new Error('本地服务缓存缺失，请检查数据目录');
console.log(config);
