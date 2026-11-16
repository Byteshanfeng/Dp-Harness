#!/usr/bin/env python3
import http.server,json,subprocess,threading,os,shutil,urllib.parse,webbrowser,time
from pathlib import Path
from tkinter import Tk,filedialog
ROOT=Path(__file__).resolve().parent; state={'running':False,'stage':'待开始','percent':0,'log':[],'output':'','files':[],'error':''}; proc=None; lock=threading.Lock(); images=[]
COLMAP=shutil.which('colmap') or '/Applications/COLMAP.app/Contents/MacOS/colmap'
def log(s): state['log'].insert(0,time.strftime('%H:%M:%S')+'　'+s);state['log']=state['log'][:80]
class H(http.server.BaseHTTPRequestHandler):
 def send(self,obj,code=200):
  b=json.dumps(obj,ensure_ascii=False).encode();self.send_response(code);self.send_header('Content-Type','application/json; charset=utf-8');self.send_header('Access-Control-Allow-Origin','*');self.send_header('Access-Control-Allow-Headers','Content-Type');self.send_header('Access-Control-Allow-Methods','GET,POST,OPTIONS');self.end_headers();self.wfile.write(b)
 def do_OPTIONS(self):self.send({})
 def do_GET(self):
  if self.path.startswith('/status'):self.send(state);return
  if self.path.startswith('/choose'):
   root=Tk();root.withdraw();p=filedialog.askdirectory();root.destroy()
   if p:state['output']=p;log('输出目录：'+p)
   self.send(state);return
  self.send({'ok':True,'colmap':COLMAP,'version':subprocess.run([COLMAP,'-h'],capture_output=True,text=True).stderr.splitlines()[0] if os.path.exists(COLMAP) else 'COLMAP未找到'})
 def do_POST(self):
  global proc
  if self.path.startswith('/upload'):
   n=int(self.headers.get('Content-Length',0));data=self.rfile.read(n);name=urllib.parse.unquote(self.headers.get('X-Filename','photo.jpg'));images.append((name,data));log('收到照片：'+name);self.send({'count':len(images)});return
  if self.path.startswith('/start'):
   if state['running']:self.send({'error':'已有任务运行'},409);return
   if not images:self.send({'error':'请先导入照片'},400);return
   if not state['output']:self.send({'error':'请先选择成果文件夹'},400);return
   proj=Path(state['output'])/('COLMAP_'+time.strftime('%Y%m%d_%H%M%S'));imgdir=proj/'images';imgdir.mkdir(parents=True)
   for name,data in images:(imgdir/Path(name).name).write_bytes(data)
   cmd=[COLMAP,'automatic_reconstructor','--workspace_path',str(proj),'--image_path',str(imgdir),'--use_gpu','0','--dense','1','--quality','medium','--log_to_stderr','1']
   state.update(running=True,stage='COLMAP 照片重建运行中',percent=1,error='',files=[],output=str(proj));log('启动 COLMAP CPU 自动重建；任务目录 '+str(proj));self.send({'started':True});threading.Thread(target=run,args=(cmd,),daemon=True).start();return
  self.send({'error':'unknown endpoint'},404)
 def log_message(self,*a):pass
def run(cmd):
 global proc
 try:
  proc=subprocess.Popen(cmd,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,bufsize=1)
  for line in proc.stdout:
   line=line.strip()
   if line:
    log(line[-260:]);
    if 'Extracting' in line:state['stage']='特征提取';state['percent']=10
    elif 'Matching' in line:state['stage']='照片匹配';state['percent']=25
    elif 'Registering' in line or 'Mapper' in line:state['stage']='稀疏重建';state['percent']=45
    elif 'undistort' in line.lower():state['stage']='图像校正';state['percent']=60
    elif 'PatchMatch' in line or 'stereo' in line.lower():state['stage']='稠密重建';state['percent']=75
    elif 'fusion' in line.lower() or 'mesher' in line.lower():state['stage']='点云融合 / 网格生成';state['percent']=90
  code=proc.wait();state['running']=False;state['percent']=100 if code==0 else state['percent'];state['stage']='重建完成' if code==0 else '任务失败';state['error']='' if code==0 else 'COLMAP 退出码 '+str(code)
  p=Path(state['output']);state['files']=[str(x.relative_to(p)) for x in p.rglob('*') if x.is_file()][:200];log(state['stage'])
 except Exception as e:state.update(running=False,stage='任务失败',error=str(e));log(str(e))
def main():
 if not os.path.exists(COLMAP):print('找不到COLMAP：',COLMAP);return
 print('COLMAP bridge at http://127.0.0.1:8765');webbrowser.open('file://'+str(ROOT/'index.html'));http.server.ThreadingHTTPServer(('127.0.0.1',8765),H).serve_forever()
if __name__=='__main__':main()
