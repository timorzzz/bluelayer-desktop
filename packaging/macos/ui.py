from pathlib import Path
from threading import Thread
from functools import partial
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from playwright.sync_api import sync_playwright, expect
from urllib.parse import quote
import os, tempfile, sys, json, socket, subprocess, http.client, time, secrets, yaml

root=Path.cwd()
dist = root/'dist'
core = Path(os.environ['TEST_MIHOMO'])
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args):pass
server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(dist)))
Thread(target=server.serve_forever,daemon=True).start()
origin=f'http://127.0.0.1:{server.server_port}'
mocks=(root/'node_modules/@tauri-apps/api/mocks.js').read_text().split('export {')[0]
app_version=json.loads((root/'package.json').read_text())['version']
base='window.fixtureAppVersion='+json.dumps(app_version)+';\n'+Path(__file__).with_name('fixture.js').read_text()
with tempfile.TemporaryDirectory() as tmp:
    cwd=Path(tmp)
    with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
    secret=secrets.token_hex(12)
    base_cfg={'external-controller':f'127.0.0.1:{port}','secret':secret,'mixed-port':0,'mode':'rule','allow-lan':False,'log-level':'silent','dns':{'enable':False},'rules':['MATCH,DIRECT']}
    de, jp = 'DE/德国 01 - AI/Media', 'JP/日本 01 - AI/Media'
    other, foreign, domestic = '⚓其他流量', ('国外流量' if 'plain' in sys.argv else (' 🔰 国外流量 ' if 'space' in sys.argv else '🔰国外流量')), '🎯国内流量'
    label = '🔰 国外流量' if 'space' in sys.argv else '🔰国外流量'
    profile={'proxies':[{'name':n,'type':'socks5','server':'127.0.0.1','port':65531+i} for i,n in enumerate([de,jp])],
             'proxy-groups':[{'name':g,'type':'select','proxies':ns} for g,ns in [(other,[foreign,'DIRECT']),(domestic,[jp]),(foreign,[de,jp])]],
             'rules':['MATCH,'+other]}
    (cwd/'base.yaml').write_text(yaml.safe_dump(base_cfg))
    child=None
    def api(method,path,body=None):
        conn=http.client.HTTPConnection('127.0.0.1',port,timeout=3)
        try:
            conn.request(method,path,None if body is None else json.dumps(body),{'Authorization':'Bearer '+secret,'Content-Type':'application/json'})
            resp=conn.getresponse();raw=resp.read()
            assert 200<=resp.status<300,resp.status
            return json.loads(raw) if raw else None
        finally:conn.close()
    def start():
        global child
        child=subprocess.Popen([str(core),'-d',tmp,'-f',str(cwd/'base.yaml')],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        for _ in range(60):
            try:api('GET','/version');return
            except OSError:time.sleep(.1)
        raise Exception('core not ready')
    def stop():
        if child and child.poll() is None:child.terminate();child.wait(5)
    def change(path):api('PUT','/configs?force=true',{'path':str(cwd/path)})
    stats={'download':0,'activation':0,'providerDown':False}
    profiles=[]
    def snapshot(kind):
        if kind=='providers' and stats['providerDown']:raise RuntimeError('fixture providers unavailable')
        return api('GET',{'proxies':'/proxies','config':'/configs','providers':'/providers/proxies'}[kind])
    def save(meta,data):
        profiles[:]=[{**meta,'uid':'fixture'}];(cwd/'saved.yaml').write_text(yaml.safe_dump({**base_cfg,**yaml.safe_load(data)},allow_unicode=True))
    def activate():
        stats['activation']+=1
        if not (cwd/'saved.yaml').is_file(): return False
        change('saved.yaml');return True
    def subscription():
        stats['download']+=1;return yaml.safe_dump(profile,allow_unicode=True)
    notice='''<section><font color="blue"><a href="/help?x=1&amp;y=2" target="_blank">面板教程</a></font></section>

转义链接：&lt;a href=&quot;https://help.example.test/faq&quot;&gt;常见问题&lt;/a&gt;

[使用手册](https://docs.example.test/guide)

`&lt;a href="https://example.test/code"&gt;代码示例&lt;/a&gt;`
'''
    fake=base.replace("window.calls=[];", "window.opened=[];window.calls=[];")
    fake=fake.replace("text:'proxies: [{ name: fixture, type: socks5, server: 127.0.0.1, port: 65530 }]'","text:await window.subscription()")
    fake=fake.replace("if(path==='/v1/pc-update'||path==='/v1/pc-alert')", "if(path==='/v1/pc-alert')return {status:200,headers:[],text:JSON.stringify({code:200,data:{show:true,title:'公告测试',content:"+json.dumps(notice,ensure_ascii=False)+"}})};\n    if(path==='/v1/pc-update')")
    fake=fake.replace("return {items:profiles,current:profiles[0]?.uid}","return {items:await window.profiles(),current:'fixture'}")
    fake=fake.replace("profiles=[{...arg.item,uid:'fixture'}];return;", "await window.save(arg.item,arg.fileData);return;")
    fake=fake.replace("if(cmd==='delete_profile')", "if(cmd==='save_profile_file'){await window.save((await window.profiles())[0],arg.fileData);return;}\n  if(cmd==='delete_profile')")
    fake=fake.replace("if(cmd==='patch_profiles_config')return true;", "if(cmd==='patch_profiles_config')return window.activate();\n  if(cmd==='plugin:shell|open'){window.opened.push(arg.path);return;}")
    a=fake.index("  if(cmd==='read_bluelayer_core_snapshot')");b=fake.index("  if(cmd.includes('get_rules'))",a)
    fake=fake[:a]+"  if(cmd==='read_bluelayer_core_snapshot')return window.snapshot(arg.kind);\n"+fake[b:]
    def set_mode(mode,preferred):
        if mode=='global' and preferred:
            api('PUT','/proxies/GLOBAL',{'name':preferred})
        api('PATCH','/configs',{'mode':mode})
        return api('GET','/configs')
    selected=[]
    def select(group,node):
        api('PUT','/proxies/'+quote(group,safe=''),{'name':node})
        selected.append((group,node))
    def patch_profile(meta):
        profiles[0].update(meta)
    fake=fake.replace("if(cmd.includes('get_rules'))return {rules:[]};","if(cmd==='plugin:mihomo|get_rules')return window.actualRules();\n  if(cmd==='plugin:mihomo|select_node_for_group')return window.selectActual(arg.groupName,arg.node);\n  if(cmd==='patch_profile')return window.patchActual(arg.payload || arg.profile || {});")
    fake=fake.replace("if(cmd==='patch_profiles_config')", "if(cmd==='patch_clash_mode')return window.modeActual(arg.payload,arg.preferredProxy??null);\n  if(cmd==='patch_profiles_config')")
    start()
    try:
        with sync_playwright() as pw:
            browser=pw.webkit.launch(timeout=30000)
            ctx=browser.new_context(viewport={'width':800,'height':580})
            ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith(origin+'/') else r.abort())
            for n,fn in [('save',save),('profiles',lambda:profiles),('activate',activate),('snapshot',snapshot),('subscription',subscription),('actualRules',lambda:api('GET','/rules')),('selectActual',select),('patchActual',patch_profile),('modeActual',set_mode)]:
                ctx.expose_function(n,fn)
            ctx.add_init_script(script=mocks+'\n'+fake)
            errors=[]
            def new():
                page=ctx.new_page();page.set_default_timeout(10000);page.on('pageerror',lambda e:errors.append(str(e)));page.goto(origin,wait_until='domcontentloaded');return page
            page=new();page.get_by_text('登录服务连接正常',exact=True).wait_for()
            page.get_by_placeholder('用户名 (邮箱)').fill('fixture@example.test');page.get_by_placeholder('密码').fill('fixture')
            page.get_by_role('button',name='登录',exact=True).click()
            dialog=page.get_by_role('dialog');dialog.get_by_text('公告测试',exact=True).wait_for()
            for name, href in [('面板教程', 'https://panel.example.test/help?x=1&y=2'), ('常见问题', 'https://help.example.test/faq'), ('使用手册', 'https://docs.example.test/guide')]:
                link = dialog.get_by_role('link', name=name, exact=True)
                expect(link).to_have_attribute('href', href)
                link.click()
                page.wait_for_function('url=>window.opened.includes(url)', arg=href)
            assert dialog.get_by_role('link', name='代码示例').count() == 0
            print('PASS announcement HTML, escaped HTML and Markdown links render and open')
            dialog.get_by_role('button',name='知道了').click()
            def item(value):return page.get_by_text(value,exact=True)
            def reopen():
                p=new();p.get_by_role('button',name='知道了').click();return p
            def check_rows(group,node):
                first, second = item(group),item(node)
                expect(first).to_have_count(1);expect(second).to_have_count(1)
                expect(first).to_be_visible();expect(second).to_be_visible()
                assert first.bounding_box()['y'] < second.bounding_box()['y']
            check_rows(label,de)
            item(de).click();item(jp).click()
            page.wait_for_function('() => !document.body.innerText.includes("DE/德国 01 - AI/Media")')
            check_rows(label,jp)
            assert selected==[(foreign,jp)] and snapshot('proxies')['proxies'][foreign]['now']==jp
            assert snapshot('proxies')['proxies'][other]['now']==foreign
            assert not page.evaluate("Object.keys(localStorage).some(k=>k.includes('proxy-group'))")
            print('PASS first login: correct rows; selecting Japan changed the actual overseas selector with its original name',foreign)
            page.close();page=reopen()
            check_rows(label,jp)
            legacy='clash-verge-selected-proxy-group:fixture';explicit='clash-verge-manual-proxy-group:fixture'
            page.evaluate('([key,name])=>localStorage.setItem(key,name)',[legacy,other]);page.close();page=reopen()
            check_rows(label,jp)
            print('PASS persisted beta.3 catch-all and app restart')
            item(label).click();item(other).click()
            check_rows(other,foreign.strip())
            assert page.evaluate('key=>localStorage.getItem(key)',explicit)==other
            page.close();page=reopen();check_rows(other,foreign.strip())
            print('PASS deliberate catch-all survives restart')
            page.evaluate('([newKey,oldKey,name])=>{localStorage.removeItem(newKey);localStorage.setItem(oldKey,name)}',[explicit,legacy,domestic])
            page.close();page=reopen();check_rows(domestic,jp)
            print('PASS legacy choice of another group survives upgrade')
            page.evaluate('([oldKey,newKey,name])=>{localStorage.removeItem(oldKey);localStorage.setItem(newKey+":another-profile",name);localStorage.setItem(oldKey.split(":")[0],name)}',[legacy,'clash-verge-manual-proxy-group',domestic])
            page.close();page=reopen();check_rows(label,jp)
            item('全局代理').click()
            expect(item(label)).to_have_count(0)
            expect(item(jp)).to_be_visible()
            assert snapshot('config')['mode']=='global'
            item('智能代理').click();check_rows(label,jp)
            assert snapshot('config')['mode']=='rule'
            print('PASS round trip to GLOBAL and back to smart mode')
            print('PASS independent profile and unscoped legacy preferences do not override default')
            assert stats['activation']==1 and stats['download']==1
            page.close();stop();start()
            assert foreign not in snapshot('proxies')['proxies']
            page=reopen()
            current=snapshot('proxies')['proxies'][foreign]['now']
            check_rows(label,current)
            assert current in (de,jp) and stats['activation']==2 and stats['download']==1
            print('PASS full core restart and session restore; no download, top and node are correct')
            assert not errors,errors
            browser.close()
    finally:stop();server.shutdown()
