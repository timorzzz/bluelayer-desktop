"""Exercise beta.10 in WebKit with a simulated panel and the packaged Mihomo.

Native IPC is mocked. The actual core consumes stdin at startup, and the
controller receives YAML in memory when the mock loads a subscription.
"""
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
    base_cfg={'external-controller':f'127.0.0.1:{port}','secret':secret,'mixed-port':0,'mode':'rule','allow-lan':False,'log-level':'silent','profile':{'store-selected':False},'dns':{'enable':False},'rules':['MATCH,DIRECT']}
    de, jp = 'DE/德国 01 - AI/Media', 'JP/日本 01 - AI/Media'
    other, foreign, domestic = '⚓其他流量', ('国外流量' if 'plain' in sys.argv else (' 🔰 国外流量 ' if 'space' in sys.argv else '🔰国外流量')), '🎯国内流量'
    label = '🔰 国外流量' if 'space' in sys.argv else '🔰国外流量'
    profile={'proxies':[{'name':n,'type':'socks5','server':'127.0.0.1','port':65531+i} for i,n in enumerate([de,jp])],
             'proxy-groups':[{'name':g,'type':'select','proxies':ns} for g,ns in [(other,[foreign,'DIRECT']),(domestic,[jp]),(foreign,[de,jp])]],
             'rules':['MATCH,'+other]}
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
        child=subprocess.Popen([str(core),'-d',tmp,'-f','-'],stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        child.stdin.write(yaml.safe_dump(base_cfg).encode())
        child.stdin.close()
        for _ in range(60):
            try:api('GET','/version');return
            except OSError:time.sleep(.1)
        raise Exception('core not ready')
    def stop():
        if child and child.poll() is None:child.terminate();child.wait(5)
    def change(config):
        api('PUT','/configs?force=true',{'payload':yaml.safe_dump(config,allow_unicode=True)})
    stats={'download':0,'activation':0,'providerDown':False}
    profiles=[]
    def snapshot(kind):
        if kind=='providers' and stats['providerDown']:raise RuntimeError('fixture providers unavailable')
        return api('GET',{'proxies':'/proxies','config':'/configs','providers':'/providers/proxies'}[kind])
    def load_managed(url):
        assert url.startswith('https://panel.example.test/fixture-sub?t=')
        stats['download']+=1
        change({**base_cfg,**profile})
        profiles[:]=[{'uid':'bluelayer-memory','name':'Bluelayer','type':'local','desc':'bluelayer-managed-profile'}]
        stats['activation']+=1
        return 'ready'
    def clear_managed():
        if profiles:
            change(base_cfg)
            profiles.clear()
    notice='''<section><font color="blue"><a href="/help?x=1&amp;y=2" target="_blank">面板教程</a></font></section>

转义链接：&lt;a href=&quot;https://help.example.test/faq&quot;&gt;常见问题&lt;/a&gt;

[使用手册](https://docs.example.test/guide)

`&lt;a href="https://example.test/code"&gt;代码示例&lt;/a&gt;`
'''
    fake=base.replace("window.calls=[];", "window.opened=[];window.calls=[];")
    fake=fake.replace("if(path==='/v1/pc-update'||path==='/v1/pc-alert')", "if(path==='/v1/pc-alert')return {status:200,headers:[],text:JSON.stringify({code:200,data:{show:true,title:'公告测试',content:"+json.dumps(notice,ensure_ascii=False)+"}})};\n    if(path==='/v1/pc-update')")
    a=fake.index("  if(cmd==='get_profiles')")
    b=fake.index("  if(cmd==='patch_verge_config')",a)
    fake=fake[:a]+"""
  if(cmd==='bluelayer_checkouts')return [];
  if(cmd==='get_profiles'){
    const items=await window.profiles();
    return {items,current:items[0]?.uid};
  }
  if(cmd==='load_managed_subscription')return window.loadManaged(arg.url);
  if(cmd==='has_managed_subscription')return window.hasManaged();
  if(cmd==='clear_managed_subscription')return window.clearManaged();
  if(cmd==='patch_clash_mode')return window.modeActual(arg.payload,arg.preferredProxy??null);
  if(cmd==='plugin:shell|open'){window.opened.push(arg.path);return;}
"""+fake[b:]
    a=fake.index("  if(cmd==='read_bluelayer_core_snapshot')")
    b=fake.index("  if(cmd.includes('get_providers'))",a)
    fake=fake[:a]+"""
  if(cmd==='read_bluelayer_core_snapshot')return window.snapshot(arg.kind);
  if(cmd==='plugin:mihomo|get_rules')return window.actualRules();
  if(cmd==='plugin:mihomo|select_node_for_group')return window.selectActual(arg.groupName,arg.node);
  if(cmd==='patch_profile')return window.patchActual(arg.payload || arg.profile || {});
"""+fake[b:]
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
    start()
    try:
        with sync_playwright() as pw:
            browser=pw.webkit.launch(timeout=30000)
            ctx=browser.new_context(viewport={'width':800,'height':580})
            ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith(origin+'/') else r.abort())
            for n,fn in [('profiles',lambda:profiles),('loadManaged',load_managed),('hasManaged',lambda:bool(profiles)),('clearManaged',clear_managed),('snapshot',snapshot),('actualRules',lambda:api('GET','/rules')),('selectActual',select),('patchActual',patch_profile),('modeActual',set_mode)]:
                ctx.expose_function(n,fn)
            ctx.add_init_script(script=mocks+'\n'+fake)
            errors=[]
            def new():
                page=ctx.new_page();page.set_default_timeout(10000);page.on('pageerror',lambda e:errors.append(str(e)));page.goto(origin,wait_until='domcontentloaded');return page
            page=new();page.get_by_text('登录服务连接正常',exact=True).wait_for()
            # Send cancellable DOM events from the actual sign-in form.
            assert page.evaluate("""() => {
                const field = document.querySelector("input");
                const key = (code, opts = {}) => field.dispatchEvent(new KeyboardEvent(
                    "keydown", {key: code, code, bubbles: true, cancelable: true, ...opts}));
                return !key("F12") && !key("KeyI", {metaKey:true, altKey:true}) &&
                    !key("KeyI", {ctrlKey:true, shiftKey:true}) && key("KeyC", {metaKey:true});
            }""")
            print('PASS inspector shortcuts blocked and copy preserved in WebKit')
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
            scope=page.evaluate("JSON.parse(localStorage.getItem('bluelayer_subscription_cache_v1')).subscriptionHash")
            assert len(scope)==64
            legacy=f'clash-verge-selected-proxy-group:{scope}'
            explicit=f'clash-verge-manual-proxy-group:{scope}'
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
            page.close();stop();profiles.clear();start()
            assert foreign not in snapshot('proxies')['proxies']
            page=reopen()
            check_rows(label,jp)
            assert snapshot('proxies')['proxies'][foreign]['now']==jp
            assert stats['activation']==2 and stats['download']==2
            assert not list(cwd.rglob('*.yaml')) and not list(cwd.rglob('*.yml'))
            print('PASS cold restart fetches subscription once, restores route selection and leaves no YAML')
            assert not errors,errors
            browser.close()
    finally:stop();server.shutdown()
