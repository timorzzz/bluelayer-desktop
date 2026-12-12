"""Exercise the actual injected observer with panel-shaped XHR responses."""
import argparse
import json
from playwright.sync_api import sync_playwright
from browser_flow import asset


def run(binary):
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=binary, args=['--no-sandbox'])
        ctx = browser.new_context()
        reply = {'status': 200, 'body': '{}'}
        def serve(route):
            if route.request.resource_type == 'document':
                route.fulfill(content_type='text/html', body='<meta charset=utf-8>')
            else:
                route.fulfill(status=reply['status'], content_type='application/json',
                              headers={'Access-Control-Allow-Origin': '*'}, body=reply['body'])
        ctx.route('**/*', serve)
        page = ctx.new_page()
        origin = 'https://panel.test'
        script = asset('portal-observer.js').read_text()
        def visit(kind, path):
            page.goto(origin + path)
            page.evaluate("window.events=[];window.prompt=(k,v)=>events.push([k,v])")
            code = script + '(' + ','.join(map(json.dumps, [kind, origin, path, 'receipt'])) + ')'
            page.evaluate(code)
            page.evaluate(code)  # commitVisible and finished may both run
        def case(path, payload, expected=None, status=200, method='POST', as_json=False):
            reply.update(status=status, body=payload if isinstance(payload,str) else json.dumps(payload,ensure_ascii=False))
            values = page.evaluate("""async ([url,method,json])=>{
              window.events.length=0;
              await new Promise(resolve=>{let x=new XMLHttpRequest();x.open(method,url);
                if(json)x.responseType='json';x.onloadend=resolve;x.send();});
              return window.events.slice();
            }""",[path,method,as_json])
            assert values == ([['receipt',expected]] if expected else []), (path, values, expected)
        visit('register','/auth/register')
        case('/auth/send',{'ret':1})
        case('/auth/register',{'ret':0})
        case('/auth/register','<html>注册成功</html>')
        case('/auth/register',{'ret':1},status=500)
        case('/auth/register',{'ret':1},method='GET')
        case('https://other.test/auth/register',{'ret':1})
        case('/auth/register',{'ret':1},'register',as_json=True)
        visit('shop','/user/clientshop')
        case('coupon_check',{'ret':1})
        case('buy',{'ret':-1})
        case('buy',{'ret':'1'},'shop')
        visit('recharge','/user/code')
        case('/user/payment/purchase',{'ret':0,'msg':'gateway error'})
        case('/user/payment/purchase',{'ret':0,'pid':'00AB23CD','qrcode':'fixture'},'order:00AB23CD')
        case('/user/payment/purchase',{'ret':1,'pid':'FE012345','url':'https://checkout.test'},'order:FE012345')
        case('/user/payment/purchase',{'ret':1,'pid':'invalid order','url':'https://checkout.test'})
        case('/payment/status',{'ret':1,'result':False})
        case('/user/code',{'ret':0,'msg':'充值失败'})
        case('/user/code',{'ret':1,'msg':'流量兑换成功'})
        case('/user/code',{'ret':1,'msg':'充值成功，充值的金额为39.9元。'},'recharge')
        print('Panel registration, coupon, purchase, QR, cashier and cash voucher receipts passed.')
        browser.close()

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--chrome')
    run(parser.parse_args().chrome)
