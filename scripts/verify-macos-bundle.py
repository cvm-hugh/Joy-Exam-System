from pathlib import Path
import csv,io,json,os,signal,socket,subprocess,tempfile,time
import requests
root=Path.cwd();version=json.loads((root/'desktop/macos/version.json').read_text())['version'];resources=root/'output/macos'/version/'佳音考试管理.app/Contents/Resources'
for port in [3010,8510]:
 with socket.socket() as s:
  if s.connect_ex(('127.0.0.1',port))==0:raise RuntimeError(f'端口{port}正被使用，未启动测试服务。')
runtime=Path(tempfile.mkdtemp(prefix='joy-mac2-smoke-'));token='fictional-mac-two-exam-types-bridge-12345'
env=dict(os.environ,JOY_MERGE_RUNTIME_ROOT=str(runtime),JOY_DESKTOP_BRIDGE_TOKEN=token)
process=subprocess.Popen(['/bin/zsh',str(resources/'server-wrapper.sh')],env=env,start_new_session=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
session=requests.Session();session.trust_env=False;base='http://127.0.0.1:3010/api/'
try:
 ready=False
 for _ in range(180):
  try:
   response=session.get(base+'health',timeout=1)
   if response.ok:ready=True;break
  except requests.RequestException:pass
  if process.poll() is not None:raise RuntimeError('独立版服务提前退出，检查隔离日志：'+str(runtime/'logs/unified-server.log'))
  time.sleep(.25)
 assert ready,'独立版服务启动超时'
 response=session.get(base+'desktop/session',headers={'x-joy-desktop-token':token},timeout=10);response.raise_for_status()
 catalog=session.get(base+'admin/templates',timeout=10);catalog.raise_for_status();assert len(catalog.json()['examTypes'])==2
 bundle=json.loads((root/'services/results/public/report-templates/26-positioning-english.json').read_text())
 headers={'x-exam-request':'1','Origin':'http://127.0.0.1:3010'}
 saved=session.post(base+'admin/templates',headers=headers,json={'name':'隔离验证定位测','payload':{'kind':'paper','data':bundle['paper']}},timeout=10);saved.raise_for_status();paper_id=saved.json()['id']
 download=session.get(base+'admin/template',params={'format':'xlsx','paperTemplateId':paper_id,'paperRevision':0},timeout=10);download.raise_for_status();assert download.content[:2]==b'PK'
 state=session.get(base+'admin/state',timeout=10).json();stream=io.StringIO();writer=csv.writer(stream);writer.writerow(['学生姓名','分校','联系方式','单项选择','完形填空','阅读理解','词语运用','总分','等级']);writer.writerow(['测试学生','示例分校','',6,9,8,1,24,'C'])
 imported=session.post(base+'admin/import',headers=headers,data={'revision':str(state['revision']),'isDemo':'false','paperTemplateId':paper_id,'paperRevision':'0'},files={'file':('虚构成绩.csv',stream.getvalue().encode(),'text/csv')},timeout=15);imported.raise_for_status()
 state=session.get(base+'admin/state',timeout=10).json();assert state['examType']=='positioning' and state['count']==1
 report=session.post(base+'admin/report-batch',headers=headers,json={'revision':state['revision'],'offset':0},timeout=10);report.raise_for_status();result=report.json()['records'][0]['result'];assert len(result['dimensions'])==4 and result['overallGrade']=='C'
 scan=requests.get('http://127.0.0.1:8510/_stcore/health',timeout=10);scan.raise_for_status()
 print(json.dumps({'passed':['独立版结果服务启动','独立版阅卷服务启动','两种考试类型','保存定位测卷子','下载对应成绩表','隔离导入虚构成绩','四项报告及整体等级直读'],'runtime':str(runtime)},ensure_ascii=False))
finally:
 try:os.killpg(process.pid,signal.SIGTERM)
 except ProcessLookupError:pass
 try:process.wait(timeout=10)
 except subprocess.TimeoutExpired:
  os.killpg(process.pid,signal.SIGKILL);process.wait()
