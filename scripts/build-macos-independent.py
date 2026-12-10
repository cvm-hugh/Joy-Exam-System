#!/usr/bin/env python3
"""Build an Apple Silicon Mac app with all runtime dependencies inside the bundle."""
from pathlib import Path
from datetime import datetime
import os,sys,subprocess,shutil,json,tempfile,hashlib,platform,plistlib
ROOT=Path(__file__).resolve().parents[1]
if sys.platform!='darwin' or platform.machine()!='arm64':raise SystemExit('Apple芯片独立版须在arm64 Mac构建')
META=json.loads((ROOT/'desktop/macos/version.json').read_text())
resume=os.environ.get('JOY_MACOS_RESUME_WORK')
WORK=Path(resume) if resume else Path(tempfile.mkdtemp(prefix='joy-macos-independent-'))
if resume:
    assert WORK.name.startswith('joy-macos-independent-') and WORK.resolve().is_relative_to(Path(tempfile.gettempdir()).resolve())
    assert (WORK/'python-dist/joy-scanner/joy-scanner').exists() and (WORK/'project/services/results/dist/server/wrangler.json').exists()
OUT=ROOT/'output/macos'/META['version']
OUT.mkdir(parents=True,exist_ok=True)
APP=WORK/'佳音考试管理.app';RES=APP/'Contents/Resources';BIN=APP/'Contents/MacOS';RUNTIME=RES/'runtime'
def run(args,cwd=ROOT,env=None):
    subprocess.run([str(a) for a in args],cwd=cwd,env=env,check=True)
def digest(p):
    with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def copy(a,b):
    b.parent.mkdir(parents=True,exist_ok=True)
    if a.is_dir():shutil.copytree(a,b,symlinks=True,ignore=shutil.ignore_patterns('__pycache__','*.pyc','.cache','.vite','.wrangler','.DS_Store'))
    else:shutil.copy2(a,b)
print('构建工作目录：'+str(WORK),flush=True)
PROJECT=WORK/'project';RESULTS=PROJECT/'services/results'
if not resume:
    print('1/6 构建结果服务（独立工作目录，不覆盖Mac开发构建）',flush=True)
    tracked=subprocess.check_output(['git','ls-files','-z','--cached','--others','--exclude-standard','services/results'],cwd=ROOT).decode().rstrip('\0').split('\0')
    for name in sorted(set(tracked)):
        source=ROOT/name
        if source.is_file():copy(source,PROJECT/name)
    copy(ROOT/'services/results/node_modules',RESULTS/'node_modules')
    env=dict(os.environ);env.pop('JOY_RESULTS_TARGET',None)
    run([shutil.which('npm'),'run','build'],cwd=RESULTS,env=env)
    print('2/6 封装Python、阅卷和图像识别组件',flush=True)
    run([sys.executable,'-m','PyInstaller','--noconfirm','--clean','--onedir','--name','joy-scanner','--target-architecture','arm64',
         '--distpath',WORK/'python-dist','--workpath',WORK/'python-build','--specpath',WORK,
         '--paths',ROOT/'services/scanner','--add-data',str(ROOT/'services/scanner/app')+':app',
         '--add-data',str(ROOT/'services/scanner/resources')+':resources',
         '--collect-all','streamlit','--collect-all','cv2','--collect-all','pandas','--collect-all','pyarrow',
         '--collect-all','pillow_heif','--collect-all','openpyxl','--collect-submodules','app',
         '--copy-metadata','streamlit',ROOT/'desktop/macos/scanner_entry.py'])
