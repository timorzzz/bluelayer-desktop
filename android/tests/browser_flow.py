"""Run the packaged UI against fixture responses from the SSPanel V1 protocol."""
import argparse
import base64
import json
from pathlib import Path
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright, expect

src = Path(__file__).resolve().parents[1] / 'src'

def asset(name, flavor='phone'):
    override = src / flavor / 'assets' / name
    return override if override.is_file() else src / 'main/assets' / name

def encode(payload):
    key = b'RocketMaker'
    s = list(range(256))
    j = 0
    for i in range(256):
        j = (j + s[i] + key[i % len(key)]) & 255
        s[i], s[j] = s[j], s[i]
    i = j = 0
    data = bytearray(json.dumps(payload,ensure_ascii=False).encode())
    for n in range(len(data)):
        i = (i + 1) & 255
        j = (j + s[i]) & 255
        s[i], s[j] = s[j], s[i]
        data[n] ^= s[(s[i] + s[j]) & 255]
    return base64.b64encode(data).decode()

def account(name, balance, level=0):
    return {'true_name':name,'balance':balance,'class':level,'class_expire':'2099-01-01 00:00:00','traffic':{'total':2097152,'used':1048576}}

def run(chrome):
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=chrome, args=['--no-sandbox'])
        ctx = browser.new_context(viewport={'width':393,'height':800}, is_mobile=True, has_touch=True)
        ctx.add_init_script("""window.calls=[];window.ticketNo=0;window.ticket='';
          window.prompt=function(key,cmd){
            if(key!=='bluelayer-account-action')return '';
            calls.push(cmd);
            if(cmd.indexOf('close:')!==0)ticket='session-'+(++ticketNo);
            return ticket;
          };""")
        page = ctx.new_page()
        errors = []
        page.on('pageerror',lambda exc:errors.append(str(exc)))
        state = {'user':None, 'bad':False,'reads':0, 'paid':False, 'checks':[]}
        def intercept(route):
            u=urlparse(route.request.url)
            assert u.hostname=='account.test'
            if u.path.startswith('/__bluelayer_account__/'):
                f=asset(u.path.removeprefix('/__bluelayer_account__/'))
                mime={'.html':'text/html','.js':'application/javascript','.css':'text/css','.png':'image/png','.webp':'image/webp'}
                return route.fulfill(body=f.read_bytes(),content_type=mime[f.suffix] + ('; charset=utf-8' if f.suffix in ['.html','.js','.css'] else ''))
            if u.path == '/payment/status':
                assert route.request.method == 'POST'
                state['checks'].append(parse_qs(route.request.post_data)['pid'][0])
                return route.fulfill(body=json.dumps({'ret':1,'result':state['paid']}))
            assert u.path in ['/v1/userinfo','/v1/login','/v1/logout'],u.path
            if u.path=='/v1/login':
                form=parse_qs(route.request.post_data)
                assert route.request.method=='POST' and form['password']==['fixture']
                state['user']=account(form['username'][0], '0.00')
            if u.path=='/v1/logout': state['user']=None
            if u.path=='/v1/userinfo':
                state['reads']+=1
                if state['bad']: return route.fulfill(status=503,body='offline')
            code=200 if state['user'] or u.path=='/v1/logout' else 401
            return route.fulfill(body=encode({'code':code,'data':state['user']}))
        ctx.route('**/*',intercept)
        page.goto('https://account.test/__bluelayer_account__/index.html')
        def get(sel): return page.locator(sel)
        def click(sel): get(sel).click()
        def refresh(which='refresh'):
            # Opening the wallet can already have started a userinfo request.
            # Let it finish so the explicit refresh has its own observable reply.
            page.wait_for_load_state('networkidle')
            with page.expect_event('requestfinished', predicate=lambda req: urlparse(req.url).path == '/v1/userinfo'):
                page.evaluate('accountApp.' + which + '()')
            page.evaluate('() => new Promise(resolve => requestAnimationFrame(resolve))')
        def title(text): expect(get('#dialogTitle')).to_have_text(text);expect(get('#overlay')).to_be_visible()
        def closed(): expect(get('#overlay')).to_be_hidden()
        expect(get('#login')).to_be_visible()
        def returned(): page.evaluate('accountApp.returned(ticket)');page.wait_for_timeout(100)
        def event(kind, value): page.evaluate('([k,v]) => accountApp.portalEvent(ticket,k,v)',[kind,value])
        def wait_js(expression):
            for _ in range(100):
                if page.evaluate(expression): return
                page.wait_for_timeout(25)
            raise AssertionError(expression)
        def pending_close():
            wait_js("calls[calls.length-1]==='close:'+ticket")
        click('#login [data-action=register]')
        assert page.evaluate('calls.pop()')=='register'
        returned();expect(get('#login')).to_be_visible();closed()
        click('#login [data-action=register]')
        # A panel cookie, stale window and ordinary navigation are not registration receipts.
        state['user']=account('new@example.test','0.00')
        page.evaluate("accountApp.portalEvent('stale','register','register'); accountApp.refresh()")
        closed();expect(get('#login')).to_be_visible()
        event('register','register');pending_close();closed()
        returned();title('注册成功')
        page.evaluate('accountApp.resume()');title('注册成功')
        click('#confirm');expect(get('#email')).to_be_focused()
        page.reload();expect(get('#login')).to_be_visible()
        get('#email').fill('new@example.test');get('#password').fill('fixture');click('#submit')
        title('请先充值余额')
        click('#confirm');assert page.evaluate('calls.pop()')=='recharge'
        returned();closed()
        refresh();closed()
        page.reload();expect(get('#dashboard')).to_be_visible();closed()
        state['bad']=True;refresh();closed();state['bad']=False
        state['user']['balance']=None;refresh();closed()
        state['user']['balance']='0.00';refresh();closed()
        # Keep the earlier first-credit guide when a deposit was made separately.
        page.evaluate('accountApp.pause()')
        state['user']['balance']='39.90'
        refresh('resume');title('余额已到账')
        expect(get('#dialogCopy')).to_contain_text('39.90')
        click('#confirm');assert page.evaluate('calls.pop()')=='shop'
        state['user']['class']=2;refresh();closed()
        event('shop','shop');pending_close();closed();returned();title('套餐购买成功')
        page.evaluate("accountApp.returned(ticket)");title('套餐购买成功')
        click('#confirm');expect(get('#routes')).to_be_visible()
        click('#nav [data-action=wallet]');expect(get('#wallet')).to_be_visible()
        expect(get('#wallet [data-field=balance]')).to_have_text('¥ 39.90')
        click('#wallet [data-action=shop]');refresh();closed()
        event('shop','shop');pending_close();returned();title('套餐购买成功');click('#later')
        # A funded active subscriber can top up, including through an external cashier.
        click('#wallet [data-action=recharge]');event('recharge','order:A0F3B612')
        wait_js("localStorage.getItem('bluelayer:pending-deposit:v1')!==null")
        page.wait_for_timeout(150)
        assert state['checks']==['A0F3B612'];closed()
        returned();page.evaluate('accountApp.pause()')
        state['paid']=True
        refresh('resume');closed() # paid marker can precede the wallet credit
        state['user']['balance']='49.90';refresh();title('充值成功')
        click('#confirm');expect(get('#wallet')).to_be_visible()
        refresh();closed()
        assert page.evaluate("localStorage.getItem('bluelayer:pending-deposit:v1')") is None
        # Reopening the process recovers only an order belonging to the signed-in account.
        state['paid']=False
        click('#wallet [data-action=recharge]');event('recharge','order:11223344')
        page.reload();expect(get('#dashboard')).to_be_visible();closed()
        state['user']=account('different@example.test','35');refresh();closed()
        assert page.evaluate("localStorage.getItem('bluelayer:pending-deposit:v1')") is None
        click('#nav [data-action=wallet]')
        click('#wallet [data-action=logout]');click('#confirm')
        expect(get('#login')).to_be_visible();closed()
        get('#email').fill('second@example.test');get('#password').fill('fixture');click('#submit')
        title('请先充值余额');click('#later')
        refresh();closed()
        # Auto-login with an already-funded new account should not fabricate a payment.
        state['user']=account('third@example.test','9.90');refresh();closed()
        state['user']=account('fourth@example.test','0',1);refresh();closed()
        state['user']=None;refresh();expect(get('#login')).to_be_visible();closed()
        assert not errors, errors
        print('Browser account, registration return, credit, purchase and session checks passed.')
        browser.close()
if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--chrome',default=None)
    run(parser.parse_args().chrome)