if resume and APP.exists():shutil.rmtree(APP)
print('3/6 组装应用内置运行环境',flush=True)
BIN.mkdir(parents=True);RUNTIME.mkdir(parents=True)
copy(WORK/'python-dist/joy-scanner',RUNTIME/'scanner')
(RUNTIME/'node/bin').mkdir(parents=True)
node=Path(shutil.which('node'))
run(['/usr/bin/lipo',node,'-thin','arm64','-output',RUNTIME/'node/bin/node'])
run(['/usr/bin/codesign','--force','--sign','-',RUNTIME/'node/bin/node'])
copy(RESULTS/'dist',RUNTIME/'results/dist')
copy(RESULTS/'node_modules',RUNTIME/'results/node_modules')
copy(RESULTS/'package.json',RUNTIME/'results/package.json')
config=RUNTIME/'results/dist/server/wrangler.json'
settings=json.loads(config.read_text())
for binding in settings.get('d1_databases',[]):binding.pop('migrations_dir',None)
config.write_text(json.dumps(settings,ensure_ascii=False)+'\n')
for file in ['server-wrapper.sh','init-local.mjs','prepare-engine.mjs']:copy(ROOT/'desktop/macos'/file,RES/file)
copy(ROOT/'desktop/assets/app-icon.icns',RES/'AppIcon.icns')
(RES/'server-wrapper.sh').chmod(0o755)
run(['/usr/bin/swiftc','-O','-target','arm64-apple-macos'+META['minimumSystemVersion'],'-module-cache-path',WORK/'swift-cache','-framework','Cocoa','-framework','WebKit',ROOT/'desktop/UnifiedExamLauncher.swift','-o',BIN/'佳音考试管理'])
info={'CFBundleName':'佳音考试管理','CFBundleDisplayName':'佳音考试管理','CFBundleIdentifier':'com.joyeducation.exam-management.unified','CFBundleExecutable':'佳音考试管理','CFBundlePackageType':'APPL','CFBundleIconFile':'AppIcon.icns','CFBundleShortVersionString':META['bundleVersion'],'CFBundleVersion':datetime.now().strftime('%Y%m%d%H%M%S'),'JoyVersion':META['version'],'NSHighResolutionCapable':True,'LSMinimumSystemVersion':META['minimumSystemVersion'],'NSAppTransportSecurity':{'NSAllowsLocalNetworking':True}}
print('4/6 检查依赖、数据边界和动态链接',flush=True)
macho=[];external=[];minimum=tuple(map(int,META['minimumSystemVersion'].split('.')))
for p in APP.rglob('*'):
    if p.is_symlink():
        if not p.resolve().is_relative_to(APP.resolve()):raise RuntimeError('外部链接：'+str(p))
        continue
    if not p.is_file():continue
    relative=str(p.relative_to(APP))
    if '/.local/' in relative or relative.endswith(('.dev.vars','.sqlite','.sqlite-wal','.sqlite-shm','project-root.txt')):raise RuntimeError('应用中不应包含运行数据：'+relative)
    with p.open('rb') as f:magic=f.read(4)
    if magic not in [b'\xcf\xfa\xed\xfe',b'\xce\xfa\xed\xfe',b'\xca\xfe\xba\xbe',b'\xbe\xba\xfe\xca']:continue
    macho.append(p)
    linked=subprocess.check_output(['/usr/bin/otool','-L',str(p)],text=True)
    identities=subprocess.run(['/usr/bin/otool','-D',str(p)],capture_output=True,text=True)
    self_ids=set(line.strip() for line in identities.stdout.splitlines()[1:])
    for line in linked.splitlines():
        if ' (compatibility version ' not in line:continue
        dependency=line.strip().split(' (compatibility version ',1)[0]
        if dependency not in self_ids and dependency.startswith('/') and not dependency.startswith(('/usr/lib/','/System/Library/')):external.append((relative,dependency))
    build=subprocess.run(['/usr/bin/xcrun','vtool','-show-build',str(p)],capture_output=True,text=True)
    for line in build.stdout.splitlines():
        fields=line.split()
        if len(fields)==2 and fields[0]=='minos':minimum=max(minimum,tuple(map(int,fields[1].split('.'))))
if external:raise RuntimeError('仍依赖外部动态库：'+repr(external))
info['LSMinimumSystemVersion']='.'.join(map(str,minimum))
(APP/'Contents/Info.plist').write_bytes(plistlib.dumps(info))
engine_hash=hashlib.sha256()
for item in sorted((RUNTIME/'results/dist').rglob('*')):
    if item.is_file():engine_hash.update(str(item.relative_to(RUNTIME/'results/dist')).encode());engine_hash.update(bytes.fromhex(digest(item)))
manifest={'resultsBuildDigest':engine_hash.hexdigest(),'application':'佳音考试管理','version':META['version'],'architecture':'arm64','minimumMacOS':info['LSMinimumSystemVersion'],'python':platform.python_version(),'node':subprocess.check_output([str(node),'--version'],text=True).strip(),'gitBase':subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip(),'includesWorkingTreeChanges':True,'externalDynamicLibraries':0,'machOFiles':len(macho),'userDataIncluded':False,'sourceDirectoryRequired':False}
(RES/'build-manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
print('5/6 签署并生成安装磁盘映像',flush=True)
run(['/usr/bin/codesign','--force','--deep','--sign','-',APP])
run(['/usr/bin/codesign','--verify','--deep','--strict',APP])
if (OUT/APP.name).exists():raise RuntimeError('输出App已存在，请确认后使用新的构建目录')
copy(APP,OUT/APP.name)
image_root=WORK/'dmg'
if resume and image_root.exists():shutil.rmtree(image_root)
image_root.mkdir();copy(APP,image_root/APP.name);(image_root/'Applications').symlink_to('/Applications')
dmg=OUT/('Joy-Exam-System-'+META['version']+'-macOS-arm64.dmg')
run(['/usr/bin/hdiutil','create','-volname','佳音考试管理','-srcfolder',image_root,'-format','UDZO','-ov',dmg])
(OUT/'build-manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
(OUT/'SHA256SUMS.txt').write_text(digest(dmg)+'  '+dmg.name+'\n')
print('6/6 完成：'+str(dmg),flush=True)
